import { HttpStatus, Injectable } from '@nestjs/common';
import { AppException } from '../../../common/errors/app.exception.js';
import { ErrorCode } from '../../../common/errors/error-code.js';
import { PrismaService } from '../../../database/prisma.service.js';
import { OrderActorType, ParentOrderStatus, PaymentStatus, VendorOrderStatus } from '../../../generated/prisma/enums.js';

export interface PayableOrderInfo {
  id: string;
  orderNumber: string;
  buyerId: string;
  totalVnd: number;
  status: ParentOrderStatus;
  paymentStatus: PaymentStatus;
  paymentExpiresAt: Date | null;
  isPayable: boolean;
}

export interface PaymentSuccessResult {
  success: boolean;
  orderId: string;
  orderNumber: string;
  status: ParentOrderStatus;
  paymentStatus: PaymentStatus;
}

@Injectable()
export class PaymentIntegrationContractService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Cung cấp thông tin đơn hàng thanh toán cho Module 6.
   * Kiểm tra xem đơn hàng có đủ điều kiện để mở cổng thanh toán hay không.
   */
  async getPayableOrder(orderId: string): Promise<PayableOrderInfo> {
    const order = await this.prisma.parentOrder.findUnique({
      where: { id: orderId },
      select: {
        id: true,
        orderNumber: true,
        buyerId: true,
        totalVnd: true,
        status: true,
        paymentStatus: true,
        paymentExpiresAt: true,
      },
    });

    if (!order) {
      throw new AppException(ErrorCode.ORDER_NOT_FOUND, 'Không tìm thấy đơn hàng cần thanh toán', HttpStatus.NOT_FOUND);
    }

    const now = new Date();
    const isPayable =
      (order.status === ParentOrderStatus.PENDING_PAYMENT ||
        order.status === ParentOrderStatus.READY_FOR_PAYMENT) &&
      (!order.paymentExpiresAt || now <= order.paymentExpiresAt) &&
      order.paymentStatus !== PaymentStatus.SUCCEEDED;

    return {
      id: order.id,
      orderNumber: order.orderNumber,
      buyerId: order.buyerId,
      totalVnd: Number(order.totalVnd),
      status: order.status,
      paymentStatus: order.paymentStatus,
      paymentExpiresAt: order.paymentExpiresAt,
      isPayable,
    };
  }

  /**
   * Được gọi từ Module 6 khi giao dịch thanh toán phía cổng thanh toán thành công:
   * 1. Kiểm tra số tiền khớp đúng với tổng giá trị đơn hàng.
   * 2. Kiểm tra đơn hàng còn trong hạn thanh toán.
   * 3. Chuyển ParentOrder sang PAID và paymentStatus sang SUCCEEDED.
   * 4. Chuyển toàn bộ các VendorOrder con sang PAID để các Vendor bắt đầu chuẩn bị hàng.
   */
  async applyPaymentSucceeded(
    orderId: string,
    paymentReference: string,
    amountVnd: number,
  ): Promise<PaymentSuccessResult> {
    return this.prisma.$transaction(async (tx) => {
      const order = await tx.parentOrder.findUnique({
        where: { id: orderId },
        select: {
          id: true,
          orderNumber: true,
          status: true,
          paymentStatus: true,
          totalVnd: true,
          paymentExpiresAt: true,
        },
      });

      if (!order) {
        throw new AppException(ErrorCode.ORDER_NOT_FOUND, 'Không tìm thấy đơn hàng', HttpStatus.NOT_FOUND);
      }

      // Xử lý idempotent: Nếu đơn đã được ghi nhận thanh toán thành công trước đó
      if (order.status === ParentOrderStatus.PAID && order.paymentStatus === PaymentStatus.SUCCEEDED) {
        return {
          success: true,
          orderId: order.id,
          orderNumber: order.orderNumber,
          status: order.status,
          paymentStatus: order.paymentStatus,
        };
      }

      const now = new Date();
      if (order.paymentExpiresAt && now > order.paymentExpiresAt) {
        throw new AppException(
          ErrorCode.PAYMENT_EXPIRED,
          'Giao dịch thanh toán thất bại do đơn hàng đã quá hạn thanh toán',
          HttpStatus.GONE,
        );
      }

      if (
        order.status !== ParentOrderStatus.PENDING_PAYMENT &&
        order.status !== ParentOrderStatus.READY_FOR_PAYMENT
      ) {
        throw new AppException(
          ErrorCode.PAYMENT_NOT_ALLOWED,
          `Đơn hàng đang ở trạng thái "${order.status}", không thể tiếp nhận thanh toán`,
          HttpStatus.CONFLICT,
        );
      }

      if (amountVnd !== Number(order.totalVnd)) {
        throw new AppException(
          ErrorCode.PAYMENT_AMOUNT_MISMATCH,
          `Số tiền thanh toán (${amountVnd} VND) không khớp với tổng tiền đơn hàng (${Number(order.totalVnd)} VND)`,
          HttpStatus.BAD_REQUEST,
        );
      }

      // Cập nhật trạng thái ParentOrder sang PAID
      await tx.parentOrder.update({
        where: { id: order.id },
        data: {
          status: ParentOrderStatus.PAID,
          paymentStatus: PaymentStatus.SUCCEEDED,
        },
      });

      // Cập nhật toàn bộ VendorOrder con sang PAID
      await tx.vendorOrder.updateMany({
        where: { parentOrderId: order.id },
        data: { status: VendorOrderStatus.PAID },
      });

      // Ghi nhật ký trạng thái
      await tx.orderStatusHistory.create({
        data: {
          parentOrderId: order.id,
          actorType: OrderActorType.SYSTEM,
          previousStatus: order.status,
          newStatus: ParentOrderStatus.PAID,
          reason: `Xác nhận thanh toán thành công từ Module 6 (Mã GD: ${paymentReference})`,
        },
      });

      return {
        success: true,
        orderId: order.id,
        orderNumber: order.orderNumber,
        status: ParentOrderStatus.PAID,
        paymentStatus: PaymentStatus.SUCCEEDED,
      };
    });
  }

  /**
   * Được gọi từ Module 6 khi giao dịch thanh toán thất bại (người dùng hủy ở cổng hoặc lỗi thẻ).
   * Đơn hàng vẫn được giữ nguyên PENDING_PAYMENT để Buyer có thể thử lại trước hạn chót.
   */
  async applyPaymentFailed(orderId: string, paymentReference: string, reason?: string): Promise<void> {
    await this.prisma.orderStatusHistory.create({
      data: {
        parentOrderId: orderId,
        actorType: OrderActorType.SYSTEM,
        previousStatus: 'PAYMENT_ATTEMPT',
        newStatus: 'PAYMENT_FAILED',
        reason: `Lần thử thanh toán ${paymentReference} thất bại: ${reason || 'Không rõ nguyên nhân'}`,
      },
    });
  }
}
