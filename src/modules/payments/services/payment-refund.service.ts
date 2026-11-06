import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { AppException } from '../../../common/errors/app.exception.js';
import { ErrorCode } from '../../../common/errors/error-code.js';
import { PrismaService } from '../../../database/prisma.service.js';
import {
  PaymentRefundStatus,
  PaymentSummaryStatus,
  PaymentTransactionStatus,
  PaymentTransactionType,
} from '../../../generated/prisma/enums.js';
import type { PrismaTransactionClient } from '../../cart/contracts/checkout-quote.contract.js';
import { PaymentIntegrationContractService } from '../../orders/contracts/payment-integration.contract.js';
import { PAYMENT_PROVIDER, type PaymentProvider } from '../providers/payment-provider.js';
import {
  PAYMENT_TRANSACTION_OPTIONS,
  PaymentAuditAction,
  recordPaymentAudit,
  type PaymentActor,
} from './payment-audit.js';

export interface VendorOrderRefundShare {
  vendorOrderId: string;
  amountVnd: number;
}

export interface CreateApprovedRefundInput {
  paymentId: string;
  /** Khóa chống trùng của lệnh hoàn tiền; gửi lại cùng khóa trả về đúng lệnh đã tạo. */
  refundReference: string;
  amountVnd: number;
  reason: string;
  approvedByUserId: string | null;
  actor: PaymentActor;
  /** Bắt buộc với hoàn một phần trên đơn nhiều Vendor, để Module 9 biết khoản giảm thuộc Vendor nào. */
  vendorOrderShares?: VendorOrderRefundShare[];
}

export interface ExecuteRefundOptions {
  simulatedOutcome?: 'SUCCESS' | 'FAILURE';
}

/**
 * Thực hiện hoàn tiền mô phỏng ở mức giao dịch. Module 5 quyết định nghĩa vụ hoàn tiền, Module 8 sẽ
 * phê duyệt khoản hoàn tranh chấp qua createApprovedRefund, Module 9 điều chỉnh công nợ từ các bản ghi này.
 */
