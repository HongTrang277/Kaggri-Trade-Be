import { HttpStatus, Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AppException } from '../../../common/errors/app.exception.js';
import { ErrorCode } from '../../../common/errors/error-code.js';
import { PrismaService } from '../../../database/prisma.service.js';
import {
  DebtPaymentMode,
  OrderActorType,
  OrderFinancialStatus,
  ParentOrderStatus,
  PaymentStatus,
  ReservationStatus,
  VendorOrderStatus,
} from '../../../generated/prisma/enums.js';
import type { AcceptDeliveryDto, ConfirmPreorderDto, RejectPreorderDto } from '../dto/vendor-order-actions.dto.js';
import type { VendorOrderQueryDto } from '../dto/order-query.dto.js';
import type { VendorOrderPaginationResponseDto, VendorOrderResponseDto } from '../dto/order-response.dto.js';
import type { PrismaTransactionClient } from '../../cart/contracts/checkout-quote.contract.js';
import { CreditReservationService } from '../../debt-core/credit-reservation.service.js';
import { OrderPaymentLifecycleHooks } from '../contracts/order-payment-lifecycle.js';
import { InventoryReservationService } from './inventory-reservation.service.js';
import { lockParentOrder } from './order-lock.js';
import { NotificationsService } from '../../notifications/notifications.service.js';

const deliveryDetails = {
  parentOrder: { select: { paymentStatus: true, deliveryAddressSnapshot: true } },
  statusHistory: { where: { newStatus: 'SHIPPED' }, select: { reason: true }, take: 1 },
};

