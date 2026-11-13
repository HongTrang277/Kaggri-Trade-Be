import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PayOS } from '@payos/node';
import { AppException } from '../../../common/errors/app.exception.js';
import { ErrorCode } from '../../../common/errors/error-code.js';
import { PrismaService } from '../../../database/prisma.service.js';
import {
  ParentOrderStatus,
  PaymentAttemptStatus,
  PaymentProviderCode,
  PaymentSummaryStatus,
} from '../../../generated/prisma/enums.js';
import { OrdersService } from '../../orders/services/orders.service.js';
import { PaymentProcessingService } from './payment-processing.service.js';
import { SYSTEM_ACTOR } from './payment-audit.js';

@Injectable()
export class PayosService {
  private readonly logger = new Logger(PayosService.name);
  private payos: PayOS | null = null;

  constructor(
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
    private readonly paymentProcessing: PaymentProcessingService,
    private readonly ordersService: OrdersService,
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

  /**
   * Tạo link thanh toán PayOS VietQR
   */
  async createPaymentLink(orderId: string, buyerId: string) {
    if (!this.payos) {
      throw new AppException(
        ErrorCode.VALIDATION_ERROR,
        'Cổng thanh toán PayOS chưa được cấu hình Client ID, API Key hoặc Checksum Key.',
        HttpStatus.BAD_REQUEST,
      );
    }

    const order = await this.prisma.parentOrder.findUnique({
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

    // Sinh số orderCode nguyên dương duy nhất (tối đa 9007199254740991 theo chuẩn PayOS)
    // Dùng timestamp (giây) + 3 số ngẫu nhiên để luôn tạo ra số duy nhất 13 chữ số
    const orderCode = Number(`${Math.floor(Date.now() / 1000)}${Math.floor(100 + Math.random() * 900)}`);

    const items = order.vendorOrders.flatMap(vo =>
      vo.items.map(i => ({
        name: i.productNameSnapshot.slice(0, 40),
        quantity: Math.max(1, Math.round(Number(i.quantity))),
        price: Number(i.unitPriceVnd),
      })),
    );

    const amount = Number(order.totalVnd);
    const cleanOrderNumber = order.orderNumber.replace(/[^a-zA-Z0-9]/g, '').slice(-10);
    const shortDesc = `Don ${cleanOrderNumber}`.slice(0, 25);

    // Đường dẫn khi khách thanh toán xong hoặc bấm hủy trên PayOS
    const returnUrl = `http://localhost:3000/api/v1/payments/payos/return?orderId=${order.id}&orderCode=${orderCode}`;
    const cancelUrl = `http://localhost:3000/api/v1/payments/payos/cancel?orderId=${order.id}&orderCode=${orderCode}`;

    let paymentLinkRes: any;
    try {
      paymentLinkRes = await this.payos.paymentRequests.create({
        orderCode,
        amount,
        description: shortDesc,
        items: items.length > 0 ? items : [{ name: 'Nong san Kaggri', quantity: 1, price: amount }],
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

    // Lưu PaymentAttempt để tra cứu khi Return hoặc Webhook
    let payment = await this.prisma.payment.findUnique({ where: { parentOrderId: order.id } });
    if (!payment) {
      payment = await this.prisma.payment.create({
        data: {
          parentOrderId: order.id,
          buyerId: order.buyerId,
          amountVnd: order.totalVnd,
          status: PaymentSummaryStatus.PENDING,
        },
      });
    }

    // Đánh dấu tất cả các PaymentAttempt đang PENDING trước đó thành EXPIRED để tránh vi phạm unique constraint `payment_attempts_one_pending_per_payment`
    await this.prisma.paymentAttempt.updateMany({
      where: {
        paymentId: payment.id,
        status: PaymentAttemptStatus.PENDING,
      },
      data: {
        status: PaymentAttemptStatus.EXPIRED,
      },
    });

    await this.prisma.paymentAttempt.create({
      data: {
        id: crypto.randomUUID(),
        paymentId: payment.id,
        provider: PaymentProviderCode.PAYOS,
        providerReference: orderCode.toString(),
        idempotencyKey: `payos-${orderCode}`,
        status: PaymentAttemptStatus.PENDING,
        amountVnd: order.totalVnd,
        expiresAt: new Date(Date.now() + 15 * 60_000),
      },
    });

    return {
      orderId: order.id,
      orderCode,
      checkoutUrl: paymentLinkRes.checkoutUrl,
      qrCode: paymentLinkRes.qrCode,
      accountNumber: paymentLinkRes.accountNumber,
      accountName: paymentLinkRes.accountName,
      amount,
      description: shortDesc,
    };
  }

  /**
   * Xử lý khi trình duyệt người dùng được PayOS chuyển hướng quay về sau thanh toán
   */
  async handleReturn(orderId: string, orderCode: number) {
    if (!this.payos) {
      return { success: false, redirectUrl: `http://localhost:4200/buyer/orders?payment=not_configured` };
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
          redirectUrl: `http://localhost:4200/buyer/orders?payment=success&orderId=${orderId}`,
        };
      } else {
        return {
          success: false,
          redirectUrl: `http://localhost:4200/buyer/orders?payment=pending&orderId=${orderId}`,
        };
      }
    } catch (err: any) {
      this.logger.error(`Error verifying PayOS return: ${err.message}`);
      return {
        success: false,
        redirectUrl: `http://localhost:4200/buyer/orders?payment=error&orderId=${orderId}`,
      };
    }
  }

  /**
   * Xử lý khi khách bấm nút "Hủy" trên giao diện thanh toán PayOS
   */
  async handleCancel(orderId: string, orderCode: number) {
    this.logger.log(`PayOS Cancel callback received for orderId: ${orderId}, orderCode: ${orderCode}`);

    try {
      const order = await this.prisma.parentOrder.findUnique({
        where: { id: orderId },
        select: { id: true, buyerId: true, status: true, paymentStatus: true },
      });

      if (order && order.status !== ParentOrderStatus.CANCELLED) {
        const cancellableStatuses: ParentOrderStatus[] = [
          ParentOrderStatus.PENDING_PAYMENT,
          ParentOrderStatus.AWAITING_VENDOR_CONFIRMATION,
          ParentOrderStatus.READY_FOR_PAYMENT,
        ];

        if (cancellableStatuses.includes(order.status)) {
          await this.ordersService.cancelOrderByBuyer(order.buyerId, orderId, {
            reason: 'Khách hủy thanh toán trên cổng PayOS',
          });
          this.logger.log(`Order ${orderId} cancelled successfully via PayOS cancel.`);
        }
      }

      await this.prisma.paymentAttempt.updateMany({
        where: {
          providerReference: orderCode.toString(),
          status: PaymentAttemptStatus.PENDING,
        },
        data: {
          status: PaymentAttemptStatus.EXPIRED,
        },
      });
    } catch (err: any) {
      this.logger.error(`Error handling PayOS cancel for order ${orderId}: ${err.message}`, err.stack);
    }

    return {
      success: true,
      redirectUrl: `http://localhost:4200/buyer/orders?cancelled=true&orderId=${orderId}`,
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
      }

      return { success: true };
    } catch (err: any) {
      this.logger.error(`PayOS webhook error: ${err.message}`);
      return { success: false, message: err.message };
    }
  }
}
