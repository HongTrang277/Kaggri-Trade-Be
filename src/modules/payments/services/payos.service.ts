import { HttpStatus, Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PayOS } from '@payos/node';
import { randomUUID } from 'node:crypto';
import { AppException } from '../../../common/errors/app.exception.js';
import { ErrorCode } from '../../../common/errors/error-code.js';
import { PrismaService } from '../../../database/prisma.service.js';
import {
  DebtPaymentMode,
  DebtPaymentStatus,
  ParentOrderStatus,
  PaymentAttemptStatus,
  PaymentProviderCode,
  PaymentSummaryStatus,
} from '../../../generated/prisma/enums.js';
import { OrderPaymentLifecycleHooks } from '../../orders/contracts/order-payment-lifecycle.js';
import { lockParentOrder } from '../../orders/services/order-lock.js';
import { OrdersService } from '../../orders/services/orders.service.js';
import { PaymentProcessingService } from './payment-processing.service.js';
import { SYSTEM_ACTOR } from './payment-audit.js';

export interface PayosCheckoutResult {
  orderId: string;
  orderCode: number;
  checkoutUrl: string;
  qrCode: string;
  accountNumber: string;
  accountName: string;
  amount: number;
  description: string;
}

@Injectable()
export class PayosService {
  private readonly logger = new Logger(PayosService.name);
  private payos: PayOS | null = null;
  private readonly activeLinks = new Map<string, { result: PayosCheckoutResult; expiresAt: Date }>();

  constructor(
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
    private readonly paymentProcessing: PaymentProcessingService,
    private readonly ordersService: OrdersService,
    @Optional() private readonly lifecycleHooks?: OrderPaymentLifecycleHooks,
  ) {
    const clientId = this.config.get<string>('PAYOS_CLIENT_ID')?.trim();
    const apiKey = this.config.get<string>('PAYOS_API_KEY')?.trim();
    const checksumKey = this.config.get<string>('PAYOS_CHECKSUM_KEY')?.trim();

    if (clientId && apiKey && checksumKey) {
      try {
        this.payos = new PayOS({ clientId, apiKey, checksumKey });
        this.logger.log('PayOS client initialized successfully.');
      } catch (err: any) {
        this.logger.error(`Failed to initialize PayOS client: ${err.message}`);
      }
    } else {
      this.logger.warn('PayOS credentials (PAYOS_CLIENT_ID, PAYOS_API_KEY, PAYOS_CHECKSUM_KEY) not fully configured.');
    }
  }

  isConfigured(): boolean {
    return this.payos !== null;
  }

  private callbackUrl(action: 'return' | 'cancel' | 'debt-return' | 'debt-cancel', params: Record<string, string>): string {
    const origin = this.config.getOrThrow<string>('API_PUBLIC_URL');
    const url = new URL(`/api/v1/payments/payos/${action}`, origin);
    url.search = new URLSearchParams(params).toString();
    return url.toString();
  }

  private buyerRedirect(page: 'orders' | 'debts', params: Record<string, string>): string {
    return `${this.config.get<string>('FRONTEND_URL') ?? ''}/buyer/${page}?${new URLSearchParams(params)}`;
  }

