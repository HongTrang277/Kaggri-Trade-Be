import { HttpStatus, Injectable, Optional } from '@nestjs/common';
import { AppException } from '../../../common/errors/app.exception.js';
import { ErrorCode } from '../../../common/errors/error-code.js';
import { PrismaService } from '../../../database/prisma.service.js';
import {
  CheckoutType,
  DebtPaymentMode,
  OrderActorType,
  OrderFinancialStatus,
  ParentOrderStatus,
  PaymentStatus,
  ReservationStatus,
  VendorOrderStatus,
} from '../../../generated/prisma/enums.js';
import type { PrismaTransactionClient } from '../../cart/contracts/checkout-quote.contract.js';
import { CreditReservationService } from '../../debt-core/credit-reservation.service.js';
import { lockParentOrder } from '../services/order-lock.js';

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

export type PaymentNotPayableReason = 'DEADLINE_PASSED' | 'ORDER_NOT_PAYABLE' | 'RESERVATION_INVALID';

/**
 * Kết quả có cấu trúc khi áp dụng một khoản thanh toán. Khoản tiền đến muộn không bị ném lỗi rồi
 * mất dấu: Module 6 dựa vào `NOT_PAYABLE` để ghi nhận đối soát/hoàn tiền.
 */
export type PaymentApplyResult =
  | { outcome: 'APPLIED' | 'ALREADY_PAID'; order: PaymentSuccessResult }
  | { outcome: 'NOT_PAYABLE'; reason: PaymentNotPayableReason; order: PaymentSuccessResult }
  | { outcome: 'AMOUNT_MISMATCH'; expectedAmountVnd: number; order: PaymentSuccessResult };

