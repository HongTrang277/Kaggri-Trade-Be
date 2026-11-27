import { HttpStatus, Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { AppException } from '../../../common/errors/app.exception.js';
import { ErrorCode } from '../../../common/errors/error-code.js';
import { PrismaService } from '../../../database/prisma.service.js';
import {
  PaymentAttemptStatus,
  PaymentEventProcessingStatus,
  PaymentEventType,
  PaymentReconciliationReason,
  PaymentSummaryStatus,
  PaymentTransactionStatus,
  PaymentTransactionType,
  type ParentOrderStatus,
  type PaymentStatus,
} from '../../../generated/prisma/enums.js';
import type { PrismaTransactionClient } from '../../cart/contracts/checkout-quote.contract.js';
import { OrderPaymentLifecycleHooks, type OrderClosedEvent } from '../../orders/contracts/order-payment-lifecycle.js';
import { PaymentIntegrationContractService } from '../../orders/contracts/payment-integration.contract.js';
import { PAYMENT_PROVIDER, type PaymentProvider, type VerifiedPaymentResult } from '../providers/payment-provider.js';
import {
  PAYMENT_TRANSACTION_OPTIONS,
  PaymentAuditAction,
  recordPaymentAudit,
  type PaymentActor,
} from './payment-audit.js';

export type ProviderResultOutcome =
  | 'CAPTURED'
  | 'FAILED'
  | 'EXPIRED'
  | 'PENDING'
  | 'DUPLICATE'
  | 'IGNORED'
  | 'RECONCILIATION_REQUIRED';

export interface ProviderResultSummary {
  outcome: ProviderResultOutcome;
  paymentId: string;
  attemptId: string;
  attemptStatus: PaymentAttemptStatus;
  paymentStatus: PaymentSummaryStatus;
  requiresReconciliation: boolean;
  orderId: string;
  orderStatus: ParentOrderStatus;
  orderPaymentStatus: PaymentStatus;
}

const EVENT_TYPE_BY_OUTCOME = {
  SUCCESS: PaymentEventType.PAYMENT_SUCCESS,
  FAILURE: PaymentEventType.PAYMENT_FAILURE,
  PENDING: PaymentEventType.PAYMENT_PENDING,
  EXPIRED: PaymentEventType.PAYMENT_EXPIRED,
} as const;

type AttemptRow = { id: string; paymentId: string; status: PaymentAttemptStatus; amountVnd: bigint; providerReference: string };
type PaymentRow = { id: string; parentOrderId: string; amountVnd: bigint; status: PaymentSummaryStatus };

@Injectable()
export class PaymentProcessingService implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly orderContract: PaymentIntegrationContractService,
    private readonly lifecycleHooks: OrderPaymentLifecycleHooks,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
  ) {}

  onModuleInit(): void {
    this.lifecycleHooks.onOrderClosed((tx, event) => this.handleOrderClosed(tx, event));
  }

  /** Xác minh dữ liệu thô qua adapter rồi xử lý. Đây là lối vào duy nhất cho kết quả từ provider. */
  async processRawProviderResult(rawResult: unknown, actor: PaymentActor): Promise<ProviderResultSummary> {
    return this.processVerifiedResult(await this.provider.processPaymentResult(rawResult), actor);
  }

  /**
   * Xử lý một kết quả đã xác minh, toàn bộ trong một transaction dưới khóa ParentOrder: giao dịch, attempt,
   * payment, trạng thái đơn, phân bổ và audit cùng thành công hoặc cùng rollback.
   */
  async processVerifiedResult(result: VerifiedPaymentResult, actor: PaymentActor): Promise<ProviderResultSummary> {
    const located = await this.prisma.paymentAttempt.findUnique({
      where: { provider_providerReference: { provider: result.provider, providerReference: result.providerReference } },
      select: { id: true, payment: { select: { parentOrderId: true } } },
    });
    if (!located) {
      throw new AppException(
        ErrorCode.PAYMENT_ATTEMPT_NOT_FOUND,
        'Không tìm thấy lần thử thanh toán tương ứng với kết quả từ cổng',
        HttpStatus.NOT_FOUND,
      );
    }

    return this.prisma.$transaction(async (tx) => {
      await this.orderContract.lockOrder(tx, located.payment.parentOrderId);

      const seen = await tx.paymentEvent.findUnique({
        where: { provider_providerEventId: { provider: result.provider, providerEventId: result.providerEventId } },
        select: { id: true },
      });
      if (seen) return this.summarize(tx, located.id, 'DUPLICATE');

      const attempt = await tx.paymentAttempt.findUniqueOrThrow({ where: { id: located.id } });
      const payment = await tx.payment.findUniqueOrThrow({ where: { id: attempt.paymentId } });

      const { outcome, eventStatus } = await this.applyResult(tx, result, attempt, payment, actor);

      await tx.paymentEvent.create({
        data: {
          paymentId: payment.id,
          attemptId: attempt.id,
          provider: result.provider,
          providerEventId: result.providerEventId,
          eventType: EVENT_TYPE_BY_OUTCOME[result.outcome],
          processingStatus: eventStatus,
          occurredAt: result.occurredAt,
          processedAt: new Date(),
          // Chỉ giữ dữ liệu đã làm sạch, không lưu payload thô từ provider.
          sanitizedMetadata: {
            outcome: result.outcome,
            amountVnd: result.amountVnd,
            ...(result.failureCode ? { failureCode: result.failureCode } : {}),
          },
        },
      });

      return this.summarize(tx, attempt.id, outcome);
    }, PAYMENT_TRANSACTION_OPTIONS);
  }

  private async applyResult(
    tx: PrismaTransactionClient,
    result: VerifiedPaymentResult,
    attempt: AttemptRow,
    payment: PaymentRow,
    actor: PaymentActor,
  ): Promise<{ outcome: ProviderResultOutcome; eventStatus: PaymentEventProcessingStatus }> {
    switch (result.outcome) {
      case 'SUCCESS':
        return this.applySuccess(tx, result, attempt, payment, actor);
      case 'FAILURE':
        return this.closeAttempt(tx, result, attempt, payment, actor, PaymentAttemptStatus.FAILED);
      case 'EXPIRED':
        return this.closeAttempt(tx, result, attempt, payment, actor, PaymentAttemptStatus.EXPIRED);
      case 'PENDING':
        return { outcome: 'PENDING', eventStatus: PaymentEventProcessingStatus.PROCESSED };
    }
  }

  private async applySuccess(
    tx: PrismaTransactionClient,
    result: VerifiedPaymentResult,
    attempt: AttemptRow,
    payment: PaymentRow,
    actor: PaymentActor,
  ): Promise<{ outcome: ProviderResultOutcome; eventStatus: PaymentEventProcessingStatus }> {
    if (attempt.status === PaymentAttemptStatus.SUCCEEDED) {
      await recordPaymentAudit(tx, {
        paymentId: payment.id,
        attemptId: attempt.id,
        action: PaymentAuditAction.PAYMENT_EVENT_IGNORED,
        actor,
        metadata: { providerEventId: result.providerEventId, reason: 'ATTEMPT_ALREADY_SUCCEEDED' },
      });
      return { outcome: 'IGNORED', eventStatus: PaymentEventProcessingStatus.IGNORED };
    }

    const existingCapture = await tx.paymentTransaction.findFirst({
      where: {
        paymentId: payment.id,
        transactionType: PaymentTransactionType.PAYMENT_CAPTURE,
        status: PaymentTransactionStatus.SUCCEEDED,
      },
      select: { id: true },
    });
    if (existingCapture) {
      // Provider báo thu tiền lần hai: không ghi capture thứ hai nhưng không được bỏ qua thông tin này.
      return this.flagForReconciliation(tx, result, attempt, payment, actor, PaymentReconciliationReason.DUPLICATE_CAPTURE);
    }

    if (result.amountVnd !== Number(attempt.amountVnd)) {
      await tx.paymentAttempt.update({
        where: { id: attempt.id },
        data: { status: PaymentAttemptStatus.FAILED, completedAt: new Date(), failureCode: 'AMOUNT_MISMATCH' },
      });
      return this.flagForReconciliation(tx, result, attempt, payment, actor, PaymentReconciliationReason.AMOUNT_MISMATCH);
    }

    if (attempt.status === PaymentAttemptStatus.FAILED) {
      return this.flagForReconciliation(tx, result, attempt, payment, actor, PaymentReconciliationReason.SUCCESS_AFTER_FAILURE);
    }

    const parentOrder = await tx.parentOrder.findUnique({
      where: { id: payment.parentOrderId },
      select: { paymentMode: true },
    });
    const isCreditOrDeposit = Boolean(
      parentOrder?.paymentMode && parentOrder.paymentMode !== 'FULL_PAYMENT',
    );
    const vendorOrders = await tx.vendorOrder.findMany({
      where: { parentOrderId: payment.parentOrderId },
      select: {
        id: true,
        merchandiseSubtotalVnd: true,
        shippingFeeVnd: true,
        totalVnd: true,
        requiredUpfrontGoodsVnd: true,
        requiredUpfrontTotalVnd: true,
      },
    });
    const allocatedTotal = vendorOrders.reduce(
      (sum, vendorOrder) =>
        sum + (isCreditOrDeposit ? vendorOrder.requiredUpfrontTotalVnd : vendorOrder.totalVnd),
      0n,
    );
    if (allocatedTotal !== payment.amountVnd) {
      return this.recordUnfulfillableCapture(tx, result, attempt, payment, actor, PaymentReconciliationReason.ALLOCATION_MISMATCH);
    }

    const applied = await this.orderContract.applyPaymentSuccessInTransaction(
      tx,
      payment.parentOrderId,
      result.providerTransactionId,
      result.amountVnd,
    );
    if (applied.outcome !== 'APPLIED') {
      return this.recordUnfulfillableCapture(tx, result, attempt, payment, actor, PaymentReconciliationReason.LATE_SUCCESS_ORDER_NOT_PAYABLE);
    }

    await this.recordCapture(tx, result, attempt);
    await tx.payment.update({
      where: { id: payment.id },
      data: { status: PaymentSummaryStatus.PAID, successfulAttemptId: attempt.id, paidAt: result.occurredAt },
    });
    await tx.paymentAllocation.createMany({
      data: vendorOrders.map((vendorOrder) => ({
        paymentId: payment.id,
        vendorOrderId: vendorOrder.id,
        merchandiseAmountVnd: isCreditOrDeposit
          ? vendorOrder.requiredUpfrontGoodsVnd
          : vendorOrder.merchandiseSubtotalVnd,
        shippingAmountVnd: vendorOrder.shippingFeeVnd,
        totalAllocatedVnd: isCreditOrDeposit
          ? vendorOrder.requiredUpfrontTotalVnd
          : vendorOrder.totalVnd,
      })),
    });
    await this.lifecycleHooks.notifyOrderPaymentCaptured(tx, payment.id, result.occurredAt);
    await recordPaymentAudit(tx, {
      paymentId: payment.id,
      attemptId: attempt.id,
      action: PaymentAuditAction.PAYMENT_SUCCEEDED,
      actor,
      previousStatus: payment.status,
      nextStatus: PaymentSummaryStatus.PAID,
      metadata: { amountVnd: result.amountVnd, providerTransactionId: result.providerTransactionId, vendorOrders: vendorOrders.length },
    });
    return { outcome: 'CAPTURED', eventStatus: PaymentEventProcessingStatus.PROCESSED };
  }

  /** Tiền đã về nhưng đơn không còn hợp lệ: ghi nhận khoản thu, không hồi sinh đơn, tạo nghĩa vụ hoàn tiền. */
  private async recordUnfulfillableCapture(
    tx: PrismaTransactionClient,
    result: VerifiedPaymentResult,
    attempt: AttemptRow,
    payment: PaymentRow,
    actor: PaymentActor,
    reason: PaymentReconciliationReason,
  ): Promise<{ outcome: ProviderResultOutcome; eventStatus: PaymentEventProcessingStatus }> {
    await this.recordCapture(tx, result, attempt);
    await tx.payment.update({
      where: { id: payment.id },
      data: {
        status: PaymentSummaryStatus.REFUND_REQUIRED,
        successfulAttemptId: attempt.id,
        requiresReconciliation: true,
        reconciliationReason: reason,
      },
    });
    await this.orderContract.markRefundRequiredForUnfulfillablePayment(tx, payment.parentOrderId, result.providerTransactionId, reason);
    await recordPaymentAudit(tx, {
      paymentId: payment.id,
      attemptId: attempt.id,
      action: PaymentAuditAction.PAYMENT_REQUIRES_RECONCILIATION,
      actor,
      previousStatus: payment.status,
      nextStatus: PaymentSummaryStatus.REFUND_REQUIRED,
      metadata: { reason, amountVnd: result.amountVnd, providerTransactionId: result.providerTransactionId },
    });
    return { outcome: 'RECONCILIATION_REQUIRED', eventStatus: PaymentEventProcessingStatus.RECONCILIATION_REQUIRED };
  }

  private async recordCapture(tx: PrismaTransactionClient, result: VerifiedPaymentResult, attempt: AttemptRow): Promise<void> {
    await tx.paymentTransaction.create({
      data: {
        paymentId: attempt.paymentId,
        attemptId: attempt.id,
        provider: result.provider,
        providerTransactionId: result.providerTransactionId,
        transactionType: PaymentTransactionType.PAYMENT_CAPTURE,
        amountVnd: BigInt(result.amountVnd),
        status: PaymentTransactionStatus.SUCCEEDED,
        occurredAt: result.occurredAt,
      },
    });
    await tx.paymentAttempt.update({
      where: { id: attempt.id },
      data: { status: PaymentAttemptStatus.SUCCEEDED, completedAt: result.occurredAt, failureCode: null },
    });
    // Chỉ một khoản thu cho mỗi đơn: đóng các attempt còn mở khác.
    await tx.paymentAttempt.updateMany({
      where: { paymentId: attempt.paymentId, status: PaymentAttemptStatus.PENDING, id: { not: attempt.id } },
      data: { status: PaymentAttemptStatus.EXPIRED, completedAt: result.occurredAt },
    });
  }

  private async flagForReconciliation(
    tx: PrismaTransactionClient,
    result: VerifiedPaymentResult,
    attempt: AttemptRow,
    payment: PaymentRow,
    actor: PaymentActor,
    reason: PaymentReconciliationReason,
  ): Promise<{ outcome: ProviderResultOutcome; eventStatus: PaymentEventProcessingStatus }> {
    await tx.payment.update({
      where: { id: payment.id },
      data: { requiresReconciliation: true, reconciliationReason: reason },
    });
    await recordPaymentAudit(tx, {
      paymentId: payment.id,
      attemptId: attempt.id,
      action: PaymentAuditAction.PAYMENT_REQUIRES_RECONCILIATION,
      actor,
      metadata: { reason, reportedAmountVnd: result.amountVnd, providerTransactionId: result.providerTransactionId },
    });
    return { outcome: 'RECONCILIATION_REQUIRED', eventStatus: PaymentEventProcessingStatus.RECONCILIATION_REQUIRED };
  }

  /** Đóng một attempt thất bại/hết hạn. Không bao giờ tự hủy đơn và không hoàn tác giao dịch đã thành công. */
  private async closeAttempt(
    tx: PrismaTransactionClient,
    result: VerifiedPaymentResult,
    attempt: AttemptRow,
    payment: PaymentRow,
    actor: PaymentActor,
    nextStatus: 'FAILED' | 'EXPIRED',
  ): Promise<{ outcome: ProviderResultOutcome; eventStatus: PaymentEventProcessingStatus }> {
    if (attempt.status !== PaymentAttemptStatus.PENDING) {
      await recordPaymentAudit(tx, {
        paymentId: payment.id,
        attemptId: attempt.id,
        action: PaymentAuditAction.PAYMENT_EVENT_IGNORED,
        actor,
        metadata: { providerEventId: result.providerEventId, reason: `ATTEMPT_ALREADY_${attempt.status}`, reported: result.outcome },
      });
      return { outcome: 'IGNORED', eventStatus: PaymentEventProcessingStatus.IGNORED };
    }

    await tx.paymentAttempt.update({
      where: { id: attempt.id },
      data: {
        status: nextStatus,
        completedAt: result.occurredAt,
        failureCode: nextStatus === PaymentAttemptStatus.FAILED ? (result.failureCode ?? 'PROVIDER_DECLINED') : null,
      },
    });
    const backToUnpaid = payment.status === PaymentSummaryStatus.PENDING;
    if (backToUnpaid) {
      await tx.payment.update({ where: { id: payment.id }, data: { status: PaymentSummaryStatus.UNPAID } });
    }
    if (nextStatus === PaymentAttemptStatus.FAILED) {
      await this.orderContract.applyPaymentFailed(payment.parentOrderId, attempt.providerReference, result.failureCode, tx);
    }
    await recordPaymentAudit(tx, {
      paymentId: payment.id,
      attemptId: attempt.id,
      action: nextStatus === PaymentAttemptStatus.FAILED ? PaymentAuditAction.PAYMENT_FAILED : PaymentAuditAction.PAYMENT_EXPIRED,
      actor,
      previousStatus: payment.status,
      nextStatus: backToUnpaid ? PaymentSummaryStatus.UNPAID : payment.status,
      ...(result.failureCode ? { metadata: { failureCode: result.failureCode } } : {}),
    });
    return {
      outcome: nextStatus === PaymentAttemptStatus.FAILED ? 'FAILED' : 'EXPIRED',
      eventStatus: PaymentEventProcessingStatus.PROCESSED,
    };
  }

  /** Chạy trong transaction đóng đơn của Module 5. */
  private async handleOrderClosed(tx: PrismaTransactionClient, event: OrderClosedEvent): Promise<void> {
    const payment = await tx.payment.findUnique({ where: { parentOrderId: event.orderId } });
    if (!payment) return;

    await tx.paymentAttempt.updateMany({
      where: { paymentId: payment.id, status: PaymentAttemptStatus.PENDING },
      data: { status: PaymentAttemptStatus.EXPIRED, completedAt: new Date() },
    });

    const capture = await tx.paymentTransaction.findFirst({
      where: {
        paymentId: payment.id,
        transactionType: PaymentTransactionType.PAYMENT_CAPTURE,
        status: PaymentTransactionStatus.SUCCEEDED,
      },
      select: { id: true },
    });

    let nextStatus: PaymentSummaryStatus = payment.status;
    if (!capture) {
      nextStatus = PaymentSummaryStatus.CLOSED;
    } else if (payment.status === PaymentSummaryStatus.PAID || payment.status === PaymentSummaryStatus.PARTIALLY_REFUNDED) {
      nextStatus = PaymentSummaryStatus.REFUND_REQUIRED;
    }
    if (nextStatus !== payment.status) {
      await tx.payment.update({ where: { id: payment.id }, data: { status: nextStatus } });
    }

    await recordPaymentAudit(tx, {
      paymentId: payment.id,
      action: PaymentAuditAction.ORDER_CLOSED,
      actor: { type: event.actorType, userId: event.actorUserId },
      previousStatus: payment.status,
      nextStatus,
      metadata: { reason: event.reason },
    });
  }

  private async summarize(
    tx: PrismaTransactionClient,
    attemptId: string,
    outcome: ProviderResultOutcome,
  ): Promise<ProviderResultSummary> {
    const attempt = await tx.paymentAttempt.findUniqueOrThrow({
      where: { id: attemptId },
      select: {
        id: true,
        status: true,
        payment: {
          select: {
            id: true,
            status: true,
            requiresReconciliation: true,
            parentOrder: { select: { id: true, status: true, paymentStatus: true } },
          },
        },
      },
    });
    return {
      outcome,
      paymentId: attempt.payment.id,
      attemptId: attempt.id,
      attemptStatus: attempt.status,
      paymentStatus: attempt.payment.status,
      requiresReconciliation: attempt.payment.requiresReconciliation,
      orderId: attempt.payment.parentOrder.id,
      orderStatus: attempt.payment.parentOrder.status,
      orderPaymentStatus: attempt.payment.parentOrder.paymentStatus,
    };
  }
}