@Injectable()
export class PaymentRefundService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly orderContract: PaymentIntegrationContractService,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
  ) {}

  async getRefund(refundId: string) {
    const refund = await this.prisma.paymentRefund.findUnique({
      where: { id: refundId },
      include: { allocations: true },
    });
    if (!refund) {
      throw new AppException(ErrorCode.REFUND_NOT_FOUND, 'Không tìm thấy lệnh hoàn tiền', HttpStatus.NOT_FOUND);
    }
    return refund;
  }

  createApprovedRefund(input: CreateApprovedRefundInput) {
    return this.prisma.$transaction(async (tx) => {
      await this.lockPaymentOrder(tx, input.paymentId);
      return this.createRefundLocked(tx, input);
    }, PAYMENT_TRANSACTION_OPTIONS);
  }

  /** Luồng Admin: lập lệnh hoàn toàn bộ phần còn lại của nghĩa vụ đã có. Số tiền do hệ thống tính. */
  async requestFullRefundForObligation(input: Omit<CreateApprovedRefundInput, 'amountVnd' | 'vendorOrderShares'>) {
    const refund = await this.prisma.$transaction(async (tx) => {
      await this.lockPaymentOrder(tx, input.paymentId);
      const existing = await tx.paymentRefund.findUnique({
        where: { refundReference: input.refundReference },
        include: { allocations: true },
      });
      if (existing) {
        this.assertSameInstruction(existing, input.paymentId);
        return existing;
      }

      const payment = await tx.payment.findUniqueOrThrow({ where: { id: input.paymentId } });
      if (payment.status !== PaymentSummaryStatus.REFUND_REQUIRED) {
        throw new AppException(
          ErrorCode.REFUND_NOT_ALLOWED,
          `Thanh toán đang ở trạng thái "${payment.status}", chưa có nghĩa vụ hoàn tiền`,
          HttpStatus.CONFLICT,
        );
      }
      const { remainingVnd } = await this.refundableAmounts(tx, input.paymentId);
      if (remainingVnd <= 0) {
        throw new AppException(ErrorCode.REFUND_NOT_ALLOWED, 'Toàn bộ khoản thu đã có lệnh hoàn tiền', HttpStatus.CONFLICT);
      }
      return this.createRefundLocked(tx, { ...input, amountVnd: remainingVnd });
    }, PAYMENT_TRANSACTION_OPTIONS);

    return this.executeRefund(refund.id, input.actor);
  }

  /** Thực hiện hoặc thử lại lệnh hoàn tiền. Lệnh đã thành công được trả về nguyên trạng, không hoàn lần hai. */
  async executeRefund(refundId: string, actor: PaymentActor, options: ExecuteRefundOptions = {}) {
    const located = await this.getRefund(refundId);
    return this.prisma.$transaction(async (tx) => {
      await this.lockPaymentOrder(tx, located.paymentId);
      const refund = await tx.paymentRefund.findUniqueOrThrow({ where: { id: refundId }, include: { allocations: true } });
      if (refund.status === PaymentRefundStatus.SUCCEEDED) return refund;

      const executionNumber = refund.executionCount + 1;
      const capture = await this.findCapture(tx, refund.paymentId);
      if (!capture) {
        throw new AppException(ErrorCode.REFUND_NOT_ALLOWED, 'Khoản thanh toán chưa được ghi nhận thành công', HttpStatus.CONFLICT);
      }
      const providerResult = await this.provider.refundPayment({
        refundId: refund.id,
        executionNumber,
        amountVnd: Number(refund.amountVnd),
        captureTransactionId: capture.providerTransactionId,
        ...(options.simulatedOutcome ? { simulatedOutcome: options.simulatedOutcome } : {}),
      });
      const succeeded = providerResult.status === 'SUCCEEDED';

      await tx.paymentTransaction.create({
        data: {
          paymentId: refund.paymentId,
          refundId: refund.id,
          provider: this.provider.code,
          providerTransactionId: providerResult.providerRefundReference,
          transactionType: PaymentTransactionType.PAYMENT_REFUND,
          amountVnd: refund.amountVnd,
          status: succeeded ? PaymentTransactionStatus.SUCCEEDED : PaymentTransactionStatus.FAILED,
          occurredAt: providerResult.occurredAt,
        },
      });

      const updated = await tx.paymentRefund.update({
        where: { id: refund.id },
        data: {
          status: succeeded ? PaymentRefundStatus.SUCCEEDED : PaymentRefundStatus.FAILED,
          providerRefundReference: providerResult.providerRefundReference,
          failureCode: succeeded ? null : (providerResult.failureCode ?? 'PROVIDER_DECLINED'),
          executionCount: executionNumber,
          completedAt: succeeded ? providerResult.occurredAt : null,
        },
        include: { allocations: true },
      });

      if (succeeded) await this.applyRefundToPayment(tx, updated.paymentId, updated.refundReference, updated.id, Number(updated.amountVnd), actor);
      else {
        await recordPaymentAudit(tx, {
          paymentId: refund.paymentId,
          refundId: refund.id,
          action: PaymentAuditAction.REFUND_FAILED,
          actor,
          metadata: { failureCode: updated.failureCode, executionNumber },
        });
      }
      return updated;
    }, PAYMENT_TRANSACTION_OPTIONS);
  }

  private async applyRefundToPayment(
    tx: PrismaTransactionClient,
    paymentId: string,
    refundReference: string,
    refundId: string,
    amountVnd: number,
    actor: PaymentActor,
  ): Promise<void> {
    const payment = await tx.payment.findUniqueOrThrow({ where: { id: paymentId } });
    const { capturedVnd, refundedVnd } = await this.refundableAmounts(tx, paymentId);
    const fullyRefunded = refundedVnd === capturedVnd;
    const nextStatus = fullyRefunded ? PaymentSummaryStatus.REFUNDED : PaymentSummaryStatus.PARTIALLY_REFUNDED;

    await tx.payment.update({
      where: { id: paymentId },
      data: {
        // Giữ nghĩa vụ hoàn tiền cho tới khi trả đủ; khoản đã trả đủ không còn gì phải đối soát.
        status: fullyRefunded || payment.status !== PaymentSummaryStatus.REFUND_REQUIRED ? nextStatus : payment.status,
        ...(fullyRefunded ? { requiresReconciliation: false } : {}),
      },
    });
    if (fullyRefunded) await this.orderContract.applyRefundCompleted(tx, payment.parentOrderId, refundReference);

    await recordPaymentAudit(tx, {
      paymentId,
      refundId,
      action: PaymentAuditAction.REFUND_SUCCEEDED,
      actor,
      previousStatus: payment.status,
      nextStatus: fullyRefunded || payment.status !== PaymentSummaryStatus.REFUND_REQUIRED ? nextStatus : payment.status,
      metadata: { amountVnd, refundedVnd, capturedVnd },
    });
  }

  private async createRefundLocked(tx: PrismaTransactionClient, input: CreateApprovedRefundInput) {
    const existing = await tx.paymentRefund.findUnique({
      where: { refundReference: input.refundReference },
      include: { allocations: true },
    });
    if (existing) {
      this.assertSameInstruction(existing, input.paymentId, input.amountVnd);
      return existing;
    }

    const capture = await this.findCapture(tx, input.paymentId);
    if (!capture) {
      throw new AppException(ErrorCode.REFUND_NOT_ALLOWED, 'Không thể hoàn tiền cho khoản chưa thanh toán thành công', HttpStatus.CONFLICT);
    }
    if (!Number.isSafeInteger(input.amountVnd) || input.amountVnd <= 0) {
      throw new AppException(ErrorCode.REFUND_NOT_ALLOWED, 'Số tiền hoàn phải là số nguyên VND lớn hơn 0', HttpStatus.BAD_REQUEST);
    }
    const { remainingVnd } = await this.refundableAmounts(tx, input.paymentId);
    if (input.amountVnd > remainingVnd) {
      throw new AppException(
        ErrorCode.REFUND_AMOUNT_EXCEEDED,
        `Số tiền hoàn (${input.amountVnd} VND) vượt quá số còn có thể hoàn (${remainingVnd} VND)`,
        HttpStatus.CONFLICT,
      );
    }

    const shares = await this.resolveVendorOrderShares(tx, input, remainingVnd);
    const refund = await tx.paymentRefund.create({
      data: {
        paymentId: input.paymentId,
        refundReference: input.refundReference,
        amountVnd: BigInt(input.amountVnd),
        reason: input.reason,
        status: PaymentRefundStatus.PENDING,
        approvedByUserId: input.approvedByUserId,
        allocations: {
          create: shares.map((share) => ({ vendorOrderId: share.vendorOrderId, amountVnd: BigInt(share.amountVnd) })),
        },
      },
      include: { allocations: true },
    });
    await recordPaymentAudit(tx, {
      paymentId: input.paymentId,
      refundId: refund.id,
      action: PaymentAuditAction.REFUND_REQUESTED,
      actor: input.actor,
      metadata: { amountVnd: input.amountVnd, reason: input.reason },
    });
    return refund;
  }

  private assertSameInstruction(existing: { paymentId: string; amountVnd: bigint }, paymentId: string, amountVnd?: number): void {
    if (existing.paymentId !== paymentId || (amountVnd !== undefined && Number(existing.amountVnd) !== amountVnd)) {
      throw new AppException(ErrorCode.IDEMPOTENCY_KEY_CONFLICT, 'Mã lệnh hoàn tiền đã được dùng cho một yêu cầu khác', HttpStatus.CONFLICT);
    }
  }

  /** Phân bổ khoản hoàn theo VendorOrder; khoản thu ngoài hạn không có phân bổ nên không có gì để điều chỉnh. */
  private async resolveVendorOrderShares(
    tx: PrismaTransactionClient,
    input: CreateApprovedRefundInput,
    remainingVnd: number,
  ): Promise<VendorOrderRefundShare[]> {
    const allocations = await tx.paymentAllocation.findMany({ where: { paymentId: input.paymentId } });
    if (allocations.length === 0) return [];

    const claimed = await tx.paymentRefundAllocation.groupBy({
      by: ['vendorOrderId'],
      where: { refund: { paymentId: input.paymentId } },
      _sum: { amountVnd: true },
    });
    const claimedOf = (vendorOrderId: string) =>
      Number(claimed.find((row) => row.vendorOrderId === vendorOrderId)?._sum.amountVnd ?? 0n);
    const refundableByVendorOrder = allocations.map((allocation) => ({
      vendorOrderId: allocation.vendorOrderId,
      amountVnd: Number(allocation.totalAllocatedVnd) - claimedOf(allocation.vendorOrderId),
    }));

    let shares = input.vendorOrderShares;
    if (!shares) {
      if (input.amountVnd === remainingVnd) shares = refundableByVendorOrder.filter((share) => share.amountVnd > 0);
      else if (allocations.length === 1) shares = [{ vendorOrderId: allocations[0]!.vendorOrderId, amountVnd: input.amountVnd }];
      else {
        throw new AppException(
          ErrorCode.REFUND_NOT_ALLOWED,
          'Hoàn một phần trên đơn nhiều nhà cung cấp phải chỉ rõ khoản hoàn của từng đơn con',
          HttpStatus.BAD_REQUEST,
        );
      }
    }

    const total = shares.reduce((sum, share) => sum + share.amountVnd, 0);
    if (total !== input.amountVnd) {
      throw new AppException(ErrorCode.REFUND_NOT_ALLOWED, 'Tổng phân bổ hoàn tiền phải bằng số tiền hoàn', HttpStatus.BAD_REQUEST);
    }
    for (const share of shares) {
      const limit = refundableByVendorOrder.find((row) => row.vendorOrderId === share.vendorOrderId);
      if (!limit || share.amountVnd <= 0 || share.amountVnd > limit.amountVnd) {
        throw new AppException(
          ErrorCode.REFUND_AMOUNT_EXCEEDED,
          'Khoản hoàn vượt quá số tiền đã phân bổ của đơn con hoặc đơn con không thuộc thanh toán này',
          HttpStatus.CONFLICT,
        );
      }
    }
    return shares;
  }

  private findCapture(tx: PrismaTransactionClient, paymentId: string) {
    return tx.paymentTransaction.findFirst({
      where: {
        paymentId,
        transactionType: PaymentTransactionType.PAYMENT_CAPTURE,
        status: PaymentTransactionStatus.SUCCEEDED,
      },
    });
  }

  /**
   * remainingVnd trừ cả lệnh đang chờ và lệnh thất bại có thể thử lại, nên tổng hoàn thành công
   * không thể vượt khoản đã thu kể cả khi các lệnh này được thực hiện sau đó.
   */
  private async refundableAmounts(tx: PrismaTransactionClient, paymentId: string) {
    const capture = await this.findCapture(tx, paymentId);
    const capturedVnd = Number(capture?.amountVnd ?? 0n);
    const refunds = await tx.paymentRefund.findMany({ where: { paymentId }, select: { amountVnd: true, status: true } });
    const claimedVnd = refunds.reduce((sum, refund) => sum + Number(refund.amountVnd), 0);
    const refundedVnd = refunds
      .filter((refund) => refund.status === PaymentRefundStatus.SUCCEEDED)
      .reduce((sum, refund) => sum + Number(refund.amountVnd), 0);
    return { capturedVnd, refundedVnd, remainingVnd: capturedVnd - claimedVnd };
  }

  private async lockPaymentOrder(tx: PrismaTransactionClient, paymentId: string): Promise<void> {
    const payment = await tx.payment.findUnique({ where: { id: paymentId }, select: { parentOrderId: true } });
    if (!payment) {
      throw new AppException(ErrorCode.PAYMENT_NOT_FOUND, 'Không tìm thấy thanh toán', HttpStatus.NOT_FOUND);
    }
    await this.orderContract.lockOrder(tx, payment.parentOrderId);
  }
}
