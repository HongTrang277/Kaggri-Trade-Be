import { Injectable, Logger, Optional } from '@nestjs/common';
import { PrismaService } from '../../../database/prisma.service.js';
import {
  CreditReservationStatus,
  OrderActorType,
  ParentOrderStatus,
  PaymentStatus,
  VendorOrderStatus,
} from '../../../generated/prisma/enums.js';
import { CreditReservationService } from '../../debt-core/credit-reservation.service.js';
import { OrderPaymentLifecycleHooks } from '../contracts/order-payment-lifecycle.js';
import { InventoryReservationService } from './inventory-reservation.service.js';
import { lockParentOrder } from './order-lock.js';
import { NotificationsService } from '../../notifications/notifications.service.js';

const TRANSACTION_OPTIONS = { maxWait: 10_000, timeout: 30_000 };

@Injectable()
export class OrderExpiryService {
  private readonly logger = new Logger(OrderExpiryService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly reservationService: InventoryReservationService,
    @Optional() private readonly notifications?: NotificationsService,
    @Optional() private readonly paymentHooks?: OrderPaymentLifecycleHooks,
    @Optional() private readonly creditReservation?: CreditReservationService,
  ) {}

  /**
   * Quét và xử lý các đơn hàng quá hạn thanh toán (mặc định 1 ngày).
   * Giải phóng toàn bộ kho đã giữ và chuyển trạng thái sang PAYMENT_EXPIRED.
   */
  async processExpiredPaymentOrders(): Promise<number> {
    const expiredOrders = await this.prisma.parentOrder.findMany({
      where: {
        status: { in: [ParentOrderStatus.PENDING_PAYMENT, ParentOrderStatus.READY_FOR_PAYMENT] },
        paymentExpiresAt: { lt: new Date() },
      },
      select: {
        id: true,
        orderNumber: true,
        buyerId: true,
      },
    });

    let count = 0;
    for (const order of expiredOrders) {
      try {
        if (await this.expirePaymentOrder(order.id)) count++;
      } catch (err: any) {
        this.logger.error(`Lỗi xử lý hết hạn thanh toán cho đơn ${order.orderNumber}: ${err.message}`);
      }
    }

    return count;
  }

  /** Hết hạn một đơn dưới khóa hàng; trả về false nếu đơn đã được thanh toán, hủy hoặc còn hạn. */
  private expirePaymentOrder(orderId: string): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      // Khóa hàng rồi mới đọc lại trạng thái để chỉ một trong hai bên thắng: thanh toán hoặc hết hạn.
      await lockParentOrder(tx, orderId);
      const locked = await tx.parentOrder.findUnique({
        where: { id: orderId },
        select: {
          status: true,
          paymentStatus: true,
          paymentExpiresAt: true,
          buyerId: true,
          orderNumber: true,
        },
      });

      const stillAwaitingPayment =
        locked?.status === ParentOrderStatus.PENDING_PAYMENT || locked?.status === ParentOrderStatus.READY_FOR_PAYMENT;
      if (
        !locked ||
        !stillAwaitingPayment ||
        locked.paymentStatus === PaymentStatus.SUCCEEDED ||
        (locked.paymentExpiresAt && locked.paymentExpiresAt >= new Date())
      ) {
        return false;
      }

      await tx.parentOrder.update({
        where: { id: orderId },
        data: {
          status: ParentOrderStatus.PAYMENT_EXPIRED,
          // Giữ nghĩa vụ hoàn tiền nếu tiền đã về trước khi đơn được quét hết hạn.
          paymentStatus:
            locked.paymentStatus === PaymentStatus.REFUND_REQUIRED ? PaymentStatus.REFUND_REQUIRED : PaymentStatus.EXPIRED,
        },
      });

      await tx.vendorOrder.updateMany({
        where: { parentOrderId: orderId },
        data: { status: VendorOrderStatus.CANCELLED },
      });

      await this.reservationService.releaseReservationsForOrder(tx, orderId);
      await this.creditReservation?.releaseReservationsForOrder(
        tx,
        orderId,
        CreditReservationStatus.EXPIRED,
      );

      await tx.orderStatusHistory.create({
        data: {
          parentOrderId: orderId,
          actorType: OrderActorType.SYSTEM,
          previousStatus: locked.status,
          newStatus: ParentOrderStatus.PAYMENT_EXPIRED,
          reason: 'Quá thời hạn thanh toán (1 ngày)',
        },
      });

      await this.notifications?.createIfMissing(tx, {
        userId: locked.buyerId,
        title: 'Đơn đặt trước đã hết hạn thanh toán',
        message: `Đơn hàng ${locked.orderNumber ?? orderId} đã bị hủy do quá thời hạn thanh toán.`,
        type: 'PREORDER_PAYMENT_EXPIRED',
        orderId,
        dedupeKey: `payment-expired:${orderId}`,
      });

