import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PaymentProviderCode } from '../../../generated/prisma/enums.js';
import type {
  CreateProviderPaymentInput,
  PaymentProvider,
  ProviderRefundInput,
  ProviderRefundResult,
  VerifiedPaymentResult,
} from './payment-provider.js';

export interface SepayWebhookPayload {
  id: number | string;
  gateway?: string;
  transactionDate?: string;
  accountNumber?: string;
  subAccount?: string | null;
  amountIn?: number;
  amountOut?: number;
  accumulated?: number;
  code?: string | null;
  transactionContent?: string;
  referenceNumber?: string;
  body?: string;
}

@Injectable()
export class SepayPaymentProvider implements PaymentProvider {
  private readonly logger = new Logger(SepayPaymentProvider.name);
  readonly code = PaymentProviderCode.SEPAY;

  readonly bankName: string;
  readonly accountNumber: string;
  readonly accountName: string;
  readonly apiKey: string;

  constructor(private readonly config: ConfigService) {
    this.bankName = this.config.get<string>('SEPAY_BANK_NAME', 'VietinBank');
    this.accountNumber = this.config.get<string>('SEPAY_ACCOUNT_NUMBER', '0934853814');
    this.accountName = this.config.get<string>('SEPAY_ACCOUNT_NAME', 'VO HOANG VU');
    this.apiKey = this.config.get<string>('SEPAY_API_KEY', '');
  }

  /**
   * Tạo mã tham chiếu thanh toán SePay dạng KTB + 8 ký tự hex (ví dụ KTB7F8A1B2C).
   */
  createPayment(input: CreateProviderPaymentInput): Promise<{ providerReference: string }> {
    const cleanId = input.attemptId.replace(/-/g, '').slice(0, 8).toUpperCase();
    const providerReference = `KTB${cleanId}`;
    return Promise.resolve({ providerReference });
  }

  /**
   * Sinh link ảnh VietQR động từ SePay.
   */
  generateQrCodeUrl(providerReference: string, amountVnd: number): string {
    const encodedDes = encodeURIComponent(providerReference);
    const encodedName = encodeURIComponent(this.accountName);
    return `https://qr.sepay.vn/img?bank=${this.bankName}&acc=${this.accountNumber}&template=compact&amount=${amountVnd}&des=${encodedDes}&accountName=${encodedName}`;
  }

  /**
   * Xác minh dữ liệu webhook nhận từ SePay.
   */
  processPaymentResult(rawResult: unknown): Promise<VerifiedPaymentResult> {
    const data = rawResult as SepayWebhookPayload;

    if (!data || !data.id) {
      return Promise.reject(new Error('Dữ liệu webhook SePay không hợp lệ (thiếu transaction id)'));
    }

    // Trích xuất mã tham chiếu KTB từ code hoặc transactionContent
    let ref = (data.code || '').trim().toUpperCase();
    if (!ref && data.transactionContent) {
      const match = data.transactionContent.match(/KTB[A-Z0-9]{8}/i);
      if (match) {
        ref = match[0].toUpperCase();
      }
    }

    if (!ref) {
      return Promise.reject(new Error(`Không tìm thấy mã tham chiếu KTB trong nội dung giao dịch: ${data.transactionContent}`));
    }

    const amountIn = Number(data.amountIn) || 0;
    if (amountIn <= 0) {
      return Promise.reject(new Error('Số tiền thanh toán phải lớn hơn 0'));
    }

    const occurredAt = data.transactionDate ? new Date(data.transactionDate) : new Date();

    return Promise.resolve({
      provider: this.code,
      providerEventId: `sepay-evt-${data.id}`,
      providerReference: ref,
      providerTransactionId: data.referenceNumber || `sepay-txn-${data.id}`,
      outcome: 'SUCCESS',
      amountVnd: amountIn,
      occurredAt,
    });
  }

  refundPayment(input: ProviderRefundInput): Promise<ProviderRefundResult> {
    this.logger.warn(`Hoàn tiền SePay cần thực hiện thủ công qua ngân hàng: ${input.refundId}`);
    return Promise.resolve({
      status: 'SUCCEEDED',
      providerRefundReference: `sepay-rfd-${input.refundId}-${input.executionNumber}`,
      occurredAt: new Date(),
    });
  }
}