  /**
   * Tạo link thanh toán PayOS VietQR có khóa đơn (pessimistic lock) và idempotency
   */
  async createPaymentLink(orderId: string, buyerId: string, idempotencyKey?: string): Promise<PayosCheckoutResult> {
    if (!this.payos) {
      throw new AppException(
        ErrorCode.VALIDATION_ERROR,
        'Cổng thanh toán PayOS chưa được cấu hình Client ID, API Key hoặc Checksum Key.',
        HttpStatus.BAD_REQUEST,
      );
    }

    return await this.prisma.$transaction(
      async (tx) => {
        // 1. Tuần tự hóa: khóa đơn hàng bằng SELECT ... FOR UPDATE để triệt tiêu race condition
        await lockParentOrder(tx, orderId);

        const order = await tx.parentOrder.findUnique({
          where: { id: orderId },
          include: {
            vendorOrders: {
              include: {
                items: true,
              },
            },
          },
        });

        if (!order) {
          throw new AppException(ErrorCode.ORDER_NOT_FOUND, 'Không tìm thấy đơn hàng', HttpStatus.NOT_FOUND);
        }
        if (order.buyerId !== buyerId) {
          throw new AppException(ErrorCode.FORBIDDEN, 'Bạn không sở hữu đơn hàng này', HttpStatus.FORBIDDEN);
        }
        if (order.status !== ParentOrderStatus.PENDING_PAYMENT && order.status !== ParentOrderStatus.READY_FOR_PAYMENT) {
          throw new AppException(ErrorCode.VALIDATION_ERROR, 'Đơn hàng không ở trạng thái chờ thanh toán', HttpStatus.BAD_REQUEST);
        }

        const now = new Date();
        if (order.paymentExpiresAt && order.paymentExpiresAt < now) {
          throw new AppException(ErrorCode.PAYMENT_EXPIRED, 'Đơn hàng đã hết hạn thanh toán', HttpStatus.BAD_REQUEST);
        }

        const isCreditOrDeposit = Boolean(
          order.paymentMode && order.paymentMode !== DebtPaymentMode.FULL_PAYMENT,
        );
        const payNowVnd = isCreditOrDeposit ? order.requiredUpfrontTotalVnd : order.totalVnd;
        if (payNowVnd <= 0n) {
          throw new AppException(
            ErrorCode.PAYMENT_NOT_ALLOWED,
            'Đơn hàng không có khoản trả trước cần mở cổng thanh toán',
            HttpStatus.CONFLICT,
          );
        }

        // 2. Tìm hoặc tạo Payment cho đơn hàng trong transaction
        let payment = await tx.payment.findUnique({ where: { parentOrderId: order.id } });
        if (!payment) {
          payment = await tx.payment.create({
            data: {
              parentOrderId: order.id,
              buyerId: order.buyerId,
              amountVnd: payNowVnd,
              status: PaymentSummaryStatus.PENDING,
            },
          });
        }

        // 3. Idempotency: Kiểm tra nếu đã có PaymentAttempt PENDING còn hiệu lực
        const existingPending = await tx.paymentAttempt.findFirst({
          where: {
            paymentId: payment.id,
            status: PaymentAttemptStatus.PENDING,
          },
        });

        if (existingPending && existingPending.expiresAt > now) {
          const cached = this.activeLinks.get(order.id);
          if (cached && cached.expiresAt > now && cached.result.orderCode.toString() === existingPending.providerReference) {
            this.logger.log(`Idempotent replay: Reusing active PayOS payment link for order ${order.id}`);
            return cached.result;
          }
        }

        // Nếu có attempt PENDING trước đó (đã hết hạn hoặc cache miss cần làm mới), hết hạn attempt cũ trong transaction
        if (existingPending) {
          await tx.paymentAttempt.update({
            where: { id: existingPending.id },
            data: {
              status: PaymentAttemptStatus.EXPIRED,
              completedAt: now,
            },
          });

          // Hủy link cũ phía PayOS nếu có thể
          if (existingPending.provider === PaymentProviderCode.PAYOS) {
            const oldOrderCode = Number(existingPending.providerReference);
            if (oldOrderCode) {
              try {
                await this.payos!.paymentRequests.cancel(oldOrderCode, 'Tạo link thanh toán mới');
              } catch (err: any) {
                this.logger.warn(`Could not cancel previous PayOS link ${oldOrderCode}: ${err.message}`);
              }
            }
          }
        }

        // 4. Sinh orderCode duy nhất cho PayOS
        const orderCode = Number(`${Math.floor(Date.now() / 1000)}${Math.floor(100 + Math.random() * 900)}`);

        const items = order.vendorOrders.flatMap((vo) =>
          vo.items.map((i) => ({
            name: i.productNameSnapshot.slice(0, 40),
            quantity: Math.max(1, Math.round(Number(i.quantity))),
            price: Number(i.unitPriceVnd),
          })),
        );

        const amount = Number(payNowVnd);
        const cleanOrderNumber = order.orderNumber.replace(/[^a-zA-Z0-9]/g, '').slice(-10);
        const shortDesc = isCreditOrDeposit
          ? `Coc ${cleanOrderNumber}`.slice(0, 25)
          : `Don ${cleanOrderNumber}`.slice(0, 25);

        // Đường dẫn khi khách thanh toán xong hoặc bấm hủy trên PayOS
        const returnUrl = this.callbackUrl('return', { orderId: order.id, orderCode: String(orderCode) });
        const cancelUrl = this.callbackUrl('cancel', { orderId: order.id, orderCode: String(orderCode) });

        let paymentLinkRes: any;
        try {
          paymentLinkRes = await this.payos!.paymentRequests.create({
            orderCode,
            amount,
            description: shortDesc,
            items: isCreditOrDeposit
              ? [{ name: `Tra truoc ${cleanOrderNumber}`, quantity: 1, price: amount }]
              : items.length > 0
                ? items
                : [{ name: 'Nong san Kaggri', quantity: 1, price: amount }],
            returnUrl,
            cancelUrl,
          });
        } catch (err: any) {
          this.logger.error(`PayOS API error: ${err.message}`, err.stack);
          throw new AppException(
            ErrorCode.VALIDATION_ERROR,
            `Lỗi từ cổng PayOS: ${err.message || 'Không thể tạo liên kết thanh toán'}`,
            HttpStatus.BAD_GATEWAY,
          );
        }

        const attemptTtlMinutes = 15;
        const attemptDeadline = new Date(now.getTime() + attemptTtlMinutes * 60_000);
        const finalExpiresAt =
          order.paymentExpiresAt && order.paymentExpiresAt < attemptDeadline
            ? order.paymentExpiresAt
            : attemptDeadline;

        const resolvedKey = idempotencyKey?.trim() || `payos-${order.id}-${orderCode}`;

        // Tạo PaymentAttempt PENDING mới trong cùng một transaction
        await tx.paymentAttempt.create({
          data: {
            id: randomUUID(),
            paymentId: payment.id,
            provider: PaymentProviderCode.PAYOS,
            providerReference: orderCode.toString(),
            idempotencyKey: resolvedKey,
            status: PaymentAttemptStatus.PENDING,
            amountVnd: payNowVnd,
            expiresAt: finalExpiresAt,
          },
        });

        if (payment.status !== PaymentSummaryStatus.PENDING) {
          await tx.payment.update({
            where: { id: payment.id },
            data: { status: PaymentSummaryStatus.PENDING },
          });
        }

        const result: PayosCheckoutResult = {
          orderId: order.id,
          orderCode,
          checkoutUrl: paymentLinkRes.checkoutUrl,
          qrCode: paymentLinkRes.qrCode,
          accountNumber: paymentLinkRes.accountNumber,
          accountName: paymentLinkRes.accountName,
          amount,
          description: shortDesc,
        };

        // Lưu vào bộ nhớ cache để trả về nhanh khi nhận request trùng lặp (idempotency)
        this.activeLinks.set(order.id, { result, expiresAt: finalExpiresAt });

        return result;
      },
      { timeout: 15000 },
    );
  }

