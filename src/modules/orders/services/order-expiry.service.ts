import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../../database/prisma.service.js';
import { OrderActorType, ParentOrderStatus, PaymentStatus, VendorOrderStatus } from '../../../generated/prisma/enums.js';
import { InventoryReservationService } from './inventory-reservation.service.js';

@Injectable()
export class OrderExpiryService {
  private readonly logger = new Logger(OrderExpiryService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly reservationService: InventoryReservationService,
  ) {}

  /**
   * Quét và xử lý các đơn hàng quá hạn thanh toán (mặc định 15 phút).
   * Giải phóng toàn bộ kho đã giữ và chuyển trạng thái sang PAYMENT_EXPIRED.
   */
  async processExpiredPaymentOrders(): Promise<number> {
    const now = new Date();
    const expiredOrders = await this.prisma.parentOrder.findMany({
      where: {
        status: { in: [ParentOrderStatus.PENDING_PAYMENT, ParentOrderStatus.READY_FOR_PAYMENT] },
        paymentExpiresAt: { lt: now },
      },
      select: { id: true, orderNumber: true },
    });

    let count = 0;
    for (const order of expiredOrders) {
      try {
        await this.prisma.$transaction(async (tx) => {
          // Khóa kiểm tra lại trạng thái để tránh race condition với thanh toán thành công
          const locked = await tx.parentOrder.findUnique({
            where: { id: order.id },
            select: { status: true, paymentStatus: true },
          });

          if (
            !locked ||
            locked.paymentStatus === PaymentStatus.SUCCEEDED ||
            locked.status === ParentOrderStatus.PAID
          ) {
            return; // Thanh toán đã thành công, không xử lý hết hạn
          }

          await tx.parentOrder.update({
            where: { id: order.id },
            data: {
              status: ParentOrderStatus.PAYMENT_EXPIRED,
              paymentStatus: PaymentStatus.EXPIRED,
            },
          });

          await tx.vendorOrder.updateMany({
            where: { parentOrderId: order.id },
            data: { status: VendorOrderStatus.CANCELLED },
          });

          await this.reservationService.releaseReservationsForOrder(tx, order.id);

          await tx.orderStatusHistory.create({
            data: {
              parentOrderId: order.id,
              actorType: OrderActorType.SYSTEM,
              previousStatus: locked.status,
              newStatus: ParentOrderStatus.PAYMENT_EXPIRED,
              reason: 'Quá thời hạn thanh toán (15 phút)',
            },
          });
        });
        count++;
      } catch (err: any) {
        this.logger.error(`Lỗi xử lý hết hạn thanh toán cho đơn ${order.orderNumber}: ${err.message}`);
      }
    }

    return count;
  }

  /**
   * Quét và xử lý các đơn hàng PREORDER quá thời hạn Vendor xác nhận nguồn cung (mặc định 24 giờ).
   */
  async processExpiredPreorders(): Promise<number> {
    const now = new Date();
    const expiredPreorders = await this.prisma.parentOrder.findMany({
      where: {
        status: ParentOrderStatus.AWAITING_VENDOR_CONFIRMATION,
        confirmationExpiresAt: { lt: now },
      },
      select: { id: true, orderNumber: true },
    });

    let count = 0;
    for (const order of expiredPreorders) {
      try {
        await this.prisma.$transaction(async (tx) => {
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
              reason: 'Quá thời hạn 24 giờ Vendor không xác nhận nguồn cung',
            },
          });
        });
        count++;
      } catch (err: any) {
        this.logger.error(`Lỗi xử lý hết hạn xác nhận cho đơn ${order.orderNumber}: ${err.message}`);
      }
    }

    return count;
  }
}
