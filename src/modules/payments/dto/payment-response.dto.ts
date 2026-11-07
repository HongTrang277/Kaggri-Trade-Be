import { ApiProperty } from '@nestjs/swagger';
import {
  PaymentAttemptStatus,
  PaymentEventProcessingStatus,
  PaymentEventType,
  PaymentProviderCode,
  PaymentReconciliationReason,
  PaymentRefundStatus,
  PaymentSummaryStatus,
  PaymentTransactionStatus,
  PaymentTransactionType,
} from '../../../generated/prisma/enums.js';

export class PaymentInitiationResponseDto {
  @ApiProperty({ format: 'uuid' }) paymentId!: string;
  @ApiProperty({ format: 'uuid' }) attemptId!: string;
  @ApiProperty({ format: 'uuid' }) orderId!: string;
  @ApiProperty({ enum: PaymentProviderCode }) provider!: PaymentProviderCode;
  @ApiProperty({ description: 'Mã tham chiếu riêng của lần thử' }) paymentReference!: string;
  @ApiProperty({ description: 'Số tiền lấy từ snapshot đơn hàng', example: 1030000 }) amountVnd!: number;
  @ApiProperty({ example: 'VND' }) currency!: string;
  @ApiProperty({ enum: PaymentAttemptStatus, description: 'Trạng thái của lần thử' }) status!: PaymentAttemptStatus;
  @ApiProperty({ description: 'Không bao giờ vượt quá hạn thanh toán của đơn' }) expiresAt!: string;
  @ApiProperty({ nullable: true, description: 'Đường dẫn mã QR thanh toán (VietQR)' }) qrCodeUrl?: string;
  @ApiProperty({ nullable: true, description: 'Tên ngân hàng nhận' }) bankName?: string;
  @ApiProperty({ nullable: true, description: 'Số tài khoản nhận' }) accountNumber?: string;
  @ApiProperty({ nullable: true, description: 'Tên chủ tài khoản nhận' }) accountName?: string;
}

export class PaymentRefundSummaryDto {
  @ApiProperty({ description: 'Tổng đã hoàn thành công' }) refundedVnd!: number;
  @ApiProperty({ description: 'Tổng đang chờ hoặc thất bại có thể thử lại' }) pendingRefundVnd!: number;
}

export class OrderPaymentResponseDto {
  @ApiProperty({ format: 'uuid' }) orderId!: string;
  @ApiProperty() orderNumber!: string;
  @ApiProperty({ format: 'uuid', nullable: true, description: 'Null nếu Buyer chưa khởi tạo thanh toán' }) paymentId!: string | null;
  @ApiProperty({ enum: PaymentSummaryStatus }) status!: PaymentSummaryStatus;
  @ApiProperty() amountVnd!: number;
  @ApiProperty({ example: 'VND' }) currency!: string;
  @ApiProperty({ enum: PaymentProviderCode, nullable: true }) provider!: PaymentProviderCode | null;
  @ApiProperty({ nullable: true }) paymentReference!: string | null;
  @ApiProperty({ nullable: true }) paidAt!: string | null;
  @ApiProperty({ nullable: true }) paymentExpiresAt!: string | null;
  @ApiProperty({ description: 'Số giây còn lại để thanh toán; 0 nếu không còn chờ thanh toán' }) remainingSeconds!: number;
  @ApiProperty({ type: PaymentRefundSummaryDto }) refund!: PaymentRefundSummaryDto;
}

export class PaymentAttemptResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: PaymentProviderCode }) provider!: PaymentProviderCode;
  @ApiProperty() paymentReference!: string;
  @ApiProperty({ enum: PaymentAttemptStatus }) status!: PaymentAttemptStatus;
  @ApiProperty() amountVnd!: number;
  @ApiProperty() expiresAt!: string;
  @ApiProperty({ nullable: true }) completedAt!: string | null;
  @ApiProperty({ nullable: true, description: 'Mã lỗi đã làm sạch' }) failureCode!: string | null;
  @ApiProperty() createdAt!: string;
}

export class PaymentTransactionResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() providerTransactionId!: string;
  @ApiProperty({ enum: PaymentTransactionType }) transactionType!: PaymentTransactionType;
  @ApiProperty() amountVnd!: number;
  @ApiProperty({ enum: PaymentTransactionStatus }) status!: PaymentTransactionStatus;
  @ApiProperty() occurredAt!: string;
}

export class AdminPaymentListItemDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) orderId!: string;
  @ApiProperty({ format: 'uuid' }) buyerId!: string;
  @ApiProperty() amountVnd!: number;
  @ApiProperty({ example: 'VND' }) currency!: string;
  @ApiProperty({ enum: PaymentSummaryStatus }) status!: PaymentSummaryStatus;
  @ApiProperty({ nullable: true }) paidAt!: string | null;
  @ApiProperty() requiresReconciliation!: boolean;
  @ApiProperty({ enum: PaymentReconciliationReason, nullable: true }) reconciliationReason!: PaymentReconciliationReason | null;
  @ApiProperty() createdAt!: string;
  @ApiProperty() orderNumber!: string;
  @ApiProperty() orderStatus!: string;
  @ApiProperty() orderPaymentStatus!: string;
}

export class AdminPaymentPaginationDto {
  @ApiProperty({ type: [AdminPaymentListItemDto] }) items!: AdminPaymentListItemDto[];
  @ApiProperty() total!: number;
  @ApiProperty() page!: number;
  @ApiProperty() limit!: number;
  @ApiProperty() totalPages!: number;
}