  /**
   * Xử lý khi trình duyệt người dùng được PayOS chuyển hướng quay về sau thanh toán
   */
  async handleReturn(orderId: string, orderCode: number) {
    if (!this.payos) {
      return { success: false, redirectUrl: this.buyerRedirect('orders', { payment: 'not_configured' }) };
    }

    try {
      const paymentInfo = await this.payos.paymentRequests.get(orderCode);
      this.logger.log(`PayOS Return status for orderCode ${orderCode}: ${paymentInfo.status}`);

      if (paymentInfo.status === 'PAID') {
        await this.paymentProcessing.processVerifiedResult(
          {
            provider: PaymentProviderCode.PAYOS,
            providerEventId: `payos-return-${orderCode}-${Date.now()}`,
            providerReference: orderCode.toString(),
            providerTransactionId: paymentInfo.transactions?.[0]?.reference || `payos-${orderCode}`,
            outcome: 'SUCCESS',
            amountVnd: paymentInfo.amount,
            occurredAt: new Date(),
          },
          SYSTEM_ACTOR,
        );

        return {
          success: true,
          redirectUrl: this.buyerRedirect('orders', { payment: 'success', orderId }),
        };
      } else {
        return {
          success: false,
          redirectUrl: this.buyerRedirect('orders', { payment: 'pending', orderId }),
        };
      }
    } catch (err: any) {
      this.logger.error(`Error verifying PayOS return: ${err.message}`);
      return {
        success: false,
        redirectUrl: this.buyerRedirect('orders', { payment: 'error', orderId }),
      };
    }
  }

