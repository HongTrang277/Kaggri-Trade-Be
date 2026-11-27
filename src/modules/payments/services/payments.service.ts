import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { AppException } from '../../../common/errors/app.exception.js';
import { ErrorCode } from '../../../common/errors/error-code.js';
import { PrismaService } from '../../../database/prisma.service.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import {
  OrderActorType,
  ParentOrderStatus,
  PaymentAttemptStatus,
  PaymentRefundStatus,
  PaymentStatus,
  PaymentSummaryStatus,
  PaymentTransactionStatus,
  PaymentTransactionType,
} from '../../../generated/prisma/enums.js';
import { PaymentIntegrationContractService } from '../../orders/contracts/payment-integration.contract.js';
import type { AdminPaymentQueryDto } from '../dto/payment-query.dto.js';
import { PAYMENT_PROVIDER, type PaymentProvider } from '../providers/payment-provider.js';
import {
  PAYMENT_TRANSACTION_OPTIONS,
  PaymentAuditAction,
  recordPaymentAudit,
  type PaymentActor,
} from './payment-audit.js';

const MAX_IDEMPOTENCY_KEY_LENGTH = 128;

@Injectable()
export class PaymentsService {
  private readonly attemptTtlMinutes: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly orderContract: PaymentIntegrationContractService,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
    private readonly config: ConfigService,
  ) {
    this.attemptTtlMinutes = Number(config.get<string>('PAYMENT_ATTEMPT_TTL_MINUTES') ?? 15);
  }

  /**
   * Tạo hoặc lấy lần thử đang hợp lệ. Số tiền luôn lấy từ snapshot đơn hàng, không nhận từ client.
   * Cùng Idempotency-Key trả về đúng lần thử đã tạo; muốn thử lại sau khi thất bại dùng khóa mới.
   */
  async initiatePayment(buyerId: string, orderId: string, idempotencyKey: string | undefined, actor?: PaymentActor) {
    const key = idempotencyKey?.trim();
    if (!key) {
      throw new AppException(ErrorCode.IDEMPOTENCY_KEY_REQUIRED, 'Yêu cầu truyền header Idempotency-Key', HttpStatus.BAD_REQUEST);
    }
    if (key.length > MAX_IDEMPOTENCY_KEY_LENGTH) {
      throw new AppException(ErrorCode.VALIDATION_ERROR, `Idempotency-Key tối đa ${MAX_IDEMPOTENCY_KEY_LENGTH} ký tự`, HttpStatus.BAD_REQUEST);
    }
    const resolvedActor: PaymentActor = actor ?? { type: OrderActorType.BUYER, userId: buyerId };

    return this.prisma.$transaction(async (tx) => {
      await this.orderContract.lockOrder(tx, orderId);
      const order = await tx.parentOrder.findUnique({
        where: { id: orderId },
        include: {
          vendorOrders: {
            select: { totalVnd: true, requiredUpfrontTotalVnd: true },
          },
        },
      });
      if (!order) {
        throw new AppException(ErrorCode.ORDER_NOT_FOUND, 'Không tìm thấy đơn hàng', HttpStatus.NOT_FOUND);
      }
      if (order.buyerId !== buyerId) {
        throw new AppException(ErrorCode.FORBIDDEN, 'Bạn không có quyền thanh toán đơn hàng này', HttpStatus.FORBIDDEN);
      }

      let payment = await tx.payment.findUnique({ where: { parentOrderId: orderId } });
      if (payment) {
        const replay = await tx.paymentAttempt.findUnique({
          where: { paymentId_idempotencyKey: { paymentId: payment.id, idempotencyKey: key } },
        });
        if (replay) return this.mapInitiation(payment.id, orderId, payment.currency, replay);
      }

      const now = new Date();
      this.assertOrderPayable(order, now);
      const isCreditOrDeposit = Boolean(
        order.paymentMode && order.paymentMode !== 'FULL_PAYMENT',
      );
      const payNowVnd = isCreditOrDeposit ? order.requiredUpfrontTotalVnd : order.totalVnd;
      if (payNowVnd <= 0n) {
        throw new AppException(
          ErrorCode.PAYMENT_NOT_ALLOWED,
          'Đơn hàng không có khoản tiền trả trước cần thanh toán ngay',
          HttpStatus.CONFLICT,
        );
      }
      const allocatedTotal = order.vendorOrders.reduce(
        (sum, vendorOrder) =>
          sum + (isCreditOrDeposit ? vendorOrder.requiredUpfrontTotalVnd : vendorOrder.totalVnd),
        0n,
      );
      if (allocatedTotal !== payNowVnd) {
        throw new AppException(ErrorCode.PAYMENT_NOT_ALLOWED, 'Tổng tiền đơn hàng không khớp với các đơn con, cần kiểm tra lại', HttpStatus.CONFLICT);
      }

      payment ??= await tx.payment.create({
        data: { parentOrderId: orderId, buyerId, amountVnd: payNowVnd, status: PaymentSummaryStatus.UNPAID },
      });

      const active = await tx.paymentAttempt.findFirst({
        where: { paymentId: payment.id, status: PaymentAttemptStatus.PENDING },
      });
      if (active && active.expiresAt > now) return this.mapInitiation(payment.id, orderId, payment.currency, active);
      if (active) {
        await tx.paymentAttempt.update({
          where: { id: active.id },
          data: { status: PaymentAttemptStatus.EXPIRED, completedAt: now },
        });
        await recordPaymentAudit(tx, { paymentId: payment.id, attemptId: active.id, action: PaymentAuditAction.PAYMENT_EXPIRED, actor: resolvedActor });
      }

      // Lần thử mới không bao giờ kéo dài hạn thanh toán của đơn.
      const attemptDeadline = new Date(now.getTime() + this.attemptTtlMinutes * 60_000);
      const expiresAt = order.paymentExpiresAt && order.paymentExpiresAt < attemptDeadline ? order.paymentExpiresAt : attemptDeadline;
      const attemptId = randomUUID();
      const { providerReference } = await this.provider.createPayment({ attemptId, amountVnd: Number(payNowVnd), expiresAt });
      const attempt = await tx.paymentAttempt.create({
        data: {
          id: attemptId,
          paymentId: payment.id,
          provider: this.provider.code,
          providerReference,
          idempotencyKey: key,
          status: PaymentAttemptStatus.PENDING,
          amountVnd: payNowVnd,
          expiresAt,
        },
      });
      await tx.payment.update({ where: { id: payment.id }, data: { status: PaymentSummaryStatus.PENDING } });
      await recordPaymentAudit(tx, {
        paymentId: payment.id,
        attemptId,
        action: PaymentAuditAction.PAYMENT_INITIATED,
        actor: resolvedActor,
        previousStatus: payment.status,
        nextStatus: PaymentSummaryStatus.PENDING,
        metadata: { amountVnd: Number(payNowVnd), provider: this.provider.code },
      });
      return this.mapInitiation(payment.id, orderId, payment.currency, attempt);
    }, PAYMENT_TRANSACTION_OPTIONS);
  }

  async getOrderPayment(buyerId: string, orderId: string) {
    const order = await this.prisma.parentOrder.findUnique({
      where: { id: orderId },
      select: {
        id: true,
        orderNumber: true,
        buyerId: true,
        totalVnd: true,
        paymentMode: true,
        requiredUpfrontTotalVnd: true,
        paymentExpiresAt: true,
        status: true,
      },
    });
    if (!order) throw new AppException(ErrorCode.ORDER_NOT_FOUND, 'Không tìm thấy đơn hàng', HttpStatus.NOT_FOUND);
    if (order.buyerId !== buyerId) {
      throw new AppException(ErrorCode.FORBIDDEN, 'Bạn không có quyền xem thanh toán của đơn hàng này', HttpStatus.FORBIDDEN);
    }

    const payment = await this.prisma.payment.findUnique({
      where: { parentOrderId: orderId },
      include: {
        attempts: { orderBy: { createdAt: 'desc' }, take: 1, select: { provider: true, providerReference: true } },
        successfulAttempt: { select: { provider: true, providerReference: true } },
        refunds: { select: { amountVnd: true, status: true } },
      },
    });
    const reference = payment?.successfulAttempt ?? payment?.attempts[0] ?? null;
    const awaitingPayment = order.status === ParentOrderStatus.PENDING_PAYMENT || order.status === ParentOrderStatus.READY_FOR_PAYMENT;
    const remainingMs = awaitingPayment && order.paymentExpiresAt ? order.paymentExpiresAt.getTime() - Date.now() : 0;
    const isCreditOrDeposit = Boolean(order.paymentMode && order.paymentMode !== 'FULL_PAYMENT');
    const fallbackAmountVnd = isCreditOrDeposit ? order.requiredUpfrontTotalVnd : order.totalVnd;

    return {
      orderId: order.id,
      orderNumber: order.orderNumber,
      paymentId: payment?.id ?? null,
      status: payment?.status ?? PaymentSummaryStatus.UNPAID,
      amountVnd: Number(payment?.amountVnd ?? fallbackAmountVnd),
      currency: payment?.currency ?? 'VND',
      provider: reference?.provider ?? null,
      paymentReference: reference?.providerReference ?? null,
      paidAt: payment?.paidAt?.toISOString() ?? null,
      paymentExpiresAt: order.paymentExpiresAt?.toISOString() ?? null,
      remainingSeconds: Math.max(0, Math.floor(remainingMs / 1000)),
      refund: this.refundSummary(payment?.refunds ?? []),
    };
  }

  async listAttempts(buyerId: string, paymentId: string) {
    await this.assertBuyerOwnsPayment(buyerId, paymentId);
    const attempts = await this.prisma.paymentAttempt.findMany({ where: { paymentId }, orderBy: { createdAt: 'desc' } });
    return attempts.map((attempt) => this.mapAttempt(attempt));
  }

  async listTransactions(buyerId: string, paymentId: string) {
    await this.assertBuyerOwnsPayment(buyerId, paymentId);
    const transactions = await this.prisma.paymentTransaction.findMany({ where: { paymentId }, orderBy: { occurredAt: 'asc' } });
    return transactions.map((transaction) => this.mapTransaction(transaction));
  }

  async listAdminPayments(query: AdminPaymentQueryDto) {
    const where: Prisma.PaymentWhereInput = {};
    if (query.status) where.status = query.status;
    if (query.buyerId) where.buyerId = query.buyerId;
    if (query.orderNumber) where.parentOrder = { orderNumber: query.orderNumber };
    if (query.requiresReconciliation !== undefined) where.requiresReconciliation = query.requiresReconciliation;
    if (query.fromDate || query.toDate) {
      where.createdAt = {
        ...(query.fromDate ? { gte: new Date(query.fromDate) } : {}),
        ...(query.toDate ? { lte: new Date(query.toDate) } : {}),
      };
    }
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const [total, payments] = await Promise.all([
      this.prisma.payment.count({ where }),
      this.prisma.payment.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: { parentOrder: { select: { orderNumber: true, status: true, paymentStatus: true } } },
      }),
    ]);
    return {
      items: payments.map((payment) => ({
        ...this.mapPaymentCore(payment),
        orderNumber: payment.parentOrder.orderNumber,
        orderStatus: payment.parentOrder.status,
        orderPaymentStatus: payment.parentOrder.paymentStatus,
      })),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit) || 1,
    };
  }

  async getAdminPaymentDetail(paymentId: string) {
    const payment = await this.prisma.payment.findUnique({
      where: { id: paymentId },
      include: {
        parentOrder: { select: { orderNumber: true, status: true, paymentStatus: true } },
        attempts: { orderBy: { createdAt: 'desc' } },
        transactions: { orderBy: { occurredAt: 'asc' } },
        allocations: { include: { vendorOrder: { select: { orderNumber: true, vendorId: true, status: true } } } },
        refunds: { orderBy: { requestedAt: 'asc' }, include: { allocations: true } },
        events: { orderBy: { receivedAt: 'asc' } },
        auditEvents: { orderBy: { occurredAt: 'asc' } },
      },
    });
    if (!payment) throw new AppException(ErrorCode.PAYMENT_NOT_FOUND, 'Không tìm thấy thanh toán', HttpStatus.NOT_FOUND);

    const capturedVnd = payment.transactions
      .filter((t) => t.transactionType === PaymentTransactionType.PAYMENT_CAPTURE && t.status === PaymentTransactionStatus.SUCCEEDED)
      .reduce((sum, t) => sum + Number(t.amountVnd), 0);
    const summary = this.refundSummary(payment.refunds);

    return {
      ...this.mapPaymentCore(payment),
      orderNumber: payment.parentOrder.orderNumber,
      orderStatus: payment.parentOrder.status,
      orderPaymentStatus: payment.parentOrder.paymentStatus,
      financialSummary: {
        capturedVnd,
        refundedVnd: summary.refundedVnd,
        pendingRefundVnd: summary.pendingRefundVnd,
        remainingRefundableVnd: capturedVnd - summary.refundedVnd - summary.pendingRefundVnd,
        // Tiền Buyer đã trả không phải doanh thu Kaggri và chưa phải tiền đã trả Vendor (Module 9).
        heldForFulfillmentVnd: payment.status === PaymentSummaryStatus.REFUND_REQUIRED ? 0 : capturedVnd - summary.refundedVnd,
      },
      attempts: payment.attempts.map((attempt) => this.mapAttempt(attempt)),
      transactions: payment.transactions.map((transaction) => this.mapTransaction(transaction)),
      allocations: payment.allocations.map((allocation) => ({
        id: allocation.id,
        vendorOrderId: allocation.vendorOrderId,
        vendorOrderNumber: allocation.vendorOrder.orderNumber,
        vendorId: allocation.vendorOrder.vendorId,
        merchandiseAmountVnd: Number(allocation.merchandiseAmountVnd),
        shippingAmountVnd: Number(allocation.shippingAmountVnd),
        totalAllocatedVnd: Number(allocation.totalAllocatedVnd),
      })),
      refunds: payment.refunds.map((refund) => this.mapRefund(refund)),
      events: payment.events.map((event) => ({
        id: event.id,
        attemptId: event.attemptId,
        providerEventId: event.providerEventId,
        eventType: event.eventType,
        processingStatus: event.processingStatus,
        occurredAt: event.occurredAt.toISOString(),
        receivedAt: event.receivedAt.toISOString(),
        sanitizedMetadata: event.sanitizedMetadata,
      })),
      auditTrail: payment.auditEvents.map((event) => this.mapAudit(event)),
    };
  }

  async getAuditTrail(paymentId: string) {
    const payment = await this.prisma.payment.findUnique({ where: { id: paymentId }, select: { id: true } });
    if (!payment) throw new AppException(ErrorCode.PAYMENT_NOT_FOUND, 'Không tìm thấy thanh toán', HttpStatus.NOT_FOUND);
    const events = await this.prisma.paymentAuditEvent.findMany({ where: { paymentId }, orderBy: { occurredAt: 'asc' } });
    return events.map((event) => this.mapAudit(event));
  }

  /**
   * Ghi nhận quyết định đối soát có lý do. Chỉ gỡ cờ cần đối soát: không tạo giao dịch,
   * không đổi trạng thái đơn và không thể dùng để đánh dấu đã thanh toán.
   */
  async resolveReconciliation(paymentId: string, reason: string, actor: PaymentActor) {
    return this.prisma.$transaction(async (tx) => {
      const located = await tx.payment.findUnique({ where: { id: paymentId }, select: { parentOrderId: true } });
      if (!located) throw new AppException(ErrorCode.PAYMENT_NOT_FOUND, 'Không tìm thấy thanh toán', HttpStatus.NOT_FOUND);
      await this.orderContract.lockOrder(tx, located.parentOrderId);

      const payment = await tx.payment.findUniqueOrThrow({ where: { id: paymentId } });
      if (!payment.requiresReconciliation) {
        throw new AppException(ErrorCode.INVALID_PAYMENT_TRANSITION, 'Thanh toán này không có mục cần đối soát', HttpStatus.CONFLICT);
      }
      const updated = await tx.payment.update({ where: { id: paymentId }, data: { requiresReconciliation: false } });
      await recordPaymentAudit(tx, {
        paymentId,
        action: PaymentAuditAction.RECONCILIATION_RESOLVED,
        actor,
        metadata: { reason, reconciliationReason: payment.reconciliationReason },
      });
      return this.mapPaymentCore(updated);
    }, PAYMENT_TRANSACTION_OPTIONS);
  }

  private assertOrderPayable(
    order: { status: ParentOrderStatus; paymentStatus: PaymentStatus; paymentExpiresAt: Date | null },
    now: Date,
  ): void {
    if (order.status === ParentOrderStatus.AWAITING_VENDOR_CONFIRMATION) {
      throw new AppException(ErrorCode.PAYMENT_NOT_ALLOWED, 'Đơn đặt trước đang chờ nhà cung cấp xác nhận, chưa thể thanh toán', HttpStatus.CONFLICT);
    }
    if (order.paymentStatus === PaymentStatus.SUCCEEDED) {
      throw new AppException(ErrorCode.PAYMENT_NOT_ALLOWED, 'Đơn hàng đã được thanh toán', HttpStatus.CONFLICT);
    }
    if (order.status === ParentOrderStatus.PAYMENT_EXPIRED) {
      throw new AppException(ErrorCode.PAYMENT_EXPIRED, 'Đơn hàng đã quá hạn thanh toán', HttpStatus.GONE);
    }
    if (order.status !== ParentOrderStatus.PENDING_PAYMENT && order.status !== ParentOrderStatus.READY_FOR_PAYMENT) {
      throw new AppException(ErrorCode.PAYMENT_NOT_ALLOWED, `Đơn hàng đang ở trạng thái "${order.status}", không thể thanh toán`, HttpStatus.CONFLICT);
    }
    if (order.paymentStatus === PaymentStatus.REFUND_REQUIRED) {
      throw new AppException(ErrorCode.PAYMENT_NOT_ALLOWED, 'Đơn hàng đang có khoản tiền chờ đối soát, không thể thanh toán thêm', HttpStatus.CONFLICT);
    }
    if (order.paymentExpiresAt && now > order.paymentExpiresAt) {
      throw new AppException(ErrorCode.PAYMENT_EXPIRED, 'Đơn hàng đã quá hạn thanh toán', HttpStatus.GONE);
    }
  }

  private async assertBuyerOwnsPayment(buyerId: string, paymentId: string): Promise<void> {
    const payment = await this.prisma.payment.findUnique({ where: { id: paymentId }, select: { buyerId: true } });
    if (!payment) throw new AppException(ErrorCode.PAYMENT_NOT_FOUND, 'Không tìm thấy thanh toán', HttpStatus.NOT_FOUND);
    if (payment.buyerId !== buyerId) {
      throw new AppException(ErrorCode.FORBIDDEN, 'Bạn không có quyền xem thanh toán này', HttpStatus.FORBIDDEN);
    }
  }

  private refundSummary(refunds: { amountVnd: bigint; status: PaymentRefundStatus }[]) {
    const sumOf = (...statuses: PaymentRefundStatus[]) =>
      refunds.filter((refund) => statuses.includes(refund.status)).reduce((sum, refund) => sum + Number(refund.amountVnd), 0);
    return {
      refundedVnd: sumOf(PaymentRefundStatus.SUCCEEDED),
      pendingRefundVnd: sumOf(PaymentRefundStatus.PENDING, PaymentRefundStatus.FAILED),
    };
  }

  private mapInitiation(
    paymentId: string,
    orderId: string,
    currency: string,
    attempt: { id: string; provider: string; providerReference: string; amountVnd: bigint; status: PaymentAttemptStatus; expiresAt: Date },
  ) {
    const amountNumber = Number(attempt.amountVnd);

    return {
      paymentId,
      attemptId: attempt.id,
      orderId,
      provider: attempt.provider,
      paymentReference: attempt.providerReference,
      amountVnd: amountNumber,
      currency,
      status: attempt.status,
      expiresAt: attempt.expiresAt.toISOString(),
    };
  }

  private mapPaymentCore(payment: {
    id: string;
    parentOrderId: string;
    buyerId: string;
    amountVnd: bigint;
    currency: string;
    status: PaymentSummaryStatus;
    paidAt: Date | null;
    requiresReconciliation: boolean;
    reconciliationReason: string | null;
    createdAt: Date;
  }) {
    return {
      id: payment.id,
      orderId: payment.parentOrderId,
      buyerId: payment.buyerId,
      amountVnd: Number(payment.amountVnd),
      currency: payment.currency,
      status: payment.status,
      paidAt: payment.paidAt?.toISOString() ?? null,
      requiresReconciliation: payment.requiresReconciliation,
      reconciliationReason: payment.reconciliationReason,
      createdAt: payment.createdAt.toISOString(),
    };
  }

  private mapAttempt(attempt: {
    id: string;
    provider: string;
    providerReference: string;
    status: PaymentAttemptStatus;
    amountVnd: bigint;
    expiresAt: Date;
    completedAt: Date | null;
    failureCode: string | null;
    createdAt: Date;
  }) {
    return {
      id: attempt.id,
      provider: attempt.provider,
      paymentReference: attempt.providerReference,
      status: attempt.status,
      amountVnd: Number(attempt.amountVnd),
      expiresAt: attempt.expiresAt.toISOString(),
      completedAt: attempt.completedAt?.toISOString() ?? null,
      failureCode: attempt.failureCode,
      createdAt: attempt.createdAt.toISOString(),
    };
  }

  private mapTransaction(transaction: {
    id: string;
    providerTransactionId: string;
    transactionType: PaymentTransactionType;
    amountVnd: bigint;
    status: PaymentTransactionStatus;
    occurredAt: Date;
  }) {
    return {
      id: transaction.id,
      providerTransactionId: transaction.providerTransactionId,
      transactionType: transaction.transactionType,
      amountVnd: Number(transaction.amountVnd),
      status: transaction.status,
      occurredAt: transaction.occurredAt.toISOString(),
    };
  }

  mapRefund(refund: {
    id: string;
    paymentId: string;
    refundReference: string;
    amountVnd: bigint;
    reason: string;
    status: PaymentRefundStatus;
    approvedByUserId: string | null;
    providerRefundReference: string | null;
    failureCode: string | null;
    executionCount: number;
    requestedAt: Date;
    completedAt: Date | null;
    allocations: { vendorOrderId: string; amountVnd: bigint }[];
  }) {
    return {
      id: refund.id,
      paymentId: refund.paymentId,
      refundReference: refund.refundReference,
      amountVnd: Number(refund.amountVnd),
      reason: refund.reason,
      status: refund.status,
      approvedByUserId: refund.approvedByUserId,
      providerRefundReference: refund.providerRefundReference,
      failureCode: refund.failureCode,
      executionCount: refund.executionCount,
      requestedAt: refund.requestedAt.toISOString(),
      completedAt: refund.completedAt?.toISOString() ?? null,
      allocations: refund.allocations.map((allocation) => ({
        vendorOrderId: allocation.vendorOrderId,
        amountVnd: Number(allocation.amountVnd),
      })),
    };
  }

  private mapAudit(event: {
    id: string;
    attemptId: string | null;
    refundId: string | null;
    actorType: string;
    actorUserId: string | null;
    action: string;
    previousStatus: string | null;
    nextStatus: string | null;
    requestId: string | null;
    occurredAt: Date;
    metadata: unknown;
  }) {
    return { ...event, occurredAt: event.occurredAt.toISOString() };
  }
}