@Injectable()
export class PaymentIntegrationContractService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly creditReservation?: CreditReservationService,
  ) {}

  /** Khóa đơn tới hết transaction; mọi thay đổi thanh toán phải gọi trước khi đọc trạng thái. */
  lockOrder(tx: PrismaTransactionClient, orderId: string): Promise<void> {
    return lockParentOrder(tx, orderId);
  }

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
        paymentMode: true,
        requiredUpfrontTotalVnd: true,
        status: true,
        paymentStatus: true,
        paymentExpiresAt: true,
      },
    });

    if (!order) {
      throw new AppException(ErrorCode.ORDER_NOT_FOUND, 'Không tìm thấy đơn hàng cần thanh toán', HttpStatus.NOT_FOUND);
    }

    const isCreditOrDeposit = order.paymentMode && order.paymentMode !== DebtPaymentMode.FULL_PAYMENT;
    const payNowVnd = isCreditOrDeposit
      ? Number(order.requiredUpfrontTotalVnd)
      : Number(order.totalVnd);

    const now = new Date();
    const isPayable =
      (order.status === ParentOrderStatus.PENDING_PAYMENT ||
        order.status === ParentOrderStatus.READY_FOR_PAYMENT) &&
      (!order.paymentExpiresAt || now <= order.paymentExpiresAt) &&
      order.paymentStatus !== PaymentStatus.SUCCEEDED &&
      order.paymentStatus !== PaymentStatus.REFUND_REQUIRED &&
      payNowVnd > 0;

    return {
      id: order.id,
      orderNumber: order.orderNumber,
      buyerId: order.buyerId,
      totalVnd: payNowVnd,
      status: order.status,
      paymentStatus: order.paymentStatus,
      paymentExpiresAt: order.paymentExpiresAt,
      isPayable,
    };
  }

  /**
   * Áp dụng kết quả thanh toán thành công trong transaction của Module 6, dưới khóa hàng ParentOrder,
   * để trạng thái thanh toán và trạng thái đơn không thể bị cập nhật một nửa.
   */
  async applyPaymentSuccessInTransaction(
    tx: PrismaTransactionClient,
    orderId: string,
    paymentReference: string,
    amountVnd: number,
  ): Promise<PaymentApplyResult> {
    await lockParentOrder(tx, orderId);
    const order = await tx.parentOrder.findUnique({
      where: { id: orderId },
      select: {
        id: true,
        orderNumber: true,
        status: true,
        paymentStatus: true,
        paymentMode: true,
        totalVnd: true,
        requiredUpfrontTotalVnd: true,
        paymentExpiresAt: true,
        checkoutType: true,
      },
    });

    if (!order) {
      throw new AppException(ErrorCode.ORDER_NOT_FOUND, 'Không tìm thấy đơn hàng', HttpStatus.NOT_FOUND);
    }

    const current: PaymentSuccessResult = {
      success: false,
      orderId: order.id,
      orderNumber: order.orderNumber,
      status: order.status,
      paymentStatus: order.paymentStatus,
    };

    const isCreditOrDeposit = Boolean(
      order.paymentMode && order.paymentMode !== DebtPaymentMode.FULL_PAYMENT,
    );
    const expectedPayNowVnd = isCreditOrDeposit
      ? Number(order.requiredUpfrontTotalVnd)
      : Number(order.totalVnd);

    // Xử lý idempotent: Nếu đơn đã được ghi nhận thanh toán thành công trước đó
    if (
      order.paymentStatus === PaymentStatus.SUCCEEDED ||
      (isCreditOrDeposit && order.status === ParentOrderStatus.FINANCIAL_AUTHORIZED)
    ) {
      return { outcome: 'ALREADY_PAID', order: { ...current, success: true } };
    }

    if (order.paymentExpiresAt && new Date() > order.paymentExpiresAt) {
      return { outcome: 'NOT_PAYABLE', reason: 'DEADLINE_PASSED', order: current };
    }

    if (
      order.status !== ParentOrderStatus.PENDING_PAYMENT &&
      order.status !== ParentOrderStatus.READY_FOR_PAYMENT
    ) {
      return { outcome: 'NOT_PAYABLE', reason: 'ORDER_NOT_PAYABLE', order: current };
    }

    if (amountVnd !== expectedPayNowVnd) {
      return { outcome: 'AMOUNT_MISMATCH', expectedAmountVnd: expectedPayNowVnd, order: current };
    }

    // Đơn IN_STOCK phải còn giữ đủ tồn kho; PREORDER phân bổ hàng thực sau khi thanh toán.
    if (order.checkoutType === CheckoutType.IN_STOCK) {
      const itemsWithoutReservation = await tx.orderItem.count({
        where: {
          vendorOrder: { parentOrderId: order.id },
          reservations: { none: { status: ReservationStatus.ACTIVE } },
        },
      });
      if (itemsWithoutReservation > 0) {
        return { outcome: 'NOT_PAYABLE', reason: 'RESERVATION_INVALID', order: current };
      }
    }

    const nextParentStatus = isCreditOrDeposit
      ? ParentOrderStatus.FINANCIAL_AUTHORIZED
      : ParentOrderStatus.PAID;
    const nextVendorStatus = isCreditOrDeposit
      ? VendorOrderStatus.FINANCIAL_AUTHORIZED
      : VendorOrderStatus.PAID;
    const nextPaymentStatus = isCreditOrDeposit
      ? PaymentStatus.PARTIALLY_PAID
      : PaymentStatus.SUCCEEDED;

    await tx.parentOrder.update({
      where: { id: order.id },
      data: {
        status: nextParentStatus,
        paymentStatus: nextPaymentStatus,
        financialStatus: OrderFinancialStatus.FINANCIAL_AUTHORIZED,
      },
    });

    await tx.vendorOrder.updateMany({
      where: { parentOrderId: order.id },
      data: {
        status: nextVendorStatus,
        financialStatus: OrderFinancialStatus.FINANCIAL_AUTHORIZED,
      },
    });

    if (isCreditOrDeposit) {
      await this.creditReservation?.commitReservationsForOrder(tx, order.id);
    }

    await tx.orderStatusHistory.create({
      data: {
        parentOrderId: order.id,
        actorType: OrderActorType.SYSTEM,
        previousStatus: order.status,
        newStatus: nextParentStatus,
        reason: isCreditOrDeposit
          ? `Xác nhận thanh toán phần trả trước thành công từ Module 6 (Mã GD: ${paymentReference})`
          : `Xác nhận thanh toán thành công từ Module 6 (Mã GD: ${paymentReference})`,
      },
    });

    return {
      outcome: 'APPLIED',
      order: {
        success: true,
        orderId: order.id,
        orderNumber: order.orderNumber,
        status: nextParentStatus,
        paymentStatus: nextPaymentStatus,
      },
    };
  }

  /**
   * Biến thể tự mở transaction và ném lỗi nghiệp vụ khi không áp dụng được.
   * Luồng của Module 6 dùng `applyPaymentSuccessInTransaction` để không mất dấu tiền đến muộn.
   */
  async applyPaymentSucceeded(
    orderId: string,
    paymentReference: string,
    amountVnd: number,
  ): Promise<PaymentSuccessResult> {
    const result = await this.prisma.$transaction((tx) =>
      this.applyPaymentSuccessInTransaction(tx, orderId, paymentReference, amountVnd),
    );

    switch (result.outcome) {
      case 'APPLIED':
      case 'ALREADY_PAID':
        return result.order;
      case 'AMOUNT_MISMATCH':
        throw new AppException(
          ErrorCode.PAYMENT_AMOUNT_MISMATCH,
          `Số tiền thanh toán (${amountVnd} VND) không khớp với tổng tiền đơn hàng (${result.expectedAmountVnd} VND)`,
          HttpStatus.BAD_REQUEST,
        );
      case 'NOT_PAYABLE':
        if (result.reason === 'DEADLINE_PASSED') {
          throw new AppException(
            ErrorCode.PAYMENT_EXPIRED,
            'Giao dịch thanh toán thất bại do đơn hàng đã quá hạn thanh toán',
            HttpStatus.GONE,
          );
        }
        throw new AppException(
          ErrorCode.PAYMENT_NOT_ALLOWED,
          `Đơn hàng đang ở trạng thái "${result.order.status}", không thể tiếp nhận thanh toán`,
          HttpStatus.CONFLICT,
        );
    }
  }

  /**
   * Được gọi từ Module 6 khi giao dịch thanh toán thất bại (người dùng hủy ở cổng hoặc lỗi thẻ).
   * Đơn hàng vẫn được giữ nguyên PENDING_PAYMENT để Buyer có thể thử lại trước hạn chót.
   */
  async applyPaymentFailed(
    orderId: string,
    paymentReference: string,
    reason?: string,
    tx?: PrismaTransactionClient,
  ): Promise<void> {
    await (tx ?? this.prisma).orderStatusHistory.create({
      data: {
        parentOrderId: orderId,
        actorType: OrderActorType.SYSTEM,
        previousStatus: 'PAYMENT_ATTEMPT',
        newStatus: 'PAYMENT_FAILED',
        reason: `Lần thử thanh toán ${paymentReference} thất bại: ${reason || 'Không rõ nguyên nhân'}`,
      },
    });
  }

  /**
   * Khoản tiền đã thu nhưng đơn không còn đủ điều kiện thực hiện: đánh dấu nghĩa vụ hoàn tiền,
   * không hồi sinh đơn và không giữ lại tồn kho.
   */
  async markRefundRequiredForUnfulfillablePayment(
    tx: PrismaTransactionClient,
    orderId: string,
    paymentReference: string,
    reason: string,
  ): Promise<void> {
    const order = await tx.parentOrder.update({
      where: { id: orderId },
      data: { paymentStatus: PaymentStatus.REFUND_REQUIRED },
      select: { status: true },
    });
    await tx.orderStatusHistory.create({
      data: {
        parentOrderId: orderId,
        actorType: OrderActorType.SYSTEM,
        previousStatus: order.status,
        newStatus: order.status,
        reason: `Nhận tiền nhưng đơn không đủ điều kiện (${reason}), cần đối soát và hoàn tiền (Mã GD: ${paymentReference})`,
      },
    });
  }

  /** Ghi nhận đã hoàn toàn bộ tiền cho Buyer; không thay đổi nội dung đơn hàng lịch sử. */
  async applyRefundCompleted(tx: PrismaTransactionClient, orderId: string, refundReference: string): Promise<void> {
    const order = await tx.parentOrder.update({
      where: { id: orderId },
      data: { paymentStatus: PaymentStatus.REFUNDED },
      select: { status: true },
    });
    await tx.orderStatusHistory.create({
      data: {
        parentOrderId: orderId,
        actorType: OrderActorType.SYSTEM,
        previousStatus: order.status,
        newStatus: order.status,
        reason: `Đã hoàn toàn bộ tiền cho Người mua (Mã hoàn tiền: ${refundReference})`,
      },
    });
  }
}