  /**
   * Xử lý khi khách bấm nút "Hủy" trên giao diện thanh toán PayOS
   */
  async handleCancel(orderId: string, orderCode: number) {
    const pending = { success: false, redirectUrl: this.buyerRedirect('orders', { payment: 'pending', orderId }) };
    if (!this.payos || !Number.isSafeInteger(orderCode) || orderCode <= 0) return pending;

    try {
      const reference = String(orderCode);
      const attempt = await this.prisma.paymentAttempt.findFirst({
        where: {
          provider: PaymentProviderCode.PAYOS,
          providerReference: reference,
          status: PaymentAttemptStatus.PENDING,
          payment: { parentOrderId: orderId, status: PaymentSummaryStatus.PENDING, successfulAttemptId: null },
        },
        select: { id: true, amountVnd: true, payment: { select: { buyerId: true } } },
      });
      if (!attempt) return pending;

      const verified = await this.payos.paymentRequests.get(orderCode);
      if (verified.orderCode !== orderCode || verified.status !== 'CANCELLED' ||
        verified.amountPaid !== 0 || !Number.isSafeInteger(verified.amount) ||
        BigInt(verified.amount) !== attempt.amountVnd) {
        return pending;
      }

      // Recheck the payment attempt under the order lock before changing local state.
      await this.ordersService.cancelOrderByBuyer(attempt.payment.buyerId, orderId, {
        reason: 'Khách hủy thanh toán trên cổng PayOS',
      }, { attemptId: attempt.id, reference, amountVnd: attempt.amountVnd });
    } catch (error) {
      this.logger.warn(`PayOS cancellation could not be verified for order ${orderId}: ${error instanceof Error ? error.name : 'unknown'}`);
      return pending;
    }

    return {
      success: true,
      redirectUrl: this.buyerRedirect('orders', { cancelled: 'true', orderId }),
    };
  }

  /**
   * Xử lý webhook PayOS (nếu có cấu hình thêm webhook)
   */
  async handleWebhook(body: any) {
    if (!this.payos) return { success: false, message: 'PayOS not configured' };

    try {
      const data = await this.payos.webhooks.verify(body);
      if (!data) throw new Error('Chữ ký PayOS webhook không hợp lệ');

      if (data && body.code === '00') {
        const orderCodeStr = data.orderCode?.toString();
        const orderAttempt = orderCodeStr
          ? await this.prisma.paymentAttempt.findFirst({
              where: { provider: PaymentProviderCode.PAYOS, providerReference: orderCodeStr },
              select: { id: true },
            })
          : null;

        if (orderAttempt) {
          await this.paymentProcessing.processVerifiedResult(
            {
              provider: PaymentProviderCode.PAYOS,
              providerEventId: `payos-webhook-${data.orderCode}-${Date.now()}`,
              providerReference: orderCodeStr,
              providerTransactionId: data.reference || `payos-txn-${data.orderCode}`,
              outcome: 'SUCCESS',
              amountVnd: data.amount,
              occurredAt: new Date(data.transactionDateTime || Date.now()),
            },
            SYSTEM_ACTOR,
          );
        } else if (orderCodeStr) {
          const debtPayment = await this.prisma.debtPayment.findFirst({
            where: { provider: PaymentProviderCode.PAYOS, providerReference: orderCodeStr },
            select: { id: true },
          });
          if (debtPayment) {
            await this.lifecycleHooks?.notifyDebtPayosSettled({
              debtPaymentId: debtPayment.id,
              outcome: 'SUCCEEDED',
              providerReference: orderCodeStr,
              amountVnd: data.amount,
              reason: `PayOS webhook ${data.reference || orderCodeStr}`,
            });
          }
        }
      }

      return { success: true };
    } catch (err: any) {
      this.logger.error(`PayOS webhook error: ${err.message}`);
      return { success: false, message: err.message };
    }
  }

