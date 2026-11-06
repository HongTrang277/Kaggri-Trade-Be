import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AppException } from '../../../common/errors/app.exception.js';
import { ErrorCode } from '../../../common/errors/error-code.js';
import { PrismaService } from '../../../database/prisma.service.js';
import { ParentOrderStatus, PaymentAttemptStatus, UserRole } from '../../../generated/prisma/enums.js';
import { OrderExpiryService } from '../../orders/services/order-expiry.service.js';
import type { AuthenticatedUser } from '../../auth/auth.types.js';
import { isMockPaymentEnabled } from '../mock-payment.config.js';
import type { MockPaymentResultInput } from '../providers/mock-payment.provider.js';
import type { ProviderPaymentOutcome } from '../providers/payment-provider.js';
import type { PaymentActor } from './payment-audit.js';
import { PaymentProcessingService } from './payment-processing.service.js';
import { PaymentRefundService } from './payment-refund.service.js';

/** Hành động mô phỏng chỉ dành cho development/test. Không nhận số tiền hay mã giao dịch từ người gọi. */
@Injectable()
export class MockPaymentSimulatorService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly processing: PaymentProcessingService,
    private readonly refunds: PaymentRefundService,
    private readonly orderExpiry: OrderExpiryService,
    private readonly config: ConfigService,
  ) {}

  async resolveAttempt(attemptId: string, result: ProviderPaymentOutcome, user: AuthenticatedUser, actor: PaymentActor) {
    this.assertEnabled();
    const attempt = await this.prisma.paymentAttempt.findUnique({
      where: { id: attemptId },
      include: { payment: { select: { buyerId: true } } },
    });
    if (!attempt) {
      throw new AppException(ErrorCode.PAYMENT_ATTEMPT_NOT_FOUND, 'Không tìm thấy lần thử thanh toán', HttpStatus.NOT_FOUND);
    }
    this.assertCanActOn(attempt.payment.buyerId, user);

    if (attempt.status === PaymentAttemptStatus.FAILED && result === 'SUCCESS') {
      throw new AppException(
        ErrorCode.INVALID_PAYMENT_TRANSITION,
        'Lần thử đã thất bại không thể chuyển thành công; hãy tạo lần thử mới',
        HttpStatus.CONFLICT,
      );
    }

    const raw: MockPaymentResultInput = {
      providerReference: attempt.providerReference,
      outcome: result,
      amountVnd: Number(attempt.amountVnd),
    };
    return this.processing.processRawProviderResult(raw, actor);
  }

  /** Đưa đơn về quá hạn rồi để chính Module 5 xử lý hết hạn và giải phóng tồn kho, thay vì chờ 15 phút. */
  async expireOrderNow(orderId: string, user: AuthenticatedUser) {
    this.assertEnabled();
    const order = await this.prisma.parentOrder.findUnique({ where: { id: orderId }, select: { buyerId: true } });
    if (!order) throw new AppException(ErrorCode.ORDER_NOT_FOUND, 'Không tìm thấy đơn hàng', HttpStatus.NOT_FOUND);
    this.assertCanActOn(order.buyerId, user);

    await this.prisma.parentOrder.updateMany({
      where: { id: orderId, status: { in: [ParentOrderStatus.PENDING_PAYMENT, ParentOrderStatus.READY_FOR_PAYMENT] } },
      data: { paymentExpiresAt: new Date(Date.now() - 1000) },
    });
    await this.orderExpiry.processExpiredPaymentOrders();
    return this.prisma.parentOrder.findUniqueOrThrow({
      where: { id: orderId },
      select: { id: true, status: true, paymentStatus: true, paymentExpiresAt: true },
    });
  }

  executeRefund(refundId: string, result: 'SUCCESS' | 'FAILURE', actor: PaymentActor) {
    this.assertEnabled();
    return this.refunds.executeRefund(refundId, actor, { simulatedOutcome: result });
  }

  private assertCanActOn(buyerId: string, user: AuthenticatedUser): void {
    if (user.role !== UserRole.ADMIN && user.id !== buyerId) {
      throw new AppException(ErrorCode.FORBIDDEN, 'Bạn không có quyền mô phỏng giao dịch của đơn hàng này', HttpStatus.FORBIDDEN);
    }
  }

  /** Lớp bảo vệ thứ hai ngoài việc không đăng ký route: kiểm tra lại ở mỗi yêu cầu. */
  private assertEnabled(): void {
    const enabled = isMockPaymentEnabled({
      ENABLE_MOCK_PAYMENT_ENDPOINTS: this.config.get<string>('ENABLE_MOCK_PAYMENT_ENDPOINTS'),
      PAYMENT_PROVIDER: this.config.get<string>('PAYMENT_PROVIDER'),
      NODE_ENV: this.config.get<string>('NODE_ENV'),
      DATABASE_URL: this.config.get<string>('DATABASE_URL'),
    });
    if (!enabled) {
      throw new AppException(ErrorCode.MOCK_PAYMENT_DISABLED, 'Tính năng mô phỏng thanh toán không khả dụng', HttpStatus.NOT_FOUND);
    }
  }
}
