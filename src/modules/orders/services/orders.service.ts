import { HttpStatus, Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'node:crypto';
import { AppException } from '../../../common/errors/app.exception.js';
import { ErrorCode } from '../../../common/errors/error-code.js';
import { PrismaService } from '../../../database/prisma.service.js';
import {
  CheckoutType,
  CreditReservationStatus,
  DebtPaymentMode,
  OrderActorType,
  OrderFinancialStatus,
  ParentOrderStatus,
  PaymentAttemptStatus,
  PaymentProviderCode,
  PaymentSummaryStatus,
  PaymentStatus,
  RecurringOccurrenceStatus,
  VendorOrderStatus,
} from '../../../generated/prisma/enums.js';
import { CheckoutQuoteContractService } from '../../cart/contracts/checkout-quote.contract.js';
import { CreditReservationService, type ReserveForOrderParams } from '../../debt-core/credit-reservation.service.js';
import { DebtCheckoutService } from '../../debt-core/debt-checkout.service.js';
import { OrderPaymentLifecycleHooks } from '../contracts/order-payment-lifecycle.js';
import { toDbDate, vietnamToday } from '../../../common/utils/vietnam-date.js';
import type { CancelOrderDto } from '../dto/vendor-order-actions.dto.js';
import type { CreateOrderDto } from '../dto/create-order.dto.js';
import type { OrderQueryDto } from '../dto/order-query.dto.js';
import type {
  OrderPaginationResponseDto,
  OrderStatusHistoryResponseDto,
  ParentOrderResponseDto,
} from '../dto/order-response.dto.js';
import { InventoryReservationService } from './inventory-reservation.service.js';
import { lockParentOrder } from './order-lock.js';
import { OrderNumberGenerator } from './order-number.generator.js';
import { NotificationsService } from '../../notifications/notifications.service.js';

@Injectable()
export class OrdersService {
  private readonly paymentTtlMinutes: number;
  private readonly confirmationTtlHours: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly quoteContract: CheckoutQuoteContractService,
    private readonly reservationService: InventoryReservationService,
    private readonly orderNumberGen: OrderNumberGenerator,
    config: ConfigService,
    @Optional() private readonly notifications?: NotificationsService,
    @Optional() private readonly paymentHooks?: OrderPaymentLifecycleHooks,
    @Optional() private readonly debtCheckout?: DebtCheckoutService,
    @Optional() private readonly creditReservation?: CreditReservationService,
  ) {
    const payTtl = config.get<string | number>('ORDER_PAYMENT_TTL_MINUTES');
    this.paymentTtlMinutes = payTtl ? Number(payTtl) : 1440;
    const confTtl = config.get<string | number>('ORDER_CONFIRMATION_TTL_HOURS');
    this.confirmationTtlHours = confTtl ? Number(confTtl) : 48;
  }

  /**
   * Tạo ParentOrder và các VendorOrder từ CheckoutQuote hợp lệ kèm Idempotency-Key.
   */
  async createOrder(
    buyerId: string,
    idempotencyKey: string | undefined,
    dto: CreateOrderDto,
  ): Promise<ParentOrderResponseDto> {
    if (!idempotencyKey || idempotencyKey.trim().length === 0) {
      throw new AppException(
        ErrorCode.IDEMPOTENCY_KEY_REQUIRED,
        'Yêu cầu truyền header Idempotency-Key để chống tạo đơn trùng lặp',
        HttpStatus.BAD_REQUEST,
      );
    }

    const requestedMode = dto.paymentMode ?? DebtPaymentMode.FULL_PAYMENT;
    if (dto.vendorSelections && (dto.paymentMode || dto.upfrontBps !== undefined || dto.policyVersionId)) {
      throw new AppException(ErrorCode.VALIDATION_ERROR, 'Chỉ gửi lựa chọn thanh toán theo nhóm đơn', HttpStatus.UNPROCESSABLE_ENTITY);
    }
    const hashPayload =
      dto.vendorSelections
        ? {
            buyerId,
            checkoutQuoteId: dto.checkoutQuoteId,
            vendorSelections: [...dto.vendorSelections]
              .sort((a, b) => a.vendorGroupId.localeCompare(b.vendorGroupId))
              .map(({ vendorGroupId, paymentMode, upfrontBps, policyVersionId, policyFingerprint }) =>
                ({ vendorGroupId, paymentMode, upfrontBps, policyVersionId, policyFingerprint })),
          }
        : requestedMode === DebtPaymentMode.FULL_PAYMENT &&
      dto.upfrontBps === undefined &&
      !dto.policyVersionId
        ? { buyerId, checkoutQuoteId: dto.checkoutQuoteId }
        : {
            buyerId,
            checkoutQuoteId: dto.checkoutQuoteId,
            paymentMode: requestedMode,
            upfrontBps: dto.upfrontBps ?? null,
            policyVersionId: dto.policyVersionId ?? null,
          };
    const requestHash = createHash('sha256')
      .update(JSON.stringify(hashPayload))
      .digest('hex');

    // 1. Kiểm tra Idempotency Record trước khi thực thi
    const existingRecord = await this.prisma.orderIdempotencyRecord.findUnique({
      where: {
        buyerId_idempotencyKey: {
          buyerId,
          idempotencyKey,
        },
      },
      select: { parentOrderId: true, requestHash: true },
    });

    if (existingRecord) {
      if (existingRecord.requestHash === requestHash) {
        // Trả về kết quả đơn hàng đã tạo trước đó
        return this.getBuyerOrderDetail(buyerId, existingRecord.parentOrderId);
      }
      throw new AppException(
        ErrorCode.IDEMPOTENCY_KEY_CONFLICT,
        'Idempotency-Key đã được sử dụng cho một yêu cầu khác',
        HttpStatus.CONFLICT,
      );
    }

    // 2. Chạy tạo đơn trong một database transaction duy nhất
    const createdOrderId = await this.prisma.$transaction(async (tx) => {
      // Revalidate CheckoutQuote với sản phẩm, giá, tồn kho và Vendor eligibility
      const quote = await this.quoteContract.validateQuoteForOrderCreation(dto.checkoutQuoteId, buyerId, tx);

      const preparedTerms = this.debtCheckout
        ? await this.debtCheckout.validateAndPrepareOrderTerms(tx, buyerId, quote, {
            checkoutQuoteId: quote.id,
            paymentMode: requestedMode,
            ...(dto.vendorSelections ? { vendorSelections: dto.vendorSelections } : {}),
            ...(dto.upfrontBps !== undefined ? { upfrontBps: dto.upfrontBps } : {}),
            ...(dto.policyVersionId ? { policyVersionId: dto.policyVersionId } : {}),
          })
        : null;

      const paymentMode = preparedTerms?.paymentMode ?? requestedMode;
      if ((!preparedTerms && dto.vendorSelections) ||
        (paymentMode !== DebtPaymentMode.FULL_PAYMENT && (!preparedTerms || !this.creditReservation))) {
        throw new AppException(
          ErrorCode.CREDIT_NOT_APPROVED,
          'Hệ thống công nợ chưa sẵn sàng xử lý hình thức mua chịu',
          HttpStatus.SERVICE_UNAVAILABLE,
        );
      }

      const orderNumber = this.orderNumberGen.generateParentOrderNumber();
      const now = new Date();

      const isStock = quote.checkoutType === CheckoutType.IN_STOCK;
      const requiredUpfrontGoodsVnd = preparedTerms
        ? preparedTerms.requiredUpfrontGoodsVnd
        : quote.merchandiseSubtotalVnd;
      const requiredUpfrontTotalVnd = preparedTerms
        ? preparedTerms.requiredUpfrontTotalVnd
        : quote.totalVnd;
      const creditAmountVnd = preparedTerms ? preparedTerms.creditAmountVnd : 0;
      const noUpfrontDueNow =
        isStock && paymentMode !== DebtPaymentMode.FULL_PAYMENT && requiredUpfrontTotalVnd === 0;

      const initialParentStatus = !isStock
        ? ParentOrderStatus.AWAITING_VENDOR_CONFIRMATION
        : noUpfrontDueNow
          ? ParentOrderStatus.FINANCIAL_AUTHORIZED
          : ParentOrderStatus.PENDING_PAYMENT;

      const initialPaymentStatus = !isStock || noUpfrontDueNow
        ? PaymentStatus.NOT_REQUESTED
        : PaymentStatus.PENDING;

      const initialFinancialStatus = noUpfrontDueNow
        ? OrderFinancialStatus.FINANCIAL_AUTHORIZED
        : OrderFinancialStatus.PENDING_AUTHORIZATION;

      const paymentExpiresAt =
        isStock && !noUpfrontDueNow ? new Date(now.getTime() + this.paymentTtlMinutes * 60 * 1000) : null;
      const confirmationExpiresAt = !isStock
        ? new Date(now.getTime() + this.confirmationTtlHours * 3600 * 1000)
        : null;

      // Tạo ParentOrder
      const parentOrder = await tx.parentOrder.create({
        data: {
          orderNumber,
          buyerId,
          checkoutQuoteId: quote.id,
          checkoutType: quote.checkoutType,
          status: initialParentStatus,
          paymentStatus: initialPaymentStatus,
          paymentMode,
          financialStatus: initialFinancialStatus,
          policyVersionId: preparedTerms?.policyVersionId ?? null,
          merchandiseSubtotalVnd: BigInt(quote.merchandiseSubtotalVnd),
          shippingFeeVnd: BigInt(quote.shippingFeeVnd),
          totalVnd: BigInt(quote.totalVnd),
          requiredUpfrontGoodsVnd: BigInt(requiredUpfrontGoodsVnd),
          requiredUpfrontTotalVnd: BigInt(requiredUpfrontTotalVnd),
          creditAmountVnd: BigInt(creditAmountVnd),
          deliveryAddressSnapshot: quote.deliveryAddress as any,
          paymentExpiresAt,
          confirmationExpiresAt,
        },
      });

      // Đơn định kỳ: chốt kỳ giao nguyên tử để mỗi kỳ chỉ sinh tối đa một đơn, kể cả khi có nhiều báo giá song song.
      if (quote.recurringOccurrenceId) {
        const claimed = await tx.recurringOrderOccurrence.updateMany({
          where: {
            id: quote.recurringOccurrenceId,
            status: RecurringOccurrenceStatus.AWAITING_BUYER,
            deliveryDate: { gt: toDbDate(vietnamToday(now)) },
          },
          data: { status: RecurringOccurrenceStatus.ORDERED, parentOrderId: parentOrder.id },
        });
        if (claimed.count !== 1) {
          throw new AppException(
            ErrorCode.CONFLICT,
            'Kỳ giao định kỳ này đã được đặt, bỏ qua hoặc quá hạn xác nhận',
            HttpStatus.CONFLICT,
          );
        }
      }

      // Tạo các VendorOrder và OrderItems
      const initialVendorStatus = !isStock
        ? VendorOrderStatus.AWAITING_CONFIRMATION
        : noUpfrontDueNow
          ? VendorOrderStatus.FINANCIAL_AUTHORIZED
          : VendorOrderStatus.PENDING_PAYMENT;

      const createdVendorOrdersForCredit: ReserveForOrderParams['vendorOrders'] = [];
      const preorderVendorIds = new Set<string>();

      for (let idx = 0; idx < quote.vendorGroups.length; idx++) {
        const vg = quote.vendorGroups[idx]!;
        if (!isStock) preorderVendorIds.add(vg.vendorId);
        const voNumber = this.orderNumberGen.generateVendorOrderNumber(orderNumber, idx);
        const vgTerms = preparedTerms?.vendorOrderTerms.find((t) => t.vendorGroupId === vg.id);

        const vendorOrder = await tx.vendorOrder.create({
          data: {
            orderNumber: voNumber,
            parentOrderId: parentOrder.id,
            vendorId: vg.vendorId,
            status: initialVendorStatus,
            financialStatus: initialFinancialStatus,
            paymentMode: vgTerms?.paymentMode ?? paymentMode,
            policyVersionId: vgTerms?.policyVersionId ?? null,
            creditAccountId: vgTerms?.creditAccountId ?? null,
            creditorVendorId: vgTerms?.creditAccountId ? vg.vendorId : null,
            storePolicyVersionId: vgTerms?.storePolicyVersionId ?? null,
            policyFingerprint: vgTerms?.policyFingerprint ?? null,
            merchandiseSubtotalVnd: BigInt(vg.merchandiseSubtotalVnd),
            shippingFeeVnd: BigInt(vg.shippingFeeVnd),
            totalVnd: BigInt(vg.totalVnd),
            requiredUpfrontGoodsVnd: BigInt(vgTerms ? vgTerms.upfrontGoodsVnd : vg.merchandiseSubtotalVnd),
            requiredUpfrontTotalVnd: BigInt(vgTerms ? vgTerms.upfrontTotalVnd : vg.totalVnd),
            creditAmountVnd: BigInt(vgTerms ? vgTerms.creditAmountVnd : 0),
            ...(vgTerms ? { paymentTermsSnapshot: vgTerms.termsSnapshot as any } : {}),
          },
        });

        if (vgTerms) {
          createdVendorOrdersForCredit.push({
            vendorOrderId: vendorOrder.id,
            vendorId: vg.vendorId,
            goodsAmountVnd: vg.merchandiseSubtotalVnd,
            paymentMode: vgTerms.paymentMode,
            upfrontBps: vgTerms.upfrontBps,
            policyVersionId: vgTerms.policyVersionId,
            creditAmountVnd: vgTerms.creditAmountVnd,
          });
        }

        for (const item of vg.items) {
          const orderItem = await tx.orderItem.create({
            data: {
              vendorOrderId: vendorOrder.id,
              productId: item.productId,
              publishedRevisionId: item.publishedRevisionId,
              productNameSnapshot: item.productNameSnapshot,
              saleUnitSnapshot: item.saleUnitSnapshot,
              unitPriceVnd: BigInt(item.unitPriceVnd),
              quantity: item.quantity,
              minimumOrderQuantitySnapshot: item.minimumOrderQuantitySnapshot,
              preorderLeadDaysSnapshot: isStock ? null : item.preorderLeadDaysAtOrder ?? null,
              lineSubtotalVnd: BigInt(item.lineSubtotalVnd),
            },
          });

          // Đối với đơn IN_STOCK: Giữ tồn kho nguyên tử ngay khi tạo đơn
          if (isStock) {
            await this.reservationService.reserveStock(
              tx,
              orderItem.id,
              item.productId,
              item.quantity,
              paymentExpiresAt || undefined,
            );
          }
        }
      }

      if (isStock && paymentMode !== DebtPaymentMode.FULL_PAYMENT && this.creditReservation) {
        const reservationExpiresAt =
          paymentExpiresAt ?? new Date(now.getTime() + this.paymentTtlMinutes * 60 * 1000);
        await this.creditReservation.reserveForOrder(tx, {
          buyerId,
          checkoutAttemptId: idempotencyKey,
          expiresAt: reservationExpiresAt,
          vendorOrders: createdVendorOrdersForCredit,
        });
        if (noUpfrontDueNow) {
          await this.creditReservation.commitReservationsForOrder(tx, parentOrder.id);
        }
      }

      // Đánh dấu CheckoutQuote đã được sử dụng
      await this.quoteContract.markQuoteConsumed(quote.id, tx);

      // Gỡ các sản phẩm đã mua khỏi Giỏ hàng của Buyer (đơn định kỳ không lấy hàng từ giỏ)
      const cart = quote.recurringOccurrenceId ? null : await tx.cart.findUnique({ where: { buyerId } });
      if (cart) {
        const productIds = quote.items.map((i) => i.productId);
        await tx.cartItem.deleteMany({
          where: { cartId: cart.id, productId: { in: productIds } },
        });
      }

      // Lưu bản ghi Idempotency Record
      await tx.orderIdempotencyRecord.create({
        data: {
          buyerId,
          idempotencyKey,
          requestHash,
          parentOrderId: parentOrder.id,
        },
      });

      // Ghi nhật ký trạng thái đầu tiên
      await tx.orderStatusHistory.create({
        data: {
          parentOrderId: parentOrder.id,
          actorType: OrderActorType.BUYER,
          actorUserId: buyerId,
          previousStatus: 'NONE',
          newStatus: initialParentStatus,
          reason: 'Khởi tạo đơn hàng từ báo giá thanh toán',
        },
      });

      if (!isStock) {
        const vendorProfiles = await tx.vendorProfile.findMany({
          where: { id: { in: [...preorderVendorIds] } },
          select: { id: true, userId: true },
        });
        for (const vendor of vendorProfiles) {
          await this.notifications?.createIfMissing(tx, {
            userId: vendor.userId,
            title: 'Đơn đặt trước mới cần xác nhận',
            message: `Đơn hàng ${parentOrder.orderNumber} đang chờ nguồn cung trong tối đa 48 giờ.`,
            type: 'PREORDER_CONFIRMATION_REQUEST',
            orderId: parentOrder.id,
            dedupeKey: `preorder-request:${parentOrder.id}:${vendor.id}`,
          });
        }
      }

      return parentOrder.id;
    });

    return this.getBuyerOrderDetail(buyerId, createdOrderId);
  }

  /**
   * Danh sách đơn hàng của Buyer hiện tại.
   */
  async listBuyerOrders(buyerId: string, query: OrderQueryDto): Promise<OrderPaginationResponseDto> {
    const where: any = { buyerId };
    if (query.checkoutType) where.checkoutType = query.checkoutType;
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
      this.prisma.parentOrder.count({ where }),
      this.prisma.parentOrder.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          vendorOrders: {
            include: {
              vendor: { select: { id: true, displayName: true } },
              statusHistory: { where: { newStatus: 'SHIPPED' }, select: { reason: true }, take: 1 },
              items: true,
            },
          },
        },
      }),
    ]);

    return {
      items: orders.map((o) => this.mapParentOrder(o)),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit) || 1,
    };
  }

  /**
   * Xem chi tiết đơn hàng của Buyer.
   */
  async getBuyerOrderDetail(buyerId: string, orderId: string): Promise<ParentOrderResponseDto> {
    const order = await this.prisma.parentOrder.findUnique({
      where: { id: orderId },
      include: {
        vendorOrders: {
          include: {
            vendor: { select: { id: true, displayName: true } },
              statusHistory: { where: { newStatus: 'SHIPPED' }, select: { reason: true }, take: 1 },
            items: true,
          },
        },
      },
    });

    if (!order) {
      throw new AppException(ErrorCode.ORDER_NOT_FOUND, 'Không tìm thấy đơn hàng', HttpStatus.NOT_FOUND);
    }

    if (order.buyerId !== buyerId) {
      throw new AppException(ErrorCode.FORBIDDEN, 'Bạn không có quyền truy cập đơn hàng này', HttpStatus.FORBIDDEN);
    }

    return this.mapParentOrder(order);
  }

  /**
   * Xem lịch sử trạng thái của đơn hàng cho Buyer.
   */
  async getBuyerOrderHistory(buyerId: string, orderId: string): Promise<OrderStatusHistoryResponseDto[]> {
    const order = await this.prisma.parentOrder.findUnique({
      where: { id: orderId },
      select: { buyerId: true },
    });

    if (!order) {
      throw new AppException(ErrorCode.ORDER_NOT_FOUND, 'Không tìm thấy đơn hàng', HttpStatus.NOT_FOUND);
    }

    if (order.buyerId !== buyerId) {
      throw new AppException(ErrorCode.FORBIDDEN, 'Bạn không có quyền truy cập lịch sử đơn hàng này', HttpStatus.FORBIDDEN);
    }

    const history = await this.prisma.orderStatusHistory.findMany({
      where: { parentOrderId: orderId },
      orderBy: { createdAt: 'desc' },
    });

    return history.map((h) => ({
      id: h.id,
      actorType: h.actorType,
      previousStatus: h.previousStatus,
      newStatus: h.newStatus,
      reason: h.reason,
      createdAt: h.createdAt.toISOString(),
    }));
  }

  /**
   * Xem lịch sử trạng thái của đơn hàng cho Admin.
   */
  async getAdminOrderHistory(orderId: string): Promise<OrderStatusHistoryResponseDto[]> {
    const order = await this.prisma.parentOrder.findUnique({
      where: { id: orderId },
      select: { id: true },
    });

    if (!order) {
      throw new AppException(ErrorCode.ORDER_NOT_FOUND, 'Không tìm thấy đơn hàng', HttpStatus.NOT_FOUND);
    }

    const history = await this.prisma.orderStatusHistory.findMany({
      where: { parentOrderId: orderId },
      orderBy: { createdAt: 'desc' },
    });

    return history.map((h) => ({
      id: h.id,
      actorType: h.actorType,
      previousStatus: h.previousStatus,
      newStatus: h.newStatus,
      reason: h.reason,
      createdAt: h.createdAt.toISOString(),
    }));
  }

  /**
   * Buyer tự hủy đơn hàng (chỉ khi đơn chưa thanh toán hoặc đang chờ Vendor confirm).
   */
  async cancelOrderByBuyer(
    buyerId: string,
    orderId: string,
    dto?: CancelOrderDto,
    verifiedPayosCancellation?: { attemptId: string; reference: string; amountVnd: bigint },
  ): Promise<ParentOrderResponseDto> {
    return this.prisma.$transaction(async (tx) => {
      await lockParentOrder(tx, orderId);
      const order = await tx.parentOrder.findUnique({
        where: { id: orderId },
      });

      if (!order) {
        throw new AppException(ErrorCode.ORDER_NOT_FOUND, 'Không tìm thấy đơn hàng', HttpStatus.NOT_FOUND);
      }

      if (order.buyerId !== buyerId) {
        throw new AppException(ErrorCode.FORBIDDEN, 'Bạn không có quyền hủy đơn hàng này', HttpStatus.FORBIDDEN);
      }

      // Kiểm tra trạng thái cho phép hủy
      const cancellableStatuses: ParentOrderStatus[] = [
        ParentOrderStatus.PENDING_PAYMENT,
        ParentOrderStatus.AWAITING_VENDOR_CONFIRMATION,
        ParentOrderStatus.READY_FOR_PAYMENT,
      ];

      if (!cancellableStatuses.includes(order.status) || order.paymentStatus === PaymentStatus.SUCCEEDED) {
        throw new AppException(
          ErrorCode.ORDER_NOT_CANCELLABLE,
          `Đơn hàng đang ở trạng thái "${order.status}", người mua không thể hủy trực tiếp`,
          HttpStatus.BAD_REQUEST,
        );
      }

      if (verifiedPayosCancellation) {
        const attempt = await tx.paymentAttempt.findFirst({
          where: {
            id: verifiedPayosCancellation.attemptId,
            provider: PaymentProviderCode.PAYOS,
            providerReference: verifiedPayosCancellation.reference,
            amountVnd: verifiedPayosCancellation.amountVnd,
            status: PaymentAttemptStatus.PENDING,
            payment: { parentOrderId: orderId, buyerId, status: PaymentSummaryStatus.PENDING, successfulAttemptId: null },
          },
          select: { id: true },
        });
        if (!attempt || order.paymentStatus === PaymentStatus.PARTIALLY_PAID ||
          (order.status !== ParentOrderStatus.PENDING_PAYMENT && order.status !== ParentOrderStatus.READY_FOR_PAYMENT)) {
          throw new AppException(ErrorCode.INVALID_PAYMENT_TRANSITION, 'Giao dịch PayOS đã thay đổi, không thể hủy đơn', HttpStatus.CONFLICT);
        }
      }

      // Cập nhật trạng thái sang CANCELLED
      await tx.parentOrder.update({
        where: { id: orderId },
        data: { status: ParentOrderStatus.CANCELLED },
      });

      await tx.vendorOrder.updateMany({
        where: { parentOrderId: orderId },
        data: { status: VendorOrderStatus.CANCELLED },
      });

      // Giải phóng tồn kho đã giữ (nếu có) và hạn mức giữ chỗ công nợ
      await this.reservationService.releaseReservationsForOrder(tx, orderId);
      await this.creditReservation?.releaseReservationsForOrder(
        tx,
        orderId,
        CreditReservationStatus.RELEASED,
      );

      // Ghi nhật ký trạng thái
      await tx.orderStatusHistory.create({
        data: {
          parentOrderId: orderId,
          actorType: OrderActorType.BUYER,
          actorUserId: buyerId,
          previousStatus: order.status,
          newStatus: ParentOrderStatus.CANCELLED,
          reason: dto?.reason || 'Người mua tự hủy đơn hàng',
        },
      });

      await this.paymentHooks?.notifyOrderClosed(tx, {
        orderId,
        reason: 'CANCELLED_BY_BUYER',
        actorType: OrderActorType.BUYER,
        actorUserId: buyerId,
      });

      const updated = await tx.parentOrder.findUniqueOrThrow({
        where: { id: orderId },
        include: {
          vendorOrders: {
            include: {
              vendor: { select: { id: true, displayName: true } },
              statusHistory: { where: { newStatus: 'SHIPPED' }, select: { reason: true }, take: 1 },
              items: true,
            },
          },
        },
      });

      return this.mapParentOrder(updated);
    });
  }

  /**
   * Danh sách đơn hàng dành cho Quản trị viên (Admin).
   */
  async listAdminOrders(query: OrderQueryDto): Promise<OrderPaginationResponseDto> {
    const where: any = {};
    if (query.checkoutType) where.checkoutType = query.checkoutType;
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
      this.prisma.parentOrder.count({ where }),
      this.prisma.parentOrder.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          vendorOrders: {
            include: {
              vendor: { select: { id: true, displayName: true } },
              statusHistory: { where: { newStatus: 'SHIPPED' }, select: { reason: true }, take: 1 },
              items: true,
            },
          },
        },
      }),
    ]);

    return {
      items: orders.map((o) => this.mapParentOrder(o)),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit) || 1,
    };
  }

  /**
   * Xem chi tiết đơn hàng cho Admin.
   */
  async getAdminOrderDetail(orderId: string): Promise<ParentOrderResponseDto> {
    const order = await this.prisma.parentOrder.findUnique({
      where: { id: orderId },
      include: {
        vendorOrders: {
          include: {
            vendor: { select: { id: true, displayName: true } },
              statusHistory: { where: { newStatus: 'SHIPPED' }, select: { reason: true }, take: 1 },
            items: true,
          },
        },
      },
    });

    if (!order) {
      throw new AppException(ErrorCode.ORDER_NOT_FOUND, 'Không tìm thấy đơn hàng', HttpStatus.NOT_FOUND);
    }

    return this.mapParentOrder(order);
  }

  /**
   * Admin hủy đơn hàng khẩn cấp (kèm lý do và ghi nhận nghĩa vụ hoàn tiền nếu đã thanh toán).
   */
  async cancelOrderByAdmin(adminUserId: string, orderId: string, reason: string): Promise<ParentOrderResponseDto> {
    return this.prisma.$transaction(async (tx) => {
      await lockParentOrder(tx, orderId);
      const order = await tx.parentOrder.findUnique({ where: { id: orderId } });
      if (!order) {
        throw new AppException(ErrorCode.ORDER_NOT_FOUND, 'Không tìm thấy đơn hàng', HttpStatus.NOT_FOUND);
      }

      if (order.status === ParentOrderStatus.CANCELLED) {
        throw new AppException(ErrorCode.CONFLICT, 'Đơn hàng đã bị hủy trước đó', HttpStatus.CONFLICT);
      }

      const isPaid = order.paymentStatus === PaymentStatus.SUCCEEDED;

      await tx.parentOrder.update({
        where: { id: orderId },
        data: {
          status: ParentOrderStatus.CANCELLED,
          paymentStatus: isPaid ? PaymentStatus.REFUND_REQUIRED : order.paymentStatus,
        },
      });

      await tx.vendorOrder.updateMany({
        where: { parentOrderId: orderId },
        data: { status: VendorOrderStatus.CANCELLED },
      });

      // Giải phóng kho đã giữ và hạn mức giữ chỗ công nợ (nếu chưa nghiệm thu)
      await this.reservationService.releaseReservationsForOrder(tx, orderId);
      await this.creditReservation?.releaseReservationsForOrder(
        tx,
        orderId,
        CreditReservationStatus.RELEASED,
      );

      await tx.orderStatusHistory.create({
        data: {
          parentOrderId: orderId,
          actorType: OrderActorType.ADMIN,
          actorUserId: adminUserId,
          previousStatus: order.status,
          newStatus: ParentOrderStatus.CANCELLED,
          reason: `Quản trị viên hủy đơn: ${reason}${isPaid ? ' (Yêu cầu ghi nhận hoàn tiền cho Buyer)' : ''}`,
        },
      });

      await this.paymentHooks?.notifyOrderClosed(tx, {
        orderId,
        reason: 'CANCELLED_BY_ADMIN',
        actorType: OrderActorType.ADMIN,
        actorUserId: adminUserId,
      });

      const updated = await tx.parentOrder.findUniqueOrThrow({
        where: { id: orderId },
        include: {
          vendorOrders: {
            include: {
              vendor: { select: { id: true, displayName: true } },
              statusHistory: { where: { newStatus: 'SHIPPED' }, select: { reason: true }, take: 1 },
              items: true,
            },
          },
        },
      });

      return this.mapParentOrder(updated);
    });
  }

  private mapParentOrder(o: any): ParentOrderResponseDto {
    return {
      id: o.id,
      orderNumber: o.orderNumber,
      buyerId: o.buyerId,
      checkoutType: o.checkoutType,
      status: o.status,
      paymentStatus: o.paymentStatus,
      paymentMode: o.paymentMode ?? DebtPaymentMode.FULL_PAYMENT,
      financialStatus: o.financialStatus ?? OrderFinancialStatus.PENDING_AUTHORIZATION,
      policyVersionId: o.policyVersionId ?? null,
      merchandiseSubtotalVnd: Number(o.merchandiseSubtotalVnd),
      shippingFeeVnd: Number(o.shippingFeeVnd),
      totalVnd: Number(o.totalVnd),
      requiredUpfrontGoodsVnd: Number(o.requiredUpfrontGoodsVnd ?? 0),
      requiredUpfrontTotalVnd: Number(o.requiredUpfrontTotalVnd ?? 0),
      creditAmountVnd: Number(o.creditAmountVnd ?? 0),
      deliveryAddress: o.deliveryAddressSnapshot,
      paymentExpiresAt: o.paymentExpiresAt ? o.paymentExpiresAt.toISOString() : null,
      confirmationExpiresAt: o.confirmationExpiresAt ? o.confirmationExpiresAt.toISOString() : null,
      createdAt: o.createdAt.toISOString(),
      vendorOrders: (o.vendorOrders || []).map((vo: any) => ({
        id: vo.id,
        orderNumber: vo.orderNumber,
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
        trackingCode: vo.statusHistory?.[0]?.reason?.match(/^Mã vận đơn: (.+)$/)?.[1] ?? null,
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
      })),
    };
  }
}