  /**
   * Tạo link thanh toán PayOS VietQR cho giao dịch thu nợ / trả phần còn lại khi nhận hàng (DebtPayment).
   */
  async createDebtPaymentLink(debtPaymentId: string, buyerId: string): Promise<PayosCheckoutResult> {
    const payos = this.payos;
    if (!payos) {
      throw new AppException(
        ErrorCode.PROVIDER_UNAVAILABLE,
        'Cổng thanh toán PayOS chưa được cấu hình',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }

    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT "id" FROM "debt_payments" WHERE "id" = ${debtPaymentId}::uuid FOR UPDATE`;
      const debtPayment = await tx.debtPayment.findUnique({
        where: { id: debtPaymentId },
      });
      if (!debtPayment) {
        throw new AppException(ErrorCode.PAYMENT_NOT_FOUND, 'Không tìm thấy giao dịch thu nợ', HttpStatus.NOT_FOUND);
      }
      if (debtPayment.buyerId !== buyerId) {
        throw new AppException(ErrorCode.FORBIDDEN, 'Bạn không sở hữu giao dịch thu nợ này', HttpStatus.FORBIDDEN);
      }
      if (debtPayment.provider !== PaymentProviderCode.PAYOS ||
        debtPayment.status !== DebtPaymentStatus.PENDING ||
        (debtPayment.expiresAt && debtPayment.expiresAt <= new Date())) {
        throw new AppException(
          ErrorCode.INVALID_PAYMENT_TRANSITION,
          `Giao dịch thu nợ đang ở trạng thái ${debtPayment.status}`,
          HttpStatus.CONFLICT,
        );
      }

      const cached = this.activeLinks.get(`debt:${debtPaymentId}`);
      if (cached && cached.expiresAt > new Date()) {
        return cached.result;
      }

      const amount = Number(debtPayment.amountVnd);
      const shortDesc = `No ${debtPaymentId.replace(/-/g, '').slice(0, 14)}`.slice(0, 25);
      const existingCode = Number(debtPayment.providerReference);
      if (Number.isSafeInteger(existingCode) && existingCode > 0 && debtPayment.checkoutUrl) {
        return {
          orderId: debtPaymentId, orderCode: existingCode, checkoutUrl: debtPayment.checkoutUrl,
          qrCode: '', accountNumber: '', accountName: '', amount, description: shortDesc,
        };
      }
      // PayOS rejects duplicate order codes, including a retry after an ambiguous response.
      const orderCode = 2 ** 48 + Number.parseInt(debtPaymentId.replace(/-/g, '').slice(0, 12), 16);
      const returnUrl = this.callbackUrl('debt-return', { debtPaymentId, orderCode: String(orderCode) });
      const cancelUrl = this.callbackUrl('debt-cancel', { debtPaymentId, orderCode: String(orderCode) });

      let paymentLinkRes: any;
      try {
        paymentLinkRes = await payos.paymentRequests.create({
          orderCode,
          amount,
          description: shortDesc,
          items: [{ name: 'Thanh toan cong no Kaggri', quantity: 1, price: amount }],
          returnUrl,
          cancelUrl,
          ...(debtPayment.expiresAt ? { expiredAt: Math.floor(debtPayment.expiresAt.getTime() / 1000) } : {}),
        });
      } catch (err: any) {
        throw new AppException(
          ErrorCode.PROVIDER_UNAVAILABLE,
          `Lỗi từ cổng PayOS: ${err.message || 'Không thể tạo liên kết thanh toán'}`,
          HttpStatus.SERVICE_UNAVAILABLE,
        );
      }

      await tx.debtPayment.update({
        where: { id: debtPaymentId },
        data: {
          provider: PaymentProviderCode.PAYOS,
          providerReference: orderCode.toString(),
          checkoutUrl: paymentLinkRes.checkoutUrl,
        },
      });

      const result: PayosCheckoutResult = {
        orderId: debtPaymentId,
        orderCode,
        checkoutUrl: paymentLinkRes.checkoutUrl,
        qrCode: paymentLinkRes.qrCode,
        accountNumber: paymentLinkRes.accountNumber,
        accountName: paymentLinkRes.accountName,
        amount,
        description: shortDesc,
      };
      return result;
    }, { timeout: 15_000 });
  }

  async reconcileDebtPayment(debtPaymentId: string, reference: string | null): Promise<boolean> {
    if (!this.payos || !this.lifecycleHooks || !reference || !/^\d+$/.test(reference)) return false;
    const orderCode = Number(reference);
    try {
      const payment = await this.payos.paymentRequests.get(orderCode);
      const paid = payment.status === 'PAID' && payment.amountPaid === payment.amount;
      const failed = ['CANCELLED', 'EXPIRED', 'FAILED'].includes(payment.status) && payment.amountPaid === 0;
      if (!paid && !failed) return false;
      await this.lifecycleHooks.notifyDebtPayosSettled({
        debtPaymentId,
        outcome: paid ? 'SUCCEEDED' : 'FAILED',
        providerReference: reference,
        amountVnd: payment.amount,
        reason: `PayOS ${payment.status}`,
      });
      return true;
    } catch {
      this.logger.warn(`PayOS debt payment status could not be verified for ${debtPaymentId}`);
      return false;
    }
  }

  async handleDebtReturn(debtPaymentId: string, orderCode: number) {
    if (!this.payos) {
      return { success: false, redirectUrl: this.buyerRedirect('debts', { payment: 'not_configured' }) };
    }
    try {
      const paymentInfo = await this.payos.paymentRequests.get(orderCode);
      if (paymentInfo.status === 'PAID' && paymentInfo.amountPaid === paymentInfo.amount && this.lifecycleHooks) {
        await this.lifecycleHooks.notifyDebtPayosSettled({
          debtPaymentId,
          outcome: 'SUCCEEDED',
          providerReference: orderCode.toString(),
          amountVnd: paymentInfo.amountPaid,
          reason: `PayOS return verified (${paymentInfo.transactions?.[0]?.reference || orderCode})`,
        });
        return {
          success: true,
          redirectUrl: this.buyerRedirect('debts', { payment: 'success', debtPaymentId }),
        };
      }
      return {
        success: false,
        redirectUrl: this.buyerRedirect('debts', { payment: 'pending', debtPaymentId }),
      };
    } catch (err: any) {
      this.logger.error(`Error verifying PayOS debt return: ${err.message}`);
      return {
        success: false,
        redirectUrl: this.buyerRedirect('debts', { payment: 'error', debtPaymentId }),
      };
    }
  }

  async handleDebtCancel(debtPaymentId: string, orderCode: number) {
    const pending = {
      success: false,
      redirectUrl: this.buyerRedirect('debts', { payment: 'pending', debtPaymentId }),
    };
    try {
      if (!this.payos || !this.lifecycleHooks) return pending;
      const paymentInfo = await this.payos.paymentRequests.get(orderCode);
      if (!['CANCELLED', 'EXPIRED', 'FAILED'].includes(paymentInfo.status) || paymentInfo.amountPaid !== 0) {
        return pending;
      }
      await this.lifecycleHooks.notifyDebtPayosSettled({
        debtPaymentId,
        outcome: 'FAILED',
        providerReference: orderCode.toString(),
        amountVnd: paymentInfo.amount,
        reason: 'Người mua hủy thanh toán trên cổng PayOS',
      });
    } catch (err: any) {
      this.logger.error(`Error handling PayOS debt cancel: ${err.message}`);
      return pending;
    }
    return {
      success: true,
      redirectUrl: this.buyerRedirect('debts', { cancelled: 'true', debtPaymentId }),
    };
  }
}