export class PaymentFinancialSummaryDto {
  @ApiProperty({ description: 'Tổng đã thu của Buyer (mô phỏng)' }) capturedVnd!: number;
  @ApiProperty() refundedVnd!: number;
  @ApiProperty() pendingRefundVnd!: number;
  @ApiProperty() remainingRefundableVnd!: number;
  @ApiProperty({ description: 'Tiền đang chờ thực hiện đơn/đối soát. Không phải doanh thu Kaggri và chưa trả cho Vendor.' })
  heldForFulfillmentVnd!: number;
}

export class PaymentAllocationResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) vendorOrderId!: string;
  @ApiProperty() vendorOrderNumber!: string;
  @ApiProperty({ format: 'uuid' }) vendorId!: string;
  @ApiProperty() merchandiseAmountVnd!: number;
  @ApiProperty() shippingAmountVnd!: number;
  @ApiProperty() totalAllocatedVnd!: number;
}

export class RefundAllocationResponseDto {
  @ApiProperty({ format: 'uuid' }) vendorOrderId!: string;
  @ApiProperty() amountVnd!: number;
}

export class PaymentRefundResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) paymentId!: string;
  @ApiProperty() refundReference!: string;
  @ApiProperty() amountVnd!: number;
  @ApiProperty() reason!: string;
  @ApiProperty({ enum: PaymentRefundStatus }) status!: PaymentRefundStatus;
  @ApiProperty({ format: 'uuid', nullable: true }) approvedByUserId!: string | null;
  @ApiProperty({ nullable: true }) providerRefundReference!: string | null;
  @ApiProperty({ nullable: true }) failureCode!: string | null;
  @ApiProperty({ description: 'Số lần đã gọi provider cho lệnh này' }) executionCount!: number;
  @ApiProperty() requestedAt!: string;
  @ApiProperty({ nullable: true }) completedAt!: string | null;
  @ApiProperty({ type: [RefundAllocationResponseDto] }) allocations!: RefundAllocationResponseDto[];
}

export class PaymentEventResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) attemptId!: string;
  @ApiProperty() providerEventId!: string;
  @ApiProperty({ enum: PaymentEventType }) eventType!: PaymentEventType;
  @ApiProperty({ enum: PaymentEventProcessingStatus }) processingStatus!: PaymentEventProcessingStatus;
  @ApiProperty() occurredAt!: string;
  @ApiProperty() receivedAt!: string;
  @ApiProperty({ type: 'object', additionalProperties: true, nullable: true }) sanitizedMetadata!: unknown;
}

export class PaymentAuditEventResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid', nullable: true }) attemptId!: string | null;
  @ApiProperty({ format: 'uuid', nullable: true }) refundId!: string | null;
  @ApiProperty() actorType!: string;
  @ApiProperty({ format: 'uuid', nullable: true }) actorUserId!: string | null;
  @ApiProperty({ description: 'PAYMENT_INITIATED, PAYMENT_SUCCEEDED, PAYMENT_REQUIRES_RECONCILIATION, REFUND_SUCCEEDED...' }) action!: string;
  @ApiProperty({ nullable: true }) previousStatus!: string | null;
  @ApiProperty({ nullable: true }) nextStatus!: string | null;
  @ApiProperty({ nullable: true }) requestId!: string | null;
  @ApiProperty() occurredAt!: string;
  @ApiProperty({ type: 'object', additionalProperties: true, nullable: true }) metadata!: unknown;
}

export class AdminPaymentDetailDto extends AdminPaymentListItemDto {
  @ApiProperty({ type: PaymentFinancialSummaryDto }) financialSummary!: PaymentFinancialSummaryDto;
  @ApiProperty({ type: [PaymentAttemptResponseDto] }) attempts!: PaymentAttemptResponseDto[];
  @ApiProperty({ type: [PaymentTransactionResponseDto] }) transactions!: PaymentTransactionResponseDto[];
  @ApiProperty({ type: [PaymentAllocationResponseDto] }) allocations!: PaymentAllocationResponseDto[];
  @ApiProperty({ type: [PaymentRefundResponseDto] }) refunds!: PaymentRefundResponseDto[];
  @ApiProperty({ type: [PaymentEventResponseDto] }) events!: PaymentEventResponseDto[];
  @ApiProperty({ type: [PaymentAuditEventResponseDto] }) auditTrail!: PaymentAuditEventResponseDto[];
}

export class ProviderResultSummaryDto {
  @ApiProperty({ enum: ['CAPTURED', 'FAILED', 'EXPIRED', 'PENDING', 'DUPLICATE', 'IGNORED', 'RECONCILIATION_REQUIRED'] }) outcome!: string;
  @ApiProperty({ format: 'uuid' }) paymentId!: string;
  @ApiProperty({ format: 'uuid' }) attemptId!: string;
  @ApiProperty({ enum: PaymentAttemptStatus }) attemptStatus!: PaymentAttemptStatus;
  @ApiProperty({ enum: PaymentSummaryStatus }) paymentStatus!: PaymentSummaryStatus;
  @ApiProperty() requiresReconciliation!: boolean;
  @ApiProperty({ format: 'uuid' }) orderId!: string;
  @ApiProperty() orderStatus!: string;
  @ApiProperty() orderPaymentStatus!: string;
}

export class MockExpiredOrderResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() status!: string;
  @ApiProperty() paymentStatus!: string;
  @ApiProperty({ nullable: true }) paymentExpiresAt!: string | null;
}
