import { HttpStatus, Injectable } from '@nestjs/common';
import { AppException } from '../../../common/errors/app.exception.js';
import { ErrorCode } from '../../../common/errors/error-code.js';
import { PrismaService } from '../../../database/prisma.service.js';
import { OrderActorType, ParentOrderStatus, PaymentStatus, ReservationStatus, VendorOrderStatus } from '../../../generated/prisma/enums.js';
import type { ConfirmPreorderDto, RejectPreorderDto } from '../dto/vendor-order-actions.dto.js';
import type { VendorOrderQueryDto } from '../dto/order-query.dto.js';
import type { VendorOrderPaginationResponseDto, VendorOrderResponseDto } from '../dto/order-response.dto.js';
import type { PrismaTransactionClient } from '../../cart/contracts/checkout-quote.contract.js';
import { InventoryReservationService } from './inventory-reservation.service.js';
import { lockParentOrder } from './order-lock.js';

@Injectable()
export class VendorOrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reservationService: InventoryReservationService,
  ) {}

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
          vendor: { select: { id: true, displayName: true } },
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
        vendor: { select: { id: true, displayName: true } },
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
   * Nếu tất cả Vendor trong ParentOrder đều xác nhận -> chuyển ParentOrder sang READY_FOR_PAYMENT (mở hạn 15 phút trả tiền).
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
          'Đã quá thời hạn 24 giờ để xác nhận nguồn cung',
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
          vendor: { select: { id: true, displayName: true } },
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
        // Mở hạn chót thanh toán 15 phút cho Buyer
        const paymentExpiresAt = new Date(now.getTime() + 15 * 60 * 1000);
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
            reason: 'Tất cả nhà cung cấp đã xác nhận nguồn cung. Bắt đầu hạn chót thanh toán 15 phút.',
          },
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

      const updatedVo = await tx.vendorOrder.findUniqueOrThrow({
        where: { id: vendorOrderId },
        include: {
          vendor: { select: { id: true, displayName: true } },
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

      if (vo.status !== VendorOrderStatus.PAID) {
        throw new AppException(
          ErrorCode.INVALID_ORDER_TRANSITION,
          'Chỉ được bắt đầu chuẩn bị hàng khi đơn hàng đã được thanh toán (PAID)',
          HttpStatus.BAD_REQUEST,
        );
      }

      const updatedVo = await tx.vendorOrder.update({
        where: { id: vendorOrderId },
        data: { status: VendorOrderStatus.PREPARING },
        include: {
          vendor: { select: { id: true, displayName: true } },
          items: true,
        },
      });

      // Cập nhật trạng thái đơn cha sang PROCESSING nếu chưa
      if (vo.parentOrder.status === ParentOrderStatus.PAID) {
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

      if (vo.status !== VendorOrderStatus.PAID && vo.status !== VendorOrderStatus.PREPARING) {
        throw new AppException(
          ErrorCode.INVALID_ORDER_TRANSITION,
          'Chỉ có thể phân bổ tồn kho thực tế khi đơn hàng đã thanh toán',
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
          vendor: { select: { id: true, displayName: true } },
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

      if (vo.status !== VendorOrderStatus.PAID && vo.status !== VendorOrderStatus.PREPARING) {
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
          vendor: { select: { id: true, displayName: true } },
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
      vendorId: vo.vendorId,
      vendorDisplayName: vo.vendor?.displayName || 'Nhà cung cấp',
      status: vo.status,
      merchandiseSubtotalVnd: Number(vo.merchandiseSubtotalVnd),
      shippingFeeVnd: Number(vo.shippingFeeVnd),
      totalVnd: Number(vo.totalVnd),
      confirmedAt: vo.confirmedAt ? vo.confirmedAt.toISOString() : null,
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