      await this.paymentHooks?.notifyOrderClosed(tx, {
        orderId,
        reason: 'PAYMENT_EXPIRED',
        actorType: OrderActorType.SYSTEM,
        actorUserId: null,
      });
      return true;
    }, TRANSACTION_OPTIONS);
  }

  /**
   * Quét và xử lý các đơn hàng PREORDER quá thời hạn Vendor xác nhận nguồn cung (mặc định 2 ngày).
   */
  async processExpiredPreorders(): Promise<number> {
    const now = new Date();
    const expiredPreorders = await this.prisma.parentOrder.findMany({
      where: {
        status: ParentOrderStatus.AWAITING_VENDOR_CONFIRMATION,
        confirmationExpiresAt: { lt: now },
      },
      select: { id: true, orderNumber: true, buyerId: true },
    });

    let count = 0;
    for (const order of expiredPreorders) {
      try {
        await this.prisma.$transaction(async (tx) => {
          await lockParentOrder(tx, order.id);
          const locked = await tx.parentOrder.findUnique({
            where: { id: order.id },
            select: { status: true },
          });

          if (!locked || locked.status !== ParentOrderStatus.AWAITING_VENDOR_CONFIRMATION) {
            return;
          }

          await tx.parentOrder.update({
            where: { id: order.id },
            data: { status: ParentOrderStatus.CONFIRMATION_EXPIRED },
          });

          await tx.vendorOrder.updateMany({
            where: { parentOrderId: order.id },
            data: { status: VendorOrderStatus.CANCELLED },
          });

          await tx.orderStatusHistory.create({
            data: {
              parentOrderId: order.id,
              actorType: OrderActorType.SYSTEM,
              previousStatus: locked.status,
              newStatus: ParentOrderStatus.CONFIRMATION_EXPIRED,
              reason: 'Quá thời hạn 48 giờ Vendor không xác nhận nguồn cung',
            },
          });

          await this.notifications?.createIfMissing(tx, {
            userId: order.buyerId,
            title: 'Đơn đặt trước đã hết hạn xác nhận',
            message: `Đơn hàng ${order.orderNumber} đã bị hủy vì Vendor không xác nhận nguồn cung trong 48 giờ.`,
            type: 'PREORDER_CONFIRMATION_EXPIRED',
            orderId: order.id,
            dedupeKey: `confirmation-expired:${order.id}`,
          });
        });
        count++;
      } catch (err: any) {
        this.logger.error(`Lỗi xử lý hết hạn xác nhận cho đơn ${order.orderNumber}: ${err.message}`);
      }
    }
    return count;
  }

  async processPaymentWarnings(): Promise<number> {
    const now = Date.now();
    const orders = await this.prisma.parentOrder.findMany({
      where: {
        status: { in: [ParentOrderStatus.PENDING_PAYMENT, ParentOrderStatus.READY_FOR_PAYMENT] },
        paymentExpiresAt: { gt: new Date(now) },
      },
      select: { id: true, orderNumber: true, buyerId: true, paymentExpiresAt: true },
    });

    let count = 0;
    for (const order of orders) {
      if (!order.paymentExpiresAt) continue;
      const remainingHours = (order.paymentExpiresAt.getTime() - now) / 3_600_000;
      let warning: '4H' | '1H' | null = null;
      if (remainingHours <= 4 && remainingHours > 1) warning = '4H';
      else if (remainingHours <= 1) warning = '1H';
      if (!warning) continue;

      if (!this.notifications) continue;
      const created = await this.notifications.createIfMissing(this.prisma, {
        userId: order.buyerId,
        title: 'Đơn đặt trước sắp hết hạn thanh toán',
        message: `Đơn hàng ${order.orderNumber} còn khoảng ${warning === '4H' ? '4 giờ' : '1 giờ'} để thanh toán.`,
        type: `PREORDER_PAYMENT_WARNING_${warning}`,
        orderId: order.id,
        dedupeKey: `payment-warning-${warning}:${order.id}`,
      });
      if (created) count++;
    }
    return count;
  }

  async processConfirmationWarnings(): Promise<number> {
    const now = Date.now();
    const orders = await this.prisma.parentOrder.findMany({
      where: {
        status: ParentOrderStatus.AWAITING_VENDOR_CONFIRMATION,
        confirmationExpiresAt: { gt: new Date(now) },
      },
      select: { id: true, orderNumber: true, buyerId: true, confirmationExpiresAt: true },
    });

    let count = 0;
    for (const order of orders) {
      if (!order.confirmationExpiresAt) continue;
      const remainingHours =
        (order.confirmationExpiresAt.getTime() - now) / 3_600_000;
      if (remainingHours > 1) continue;

      if (!this.notifications) continue;
      const created = await this.notifications.createIfMissing(this.prisma, {
        userId: order.buyerId,
        title: 'Đơn đặt trước sắp hết hạn xác nhận',
        message: `Đơn hàng ${order.orderNumber} còn khoảng 1 giờ để các Nhà cung cấp xác nhận nguồn cung.`,
        type: 'PREORDER_CONFIRMATION_WARNING_1H',
        orderId: order.id,
        dedupeKey: `confirmation-warning-1h:${order.id}`,
      });
      if (created) count++;
    }
    return count;
  }
}