@Injectable()
export class VendorOrdersService {
  private readonly paymentTtlMinutes: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly reservationService: InventoryReservationService,
    @Optional() private readonly notifications?: NotificationsService,
    @Optional() private readonly creditReservation?: CreditReservationService,
    @Optional() private readonly paymentHooks?: OrderPaymentLifecycleHooks,
    @Optional() config?: ConfigService,
  ) {
    const payTtl = config?.get<string | number>('ORDER_PAYMENT_TTL_MINUTES');
    this.paymentTtlMinutes = payTtl ? Number(payTtl) : 1440;
  }

  /**
   * Liệt kê danh sách đơn hàng con thuộc về Vendor đang đăng nhập.
   */
  async listVendorOrders(
    vendorUserId: string,
    query: VendorOrderQueryDto,
  ): Promise<VendorOrderPaginationResponseDto> {
    const vendor = await this.getVendorProfile(vendorUserId);

    const where: any = { vendorId: vendor.id };
    if (query.status) where.status = query.status;
    if (query.fromDate || query.toDate) {
      where.createdAt = {};
      if (query.fromDate) where.createdAt.gte = new Date(query.fromDate);
      if (query.toDate) where.createdAt.lte = new Date(query.toDate);
    }

    const page = Math.max(1, query.page || 1);
    const limit = Math.min(100, Math.max(1, query.limit || 20));
    const skip = (page - 1) * limit;

    const [total, orders] = await Promise.all([
      this.prisma.vendorOrder.count({ where }),
      this.prisma.vendorOrder.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          vendor: { select: { id: true, displayName: true } }, ...deliveryDetails,
          items: true,
        },
      }),
    ]);

    return {
      items: orders.map((o) => this.mapVendorOrder(o)),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit) || 1,
    };
  }

  /**
   * Xem chi tiết một đơn hàng con của Vendor (bảo vệ quyền riêng tư, không lộ thông tin cá nhân của Buyer).
   */
  async getVendorOrderDetail(vendorUserId: string, vendorOrderId: string): Promise<VendorOrderResponseDto> {
    const vendor = await this.getVendorProfile(vendorUserId);

    const order = await this.prisma.vendorOrder.findUnique({
      where: { id: vendorOrderId },
      include: {
        vendor: { select: { id: true, displayName: true } }, ...deliveryDetails,
        items: true,
      },
    });

    if (!order) {
      throw new AppException(ErrorCode.ORDER_NOT_FOUND, 'Không tìm thấy đơn hàng của nhà cung cấp', HttpStatus.NOT_FOUND);
    }

    if (order.vendorId !== vendor.id) {
      throw new AppException(ErrorCode.FORBIDDEN, 'Bạn không có quyền truy cập đơn hàng này', HttpStatus.FORBIDDEN);
    }

    return this.mapVendorOrder(order);
  }

  /**
   * Vendor xác nhận nguồn cung cho đơn PREORDER.
   * Nếu tất cả Vendor trong ParentOrder đều xác nhận -> chuyển ParentOrder sang READY_FOR_PAYMENT (mở hạn 1 ngày trả tiền).
   */
  async confirmPreorder(
    vendorUserId: string,
    vendorOrderId: string,
    dto: ConfirmPreorderDto,
  ): Promise<VendorOrderResponseDto> {
    const vendor = await this.getVendorProfile(vendorUserId);

    return this.prisma.$transaction(async (tx) => {
      await this.lockOrderOfVendorOrder(tx, vendorOrderId);
      const vo = await tx.vendorOrder.findUnique({
        where: { id: vendorOrderId },
        include: { parentOrder: true },
      });

      if (!vo) {
        throw new AppException(ErrorCode.ORDER_NOT_FOUND, 'Không tìm thấy đơn hàng', HttpStatus.NOT_FOUND);
      }

      if (vo.vendorId !== vendor.id) {
        throw new AppException(ErrorCode.FORBIDDEN, 'Bạn không có quyền xác nhận đơn hàng này', HttpStatus.FORBIDDEN);
      }

      if (vo.status !== VendorOrderStatus.AWAITING_CONFIRMATION) {
        throw new AppException(
          ErrorCode.INVALID_ORDER_TRANSITION,
          `Đơn hàng đang ở trạng thái "${vo.status}", không thể xác nhận`,
          HttpStatus.CONFLICT,
        );
      }

      const now = new Date();
      if (vo.parentOrder.confirmationExpiresAt && now > vo.parentOrder.confirmationExpiresAt) {
        throw new AppException(
          ErrorCode.VENDOR_CONFIRMATION_EXPIRED,
          'Đã quá thời hạn 2 ngày để xác nhận nguồn cung',
          HttpStatus.GONE,
        );
      }

      // Cập nhật VendorOrder sang CONFIRMED
      const updatedVo = await tx.vendorOrder.update({
        where: { id: vendorOrderId },
        data: {
          status: VendorOrderStatus.CONFIRMED,
          confirmedAt: now,
          estimatedReadyAt: new Date(dto.estimatedReadyAt),
          vendorNote: dto.vendorNote ?? null,
        },
        include: {
          vendor: { select: { id: true, displayName: true } }, ...deliveryDetails,
          items: true,
        },
      });

      await tx.orderStatusHistory.create({
        data: {
          parentOrderId: vo.parentOrderId,
          vendorOrderId: vo.id,
          actorType: OrderActorType.VENDOR,
          actorUserId: vendorUserId,
          previousStatus: vo.status,
          newStatus: VendorOrderStatus.CONFIRMED,
          reason: `Vendor xác nhận nguồn cung, dự kiến có hàng: ${dto.estimatedReadyAt}`,
        },
      });

      // Kiểm tra xem tất cả các VendorOrder con của ParentOrder đã CONFIRMED hay chưa
      const siblingOrders = await tx.vendorOrder.findMany({
        where: { parentOrderId: vo.parentOrderId },
        select: { status: true },
      });

      const allConfirmed = siblingOrders.every(
        (o) => o.status === VendorOrderStatus.CONFIRMED || o.status === VendorOrderStatus.PAID,
      );

      if (allConfirmed) {
        const paymentExpiresAt = new Date(now.getTime() + this.paymentTtlMinutes * 60 * 1000);
        const parentPaymentMode = vo.parentOrder.paymentMode ?? DebtPaymentMode.FULL_PAYMENT;
        const upfrontTotal = Number(vo.parentOrder.requiredUpfrontTotalVnd ?? vo.parentOrder.totalVnd);
        const noUpfrontDue =
          parentPaymentMode !== DebtPaymentMode.FULL_PAYMENT && upfrontTotal === 0;

        if (parentPaymentMode !== DebtPaymentMode.FULL_PAYMENT && this.creditReservation) {
          const allSiblings = await tx.vendorOrder.findMany({
            where: { parentOrderId: vo.parentOrderId },
            select: {
              id: true, vendorId: true, paymentMode: true, policyVersionId: true,
              merchandiseSubtotalVnd: true, creditAmountVnd: true, paymentTermsSnapshot: true,
            },
          });

          await this.creditReservation.reserveForOrder(tx, {
            buyerId: vo.parentOrder.buyerId,
            checkoutAttemptId: `preorder-${vo.parentOrderId}`,
            expiresAt: paymentExpiresAt,
            vendorOrders: allSiblings.map((s) => {
              const snapshot = s.paymentTermsSnapshot as { upfrontBps?: number } | null;
              return {
                vendorOrderId: s.id,
                vendorId: s.vendorId,
                goodsAmountVnd: Number(s.merchandiseSubtotalVnd),
                paymentMode: s.paymentMode,
                policyVersionId: s.policyVersionId ?? vo.parentOrder.policyVersionId,
                creditAmountVnd: Number(s.creditAmountVnd),
                ...(snapshot?.upfrontBps !== undefined ? { upfrontBps: snapshot.upfrontBps } : {}),
              };
            }),
          });

          if (noUpfrontDue) {
            await this.creditReservation.commitReservationsForOrder(tx, vo.parentOrderId);
          }
        }

        if (noUpfrontDue) {
          await tx.parentOrder.update({
            where: { id: vo.parentOrderId },
            data: {
              status: ParentOrderStatus.FINANCIAL_AUTHORIZED,
              financialStatus: OrderFinancialStatus.FINANCIAL_AUTHORIZED,
              paymentStatus: PaymentStatus.NOT_REQUESTED,
              paymentExpiresAt: null,
            },
          });

          await tx.vendorOrder.updateMany({
            where: { parentOrderId: vo.parentOrderId },
            data: {
              status: VendorOrderStatus.FINANCIAL_AUTHORIZED,
              financialStatus: OrderFinancialStatus.FINANCIAL_AUTHORIZED,
            },
          });

          await tx.orderStatusHistory.create({
            data: {
              parentOrderId: vo.parentOrderId,
              actorType: OrderActorType.SYSTEM,
              previousStatus: ParentOrderStatus.AWAITING_VENDOR_CONFIRMATION,
              newStatus: ParentOrderStatus.FINANCIAL_AUTHORIZED,
              reason: 'Tất cả nhà cung cấp đã xác nhận nguồn cung và đơn được bảo chứng hạn mức tín dụng.',
            },
          });
        } else {
          // Mở hạn chót thanh toán 1 ngày cho Buyer
          await tx.parentOrder.update({
            where: { id: vo.parentOrderId },
            data: {
              status: ParentOrderStatus.READY_FOR_PAYMENT,
              paymentStatus: PaymentStatus.PENDING,
              paymentExpiresAt,
            },
          });

          await tx.orderStatusHistory.create({
            data: {
              parentOrderId: vo.parentOrderId,
              actorType: OrderActorType.SYSTEM,
              previousStatus: ParentOrderStatus.AWAITING_VENDOR_CONFIRMATION,
              newStatus: ParentOrderStatus.READY_FOR_PAYMENT,
              reason: 'Tất cả nhà cung cấp đã xác nhận nguồn cung. Bắt đầu hạn chót thanh toán 1 ngày.',
            },
          });
        }

        await this.notifications?.createIfMissing(tx, {
          userId: vo.parentOrder.buyerId,
          title: 'Nhà cung cấp đã xác nhận đơn đặt trước',
          message: `Đơn hàng ${vo.parentOrder.orderNumber} đã được tất cả nhà cung cấp xác nhận. Vui lòng thanh toán trong vòng 1 ngày.`,
          type: 'PREORDER_VENDOR_CONFIRMED',
          orderId: vo.parentOrderId,
          dedupeKey: `preorder-confirmed:${vo.parentOrderId}`,
        });
      }

      return this.mapVendorOrder(updatedVo);
    });
  }

  /**
   * Vendor từ chối đơn PREORDER (bắt buộc nêu lý do).
   * Quy tắc All-or-nothing: Hủy toàn bộ đơn cha và các đơn con khác.
   */
  async rejectPreorder(
    vendorUserId: string,
    vendorOrderId: string,
    dto: RejectPreorderDto,
  ): Promise<VendorOrderResponseDto> {
    const vendor = await this.getVendorProfile(vendorUserId);

    return this.prisma.$transaction(async (tx) => {
      await this.lockOrderOfVendorOrder(tx, vendorOrderId);
      const vo = await tx.vendorOrder.findUnique({
        where: { id: vendorOrderId },
        include: { parentOrder: true },
      });

      if (!vo) {
        throw new AppException(ErrorCode.ORDER_NOT_FOUND, 'Không tìm thấy đơn hàng', HttpStatus.NOT_FOUND);
      }

      if (vo.vendorId !== vendor.id) {
        throw new AppException(ErrorCode.FORBIDDEN, 'Bạn không có quyền từ chối đơn hàng này', HttpStatus.FORBIDDEN);
      }

      if (vo.status !== VendorOrderStatus.AWAITING_CONFIRMATION) {
        throw new AppException(
          ErrorCode.INVALID_ORDER_TRANSITION,
          `Đơn hàng đang ở trạng thái "${vo.status}", không thể từ chối`,
          HttpStatus.CONFLICT,
        );
      }

      // Cập nhật đơn con này
      await tx.vendorOrder.update({
        where: { id: vendorOrderId },
        data: {
          status: VendorOrderStatus.CANCELLED,
          rejectionReason: dto.reason,
        },
      });

      // Hủy toàn bộ ParentOrder và các đơn con khác (All-or-nothing)
      await tx.parentOrder.update({
        where: { id: vo.parentOrderId },
        data: { status: ParentOrderStatus.CANCELLED },
      });

      await tx.vendorOrder.updateMany({
        where: { parentOrderId: vo.parentOrderId, id: { not: vendorOrderId } },
        data: { status: VendorOrderStatus.CANCELLED },
      });

      await tx.orderStatusHistory.create({
        data: {
          parentOrderId: vo.parentOrderId,
          vendorOrderId: vo.id,
          actorType: OrderActorType.VENDOR,
          actorUserId: vendorUserId,
          previousStatus: vo.status,
          newStatus: VendorOrderStatus.CANCELLED,
          reason: `Nhà cung cấp từ chối cung ứng: ${dto.reason}`,
        },
      });

      await this.notifications?.createIfMissing(tx, {
        userId: vo.parentOrder.buyerId,
        title: 'Đơn đặt trước bị từ chối',
        message: `Đơn hàng ${vo.parentOrder.orderNumber} đã bị từ chối bởi nhà cung cấp. Lý do: ${dto.reason}`,
        type: 'PREORDER_VENDOR_REJECTED',
        orderId: vo.parentOrderId,
        dedupeKey: `preorder-rejected:${vo.parentOrderId}`,
      });

      const updatedVo = await tx.vendorOrder.findUniqueOrThrow({
        where: { id: vendorOrderId },
        include: {
          vendor: { select: { id: true, displayName: true } }, ...deliveryDetails,
          items: true,
        },
      });

      return this.mapVendorOrder(updatedVo);
    });
  }

  /**
   * Vendor bắt đầu chuẩn bị hàng (chỉ được gọi khi đơn đã thanh toán PAID).
   */
  async prepareOrder(vendorUserId: string, vendorOrderId: string): Promise<VendorOrderResponseDto> {
    const vendor = await this.getVendorProfile(vendorUserId);

    return this.prisma.$transaction(async (tx) => {
      await this.lockOrderOfVendorOrder(tx, vendorOrderId);
      const vo = await tx.vendorOrder.findUnique({
        where: { id: vendorOrderId },
        include: { parentOrder: true },
      });

      if (!vo) {
        throw new AppException(ErrorCode.ORDER_NOT_FOUND, 'Không tìm thấy đơn hàng', HttpStatus.NOT_FOUND);
      }

      if (vo.vendorId !== vendor.id) {
        throw new AppException(ErrorCode.FORBIDDEN, 'Bạn không có quyền thực hiện thao tác này', HttpStatus.FORBIDDEN);
      }

      if (
        vo.status !== VendorOrderStatus.PAID &&
        vo.status !== VendorOrderStatus.FINANCIAL_AUTHORIZED
      ) {
        throw new AppException(
          ErrorCode.INVALID_ORDER_TRANSITION,
          'Chỉ được bắt đầu chuẩn bị hàng khi đơn hàng đã được thanh toán (PAID) hoặc được xác nhận điều kiện tài chính',
          HttpStatus.BAD_REQUEST,
        );
      }

      const updatedVo = await tx.vendorOrder.update({
        where: { id: vendorOrderId },
        data: { status: VendorOrderStatus.PREPARING },
        include: {
          vendor: { select: { id: true, displayName: true } }, ...deliveryDetails,
          items: true,
        },
      });

      // Cập nhật trạng thái đơn cha sang PROCESSING nếu chưa
      if (
        vo.parentOrder.status === ParentOrderStatus.PAID ||
        vo.parentOrder.status === ParentOrderStatus.FINANCIAL_AUTHORIZED
      ) {
        await tx.parentOrder.update({
          where: { id: vo.parentOrderId },
          data: { status: ParentOrderStatus.PROCESSING },
        });
      }

      await tx.orderStatusHistory.create({
        data: {
          parentOrderId: vo.parentOrderId,
          vendorOrderId: vo.id,
          actorType: OrderActorType.VENDOR,
          actorUserId: vendorUserId,
          previousStatus: vo.status,
          newStatus: VendorOrderStatus.PREPARING,
          reason: 'Nhà cung cấp bắt đầu chuẩn bị hàng',
        },
      });

      return this.mapVendorOrder(updatedVo);
    });
  }

  /**
   * Phân bổ hàng thực tế cho đơn PREORDER sau khi đã có hàng về kho.
   */
  async allocateStock(vendorUserId: string, vendorOrderId: string): Promise<VendorOrderResponseDto> {
    const vendor = await this.getVendorProfile(vendorUserId);

    return this.prisma.$transaction(async (tx) => {
      const vo = await tx.vendorOrder.findUnique({
        where: { id: vendorOrderId },
        include: {
          parentOrder: true,
          items: {
            include: { reservations: { where: { status: ReservationStatus.ACTIVE } } },
          },
        },
      });

      if (!vo) {
        throw new AppException(ErrorCode.ORDER_NOT_FOUND, 'Không tìm thấy đơn hàng', HttpStatus.NOT_FOUND);
      }

      if (vo.vendorId !== vendor.id) {
        throw new AppException(ErrorCode.FORBIDDEN, 'Bạn không có quyền thực hiện thao tác này', HttpStatus.FORBIDDEN);
      }

      if (
        vo.status !== VendorOrderStatus.PAID &&
        vo.status !== VendorOrderStatus.FINANCIAL_AUTHORIZED &&
        vo.status !== VendorOrderStatus.PREPARING
      ) {
        throw new AppException(
          ErrorCode.INVALID_ORDER_TRANSITION,
          'Chỉ có thể phân bổ tồn kho thực tế khi đơn hàng đã được xác nhận tài chính / thanh toán',
          HttpStatus.BAD_REQUEST,
        );
      }

      for (const item of vo.items) {
        // Nếu chưa có active reservation thì tạo
        if (item.reservations.length === 0) {
          await this.reservationService.allocatePreorderStock(tx, item.id, item.productId, item.quantity);
        }
      }

      await tx.orderStatusHistory.create({
        data: {
          parentOrderId: vo.parentOrderId,
          vendorOrderId: vo.id,
          actorType: OrderActorType.VENDOR,
          actorUserId: vendorUserId,
          previousStatus: vo.status,
          newStatus: vo.status,
          reason: 'Nhà cung cấp đã phân bổ tồn kho thực tế cho đơn đặt trước',
        },
      });

      const updatedVo = await tx.vendorOrder.findUniqueOrThrow({
        where: { id: vendorOrderId },
        include: {
          vendor: { select: { id: true, displayName: true } }, ...deliveryDetails,
          items: true,
        },
      });

      return this.mapVendorOrder(updatedVo);
    });
  }

  /**
   * Đánh dấu đơn con đã sẵn sàng xuất hàng (READY_TO_SHIP).
   * Yêu cầu toàn bộ các mặt hàng trong đơn con đều đã có đủ tồn kho giữ chỗ thực tế.
   */
  async readyToShip(vendorUserId: string, vendorOrderId: string): Promise<VendorOrderResponseDto> {
    const vendor = await this.getVendorProfile(vendorUserId);

    return this.prisma.$transaction(async (tx) => {
      const vo = await tx.vendorOrder.findUnique({
        where: { id: vendorOrderId },
        include: {
          items: {
            include: { reservations: { where: { status: ReservationStatus.ACTIVE } } },
          },
        },
      });

      if (!vo) {
        throw new AppException(ErrorCode.ORDER_NOT_FOUND, 'Không tìm thấy đơn hàng', HttpStatus.NOT_FOUND);
      }

      if (vo.vendorId !== vendor.id) {
        throw new AppException(ErrorCode.FORBIDDEN, 'Bạn không có quyền thao tác đơn này', HttpStatus.FORBIDDEN);
      }

      if (
        vo.status !== VendorOrderStatus.PAID &&
        vo.status !== VendorOrderStatus.FINANCIAL_AUTHORIZED &&
        vo.status !== VendorOrderStatus.PREPARING
      ) {
        throw new AppException(
          ErrorCode.INVALID_ORDER_TRANSITION,
          `Đơn hàng đang ở trạng thái "${vo.status}", chưa thể chuyển sang sẵn sàng giao`,
          HttpStatus.BAD_REQUEST,
        );
      }

      // Kiểm tra tất cả mặt hàng đều đã được reserve thực tế
      const allReserved = vo.items.every((it) => it.reservations.length > 0);
      if (!allReserved) {
        throw new AppException(
          ErrorCode.INVENTORY_RESERVATION_CONFLICT,
          'Một số sản phẩm chưa được phân bổ đủ tồn kho thực tế, vui lòng allocate-stock trước',
          HttpStatus.CONFLICT,
        );
      }

      const updatedVo = await tx.vendorOrder.update({
        where: { id: vendorOrderId },
        data: { status: VendorOrderStatus.READY_TO_SHIP },
        include: {
          vendor: { select: { id: true, displayName: true } }, ...deliveryDetails,
          items: true,
        },
      });

      // Kiểm tra nếu tất cả các đơn con đều READY_TO_SHIP -> cập nhật ParentOrder
      const siblings = await tx.vendorOrder.findMany({
        where: { parentOrderId: vo.parentOrderId },
        select: { status: true },
      });

      const allReady = siblings.every((s) => s.status === VendorOrderStatus.READY_TO_SHIP);
      if (allReady) {
        await tx.parentOrder.update({
          where: { id: vo.parentOrderId },
          data: { status: ParentOrderStatus.READY_TO_SHIP },
        });
      }

      await tx.orderStatusHistory.create({
        data: {
          parentOrderId: vo.parentOrderId,
          vendorOrderId: vo.id,
          actorType: OrderActorType.VENDOR,
          actorUserId: vendorUserId,
          previousStatus: vo.status,
          newStatus: VendorOrderStatus.READY_TO_SHIP,
          reason: 'Nhà cung cấp đã đóng gói và chuẩn bị xong hàng, sẵn sàng giao',
        },
      });

      return this.mapVendorOrder(updatedVo);
    });
  }

  /**
   * Vendor bàn giao vận chuyển (READY_TO_SHIP -> SHIPPED).
   */
  async shipOrder(vendorUserId: string, vendorOrderId: string, trackingCode?: string): Promise<VendorOrderResponseDto> {
    const vendor = await this.getVendorProfile(vendorUserId);

    return this.prisma.$transaction(async (tx) => {
      await this.lockOrderOfVendorOrder(tx, vendorOrderId);
      const vo = await tx.vendorOrder.findUnique({ where: { id: vendorOrderId } });
      if (!vo) {
        throw new AppException(ErrorCode.ORDER_NOT_FOUND, 'Không tìm thấy đơn hàng', HttpStatus.NOT_FOUND);
      }
      if (vo.vendorId !== vendor.id) {
        throw new AppException(ErrorCode.FORBIDDEN, 'Bạn không có quyền thao tác đơn này', HttpStatus.FORBIDDEN);
      }
      if (vo.status !== VendorOrderStatus.READY_TO_SHIP) {
        throw new AppException(
          ErrorCode.INVALID_ORDER_TRANSITION,
          `Đơn hàng đang ở trạng thái "${vo.status}", cần ở READY_TO_SHIP để giao vận chuyển`,
          HttpStatus.CONFLICT,
        );
      }

      const now = new Date();
      const updatedVo = await tx.vendorOrder.update({
        where: { id: vendorOrderId },
        data: { status: VendorOrderStatus.SHIPPED, shippedAt: now },
        include: { vendor: { select: { id: true, displayName: true } }, ...deliveryDetails, items: true },
      });

      const siblings = await tx.vendorOrder.findMany({
        where: { parentOrderId: vo.parentOrderId },
        select: { status: true },
      });
      const allShippedOrBeyond = siblings.every(
        (s) =>
          s.status === VendorOrderStatus.SHIPPED ||
          s.status === VendorOrderStatus.DELIVERED ||
          s.status === VendorOrderStatus.COMPLETED,
      );
      if (allShippedOrBeyond) {
        await tx.parentOrder.update({
          where: { id: vo.parentOrderId },
          data: { status: ParentOrderStatus.SHIPPED },
        });
      }

      await tx.orderStatusHistory.create({
        data: {
          parentOrderId: vo.parentOrderId,
          vendorOrderId: vo.id,
          actorType: OrderActorType.VENDOR,
          actorUserId: vendorUserId,
          previousStatus: vo.status,
          newStatus: VendorOrderStatus.SHIPPED,
          reason: trackingCode?.trim() ? `Mã vận đơn: ${trackingCode.trim()}` : 'Nhà cung cấp đã bàn giao đơn hàng cho vận chuyển',
        },
      });

      return { ...this.mapVendorOrder(updatedVo), trackingCode: trackingCode?.trim() || null };
    });
  }

  /**
   * Đánh dấu đơn hàng đã giao tới nơi (SHIPPED -> DELIVERED) để Buyer nghiệm thu.
   */
  async markDelivered(vendorUserId: string, vendorOrderId: string): Promise<VendorOrderResponseDto> {
    const vendor = await this.getVendorProfile(vendorUserId);

    return this.prisma.$transaction(async (tx) => {
      await this.lockOrderOfVendorOrder(tx, vendorOrderId);
      const vo = await tx.vendorOrder.findUnique({ where: { id: vendorOrderId } });
      if (!vo) {
        throw new AppException(ErrorCode.ORDER_NOT_FOUND, 'Không tìm thấy đơn hàng', HttpStatus.NOT_FOUND);
      }
      if (vo.vendorId !== vendor.id) {
        throw new AppException(ErrorCode.FORBIDDEN, 'Bạn không có quyền thao tác đơn này', HttpStatus.FORBIDDEN);
      }
      if (
        vo.status !== VendorOrderStatus.SHIPPED &&
        vo.status !== VendorOrderStatus.READY_TO_SHIP
      ) {
        throw new AppException(
          ErrorCode.INVALID_ORDER_TRANSITION,
          `Đơn hàng đang ở trạng thái "${vo.status}", không thể đánh dấu đã giao`,
          HttpStatus.CONFLICT,
        );
      }

      const now = new Date();
      const updatedVo = await tx.vendorOrder.update({
        where: { id: vendorOrderId },
        data: {
          status: VendorOrderStatus.DELIVERED,
          shippedAt: vo.shippedAt ?? now,
          deliveredAt: now,
        },
        include: { vendor: { select: { id: true, displayName: true } }, ...deliveryDetails, items: true },
      });

      const siblings = await tx.vendorOrder.findMany({
        where: { parentOrderId: vo.parentOrderId },
        select: { status: true },
      });
      const allDeliveredOrDone = siblings.every(
        (s) => s.status === VendorOrderStatus.DELIVERED || s.status === VendorOrderStatus.COMPLETED,
      );
      if (allDeliveredOrDone) {
        await tx.parentOrder.update({
          where: { id: vo.parentOrderId },
          data: { status: ParentOrderStatus.DELIVERED },
        });
      }

      await tx.orderStatusHistory.create({
        data: {
          parentOrderId: vo.parentOrderId,
          vendorOrderId: vo.id,
          actorType: OrderActorType.VENDOR,
          actorUserId: vendorUserId,
          previousStatus: vo.status,
          newStatus: VendorOrderStatus.DELIVERED,
          reason: 'Đơn hàng đã giao tới điểm nhận của Người mua',
        },
      });

      return this.mapVendorOrder(updatedVo);
    });
  }

  /**
   * Buyer nghiệm thu đơn hàng con (DELIVERED / SHIPPED / READY_TO_SHIP -> COMPLETED),
   * tiêu thụ tồn kho và kích hoạt ghi nhận AR/AP công nợ trong cùng transaction.
   */
  async acceptDelivery(
    buyerId: string,
    vendorOrderId: string,
    dto?: AcceptDeliveryDto,
  ): Promise<VendorOrderResponseDto> {
    return this.prisma.$transaction(async (tx) => {
      await this.lockOrderOfVendorOrder(tx, vendorOrderId);
      const vo = await tx.vendorOrder.findUnique({
        where: { id: vendorOrderId },
        include: {
          parentOrder: true,
          vendor: { select: { id: true, displayName: true } },
          items: true,
        },
      });

      if (!vo) {
        throw new AppException(ErrorCode.ORDER_NOT_FOUND, 'Không tìm thấy đơn hàng con', HttpStatus.NOT_FOUND);
      }
      if (vo.parentOrder.buyerId !== buyerId) {
        throw new AppException(ErrorCode.FORBIDDEN, 'Bạn không có quyền nghiệm thu đơn hàng này', HttpStatus.FORBIDDEN);
      }

      const acceptanceRef = dto?.acceptanceRef?.trim() || `ACC-${vo.orderNumber}`;
      if (vo.status === VendorOrderStatus.COMPLETED) {
        if (vo.acceptanceRef === acceptanceRef) {
          return this.mapVendorOrder(vo);
        }
        throw new AppException(
          ErrorCode.INVALID_ORDER_TRANSITION,
          'Đơn hàng này đã được nghiệm thu trước đó',
          HttpStatus.CONFLICT,
        );
      }

      const acceptableStatuses: VendorOrderStatus[] = [
        VendorOrderStatus.READY_TO_SHIP,
        VendorOrderStatus.SHIPPED,
        VendorOrderStatus.DELIVERED,
      ];
      if (!acceptableStatuses.includes(vo.status)) {
        throw new AppException(
          ErrorCode.INVALID_ORDER_TRANSITION,
          `Đơn hàng đang ở trạng thái "${vo.status}", chưa đủ điều kiện nghiệm thu`,
          HttpStatus.CONFLICT,
        );
      }

      const committedGoodsVnd = Number(vo.merchandiseSubtotalVnd);
      const acceptedGoodsVnd =
        dto?.acceptedGoodsAmountVnd !== undefined ? dto.acceptedGoodsAmountVnd : committedGoodsVnd;

      if (acceptedGoodsVnd < 0 || acceptedGoodsVnd > committedGoodsVnd) {
        throw new AppException(
          ErrorCode.SNAPSHOT_CHANGED,
          `Giá trị nghiệm thu (${acceptedGoodsVnd} VND) không được âm hoặc vượt quá giá trị hàng đã cam kết (${committedGoodsVnd} VND)`,
          HttpStatus.CONFLICT,
        );
      }

      const now = new Date();
      await this.reservationService.consumeReservationsForVendorOrder(tx, vo.id);

      const updatedVo = await tx.vendorOrder.update({
        where: { id: vo.id },
        data: {
          status: VendorOrderStatus.COMPLETED,
          shippedAt: vo.shippedAt ?? now,
          deliveredAt: vo.deliveredAt ?? now,
          acceptedAt: now,
          acceptedGoodsAmountVnd: BigInt(acceptedGoodsVnd),
          acceptanceRef,
        },
        include: {
          vendor: { select: { id: true, displayName: true } }, ...deliveryDetails,
          items: true,
        },
      });

      const siblings = await tx.vendorOrder.findMany({
        where: { parentOrderId: vo.parentOrderId },
        select: { status: true },
      });
      if (siblings.every((s) => s.status === VendorOrderStatus.COMPLETED)) {
        await tx.parentOrder.update({
          where: { id: vo.parentOrderId },
          data: { status: ParentOrderStatus.COMPLETED },
        });
      }

      await tx.orderStatusHistory.create({
        data: {
          parentOrderId: vo.parentOrderId,
          vendorOrderId: vo.id,
          actorType: OrderActorType.BUYER,
          actorUserId: buyerId,
          previousStatus: vo.status,
          newStatus: VendorOrderStatus.COMPLETED,
          reason:
            dto?.note?.trim() ||
            `Người mua xác nhận nghiệm thu hàng (${acceptedGoodsVnd.toLocaleString('vi-VN')} VND)`,
        },
      });

      await this.paymentHooks?.notifyDeliveryAccepted(tx, {
        parentOrderId: vo.parentOrderId,
        vendorOrderId: vo.id,
        acceptanceRef,
        acceptedAt: now,
        acceptedGoodsAmountVnd: acceptedGoodsVnd,
        actorType: OrderActorType.BUYER,
        actorUserId: buyerId,
      });

      return this.mapVendorOrder(updatedVo);
    });
  }

  private async lockOrderOfVendorOrder(tx: PrismaTransactionClient, vendorOrderId: string): Promise<void> {
    const vendorOrder = await tx.vendorOrder.findUnique({
      where: { id: vendorOrderId },
      select: { parentOrderId: true },
    });
    if (vendorOrder?.parentOrderId) await lockParentOrder(tx, vendorOrder.parentOrderId);
  }

  private async getVendorProfile(userId: string) {
    const vendor = await this.prisma.vendorProfile.findUnique({
      where: { userId },
      select: { id: true, displayName: true },
    });

    if (!vendor) {
      throw new AppException(ErrorCode.FORBIDDEN, 'Tài khoản của bạn chưa có hồ sơ nhà cung cấp', HttpStatus.FORBIDDEN);
    }

    return vendor;
  }

  private mapVendorOrder(vo: any): VendorOrderResponseDto {
    return {
      id: vo.id,
      orderNumber: vo.orderNumber,
      trackingCode: vo.statusHistory?.[0]?.reason?.match(/^Mã vận đơn: (.+)$/)?.[1] ?? null,
      createdAt: vo.createdAt?.toISOString(),
      paymentStatus: vo.parentOrder?.paymentStatus,
      deliveryProvince: vo.parentOrder?.deliveryAddressSnapshot?.province,
      vendorId: vo.vendorId,
      vendorDisplayName: vo.vendor?.displayName || 'Nhà cung cấp',
      status: vo.status,
      paymentMode: vo.paymentMode ?? DebtPaymentMode.FULL_PAYMENT,
      financialStatus: vo.financialStatus ?? OrderFinancialStatus.PENDING_AUTHORIZATION,
      merchandiseSubtotalVnd: Number(vo.merchandiseSubtotalVnd),
      shippingFeeVnd: Number(vo.shippingFeeVnd),
      totalVnd: Number(vo.totalVnd),
      requiredUpfrontGoodsVnd: Number(vo.requiredUpfrontGoodsVnd ?? 0),
      requiredUpfrontTotalVnd: Number(vo.requiredUpfrontTotalVnd ?? 0),
      creditAmountVnd: Number(vo.creditAmountVnd ?? 0),
      confirmedAt: vo.confirmedAt ? vo.confirmedAt.toISOString() : null,
      shippedAt: vo.shippedAt ? vo.shippedAt.toISOString() : null,
      deliveredAt: vo.deliveredAt ? vo.deliveredAt.toISOString() : null,
      acceptedAt: vo.acceptedAt ? vo.acceptedAt.toISOString() : null,
      acceptedGoodsAmountVnd:
        vo.acceptedGoodsAmountVnd !== null && vo.acceptedGoodsAmountVnd !== undefined
          ? Number(vo.acceptedGoodsAmountVnd)
          : null,
      acceptanceRef: vo.acceptanceRef ?? null,
      rejectionReason: vo.rejectionReason,
      estimatedReadyAt: vo.estimatedReadyAt ? vo.estimatedReadyAt.toISOString() : null,
      vendorNote: vo.vendorNote,
      items: (vo.items || []).map((it: any) => ({
        id: it.id,
        productId: it.productId,
        productNameSnapshot: it.productNameSnapshot,
        saleUnitSnapshot: it.saleUnitSnapshot,
        unitPriceVnd: Number(it.unitPriceVnd),
        quantity: Number(it.quantity),
        lineSubtotalVnd: Number(it.lineSubtotalVnd),
      })),
    };
  }
}
