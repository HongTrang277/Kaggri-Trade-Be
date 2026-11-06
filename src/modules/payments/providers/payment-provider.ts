import type { PaymentProviderCode } from '../../../generated/prisma/enums.js';

export const PAYMENT_PROVIDER = Symbol('PAYMENT_PROVIDER');

export type ProviderPaymentOutcome = 'SUCCESS' | 'FAILURE' | 'PENDING' | 'EXPIRED';

/** Kết quả đã được adapter xác minh. Chỉ dữ liệu ở dạng này mới được đưa vào xử lý nghiệp vụ. */
export interface VerifiedPaymentResult {
  provider: PaymentProviderCode;
  /** Dùng để chống xử lý trùng cùng một sự kiện từ provider. */
  providerEventId: string;
  providerReference: string;
  providerTransactionId: string;
  outcome: ProviderPaymentOutcome;
  amountVnd: number;
  occurredAt: Date;
  failureCode?: string;
}

export interface ProviderRefundResult {
  status: 'SUCCEEDED' | 'FAILED';
  providerRefundReference: string;
  occurredAt: Date;
  failureCode?: string;
}

export interface CreateProviderPaymentInput {
  attemptId: string;
  amountVnd: number;
  expiresAt: Date;
}

export interface ProviderRefundInput {
  refundId: string;
  executionNumber: number;
  amountVnd: number;
  captureTransactionId: string;
  /** Chỉ MockPaymentProvider dùng để kiểm thử nhánh lỗi; provider thật phải bỏ qua. */
  simulatedOutcome?: 'SUCCESS' | 'FAILURE';
}

/**
 * Ranh giới với cổng thanh toán. Khi gắn cổng thật: tách lời gọi mạng của createPayment/refundPayment
 * ra khỏi transaction giữ khóa đơn hàng và xác thực chữ ký trong processPaymentResult.
 */
export interface PaymentProvider {
  readonly code: PaymentProviderCode;
  createPayment(input: CreateProviderPaymentInput): Promise<{ providerReference: string }>;
  /** Xác minh dữ liệu thô từ provider; phải ném lỗi nếu không xác thực được. */
  processPaymentResult(rawResult: unknown): Promise<VerifiedPaymentResult>;
  refundPayment(input: ProviderRefundInput): Promise<ProviderRefundResult>;
}
