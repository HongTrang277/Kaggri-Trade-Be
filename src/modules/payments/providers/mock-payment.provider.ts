import { Injectable } from '@nestjs/common';
import { PaymentProviderCode } from '../../../generated/prisma/enums.js';
import type {
  CreateProviderPaymentInput,
  PaymentProvider,
  ProviderPaymentOutcome,
  ProviderRefundInput,
  ProviderRefundResult,
  VerifiedPaymentResult,
} from './payment-provider.js';

export interface MockPaymentResultInput {
  providerReference: string;
  outcome: ProviderPaymentOutcome;
  amountVnd: number;
  /** Mặc định suy ra từ reference và kết quả, nên gửi lại cùng kết quả là một sự kiện trùng. */
  eventId?: string;
}

const OUTCOMES: readonly ProviderPaymentOutcome[] = ['SUCCESS', 'FAILURE', 'PENDING', 'EXPIRED'];

/**
 * Cổng thanh toán mô phỏng: không kết nối ngân hàng, không thu tiền thật và không có giao dịch
 * thành công nào nếu chưa có hành động mô phỏng được cấp quyền. Không lưu trạng thái trong bộ nhớ.
 */
@Injectable()
export class MockPaymentProvider implements PaymentProvider {
  readonly code = PaymentProviderCode.MOCK;

  createPayment(input: CreateProviderPaymentInput): Promise<{ providerReference: string }> {
    return Promise.resolve({ providerReference: `mock-pay-${input.attemptId}` });
  }

  processPaymentResult(rawResult: unknown): Promise<VerifiedPaymentResult> {
    const input = rawResult as Partial<MockPaymentResultInput> | null;
    if (
      !input?.providerReference?.startsWith('mock-pay-') ||
      !input.outcome ||
      !OUTCOMES.includes(input.outcome) ||
      !Number.isSafeInteger(input.amountVnd)
    ) {
      return Promise.reject(new Error('Invalid mock payment result'));
    }

    return Promise.resolve({
      provider: this.code,
      providerEventId: input.eventId ?? `mock-evt-${input.providerReference}-${input.outcome}`,
      providerReference: input.providerReference,
      providerTransactionId: `mock-txn-${input.providerReference}`,
      outcome: input.outcome,
      amountVnd: input.amountVnd!,
      occurredAt: new Date(),
      ...(input.outcome === 'FAILURE' ? { failureCode: 'MOCK_DECLINED' } : {}),
    });
  }

  refundPayment(input: ProviderRefundInput): Promise<ProviderRefundResult> {
    const providerRefundReference = `mock-rfd-${input.refundId}-${input.executionNumber}`;
    const occurredAt = new Date();
    return Promise.resolve(
      input.simulatedOutcome === 'FAILURE'
        ? { status: 'FAILED', providerRefundReference, occurredAt, failureCode: 'MOCK_REFUND_DECLINED' }
        : { status: 'SUCCEEDED', providerRefundReference, occurredAt },
    );
  }
}
