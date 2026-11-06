import { Body, Controller, Get, Headers, HttpStatus, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiExtraModels, ApiOperation, ApiResponse, ApiTags, getSchemaPath } from '@nestjs/swagger';
import { CurrentUser } from '../../../common/decorators/current-user.decorator.js';
import { Roles } from '../../../common/decorators/roles.decorator.js';
import { AppException } from '../../../common/errors/app.exception.js';
import { ErrorCode } from '../../../common/errors/error-code.js';
import { ApiDataResponse } from '../../../common/swagger/api-response.decorators.js';
import { UserRole } from '../../../generated/prisma/enums.js';
import type { AuthenticatedUser } from '../../auth/auth.types.js';
import { AdminPaymentQueryDto } from '../dto/payment-query.dto.js';
import { ReconcilePaymentDto, RefundRequestDto } from '../dto/payment-request.dto.js';
import {
  AdminPaymentDetailDto,
  AdminPaymentListItemDto,
  AdminPaymentPaginationDto,
  PaymentAuditEventResponseDto,
  PaymentRefundResponseDto,
} from '../dto/payment-response.dto.js';
import { ApiPaymentIdempotencyKey, PaymentsApiErrors, RequestId } from '../payments.decorator.js';
import { actorFromUser } from '../services/payment-audit.js';
import { PaymentRefundService } from '../services/payment-refund.service.js';
import { PaymentsService } from '../services/payments.service.js';

const MAX_KEY_LENGTH = 128;

@ApiTags('Quản trị thanh toán')
@ApiBearerAuth()
@Roles(UserRole.ADMIN)
@Controller('admin/payments')
@PaymentsApiErrors()
@ApiExtraModels(PaymentAuditEventResponseDto)
export class AdminPaymentsController {
  constructor(
    private readonly payments: PaymentsService,
    private readonly refunds: PaymentRefundService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Danh sách thanh toán (lọc theo trạng thái, người mua, mã đơn, ngày, cờ đối soát)' })
  @ApiDataResponse(AdminPaymentPaginationDto, 200, 'Danh sách thanh toán')
  list(@Query() query: AdminPaymentQueryDto) {
    return this.payments.listAdminPayments(query);
  }

  @Get(':paymentId')
  @ApiOperation({ summary: 'Chi tiết thanh toán: lần thử, giao dịch, phân bổ theo đơn con, hoàn tiền, audit và cờ đối soát' })
  @ApiDataResponse(AdminPaymentDetailDto, 200, 'Chi tiết thanh toán')
  detail(@Param('paymentId', ParseUUIDPipe) paymentId: string) {
    return this.payments.getAdminPaymentDetail(paymentId);
  }

  @Get(':paymentId/audit-trail')
  @ApiOperation({ summary: 'Xem lịch sử audit của thanh toán' })
  @ApiResponse({ status: 200, description: 'Lịch sử audit', schema: { type: 'object', properties: { data: { type: 'array', items: { $ref: getSchemaPath(PaymentAuditEventResponseDto) } } } } })
  auditTrail(@Param('paymentId', ParseUUIDPipe) paymentId: string) {
    return this.payments.getAuditTrail(paymentId);
  }

  @Post(':paymentId/reconcile')
  @ApiOperation({
    summary: 'Ghi nhận quyết định đối soát cho khoản ngoại lệ',
    description: 'Bắt buộc có lý do và được ghi audit. Chỉ gỡ cờ cần đối soát: không đánh dấu đã thanh toán và không tạo giao dịch từ provider.',
  })
  @ApiDataResponse(AdminPaymentListItemDto, 201, 'Đã ghi nhận quyết định đối soát')
  reconcile(
    @CurrentUser() user: AuthenticatedUser,
    @Param('paymentId', ParseUUIDPipe) paymentId: string,
    @Body() dto: ReconcilePaymentDto,
    @RequestId() requestId: string | undefined,
  ) {
    return this.payments.resolveReconciliation(paymentId, dto.reason, actorFromUser(user, requestId));
  }

  @Post(':paymentId/refunds')
  @ApiOperation({
    summary: 'Thực hiện hoàn toàn bộ phần còn lại của nghĩa vụ hoàn tiền đã có',
    description:
      'Chỉ dùng khi thanh toán ở REFUND_REQUIRED (Admin đã hủy đơn đã thanh toán hoặc tiền về sau khi đơn hết hạn). Số tiền do hệ thống tính. Hoàn tiền mô phỏng, không có giao dịch ngân hàng thật. Kết quả thất bại trả về status FAILED và có thể thử lại.',
  })
  @ApiPaymentIdempotencyKey('Khóa chống hoàn trùng. Gửi lại cùng khóa không tạo lệnh hoàn thứ hai.')
  @ApiDataResponse(PaymentRefundResponseDto, 201, 'Kết quả lệnh hoàn tiền')
  async refund(
    @CurrentUser() user: AuthenticatedUser,
    @Param('paymentId', ParseUUIDPipe) paymentId: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() dto: RefundRequestDto,
    @RequestId() requestId: string | undefined,
  ) {
    const key = idempotencyKey?.trim();
    if (!key) {
      throw new AppException(ErrorCode.IDEMPOTENCY_KEY_REQUIRED, 'Yêu cầu truyền header Idempotency-Key', HttpStatus.BAD_REQUEST);
    }
    if (key.length > MAX_KEY_LENGTH) {
      throw new AppException(ErrorCode.VALIDATION_ERROR, `Idempotency-Key tối đa ${MAX_KEY_LENGTH} ký tự`, HttpStatus.BAD_REQUEST);
    }
    const refund = await this.refunds.requestFullRefundForObligation({
      paymentId,
      refundReference: `admin:${paymentId}:${key}`,
      reason: dto.reason,
      approvedByUserId: user.id,
      actor: actorFromUser(user, requestId),
    });
    return this.payments.mapRefund(refund);
  }

  @Post('refunds/:refundId/retry')
  @ApiOperation({ summary: 'Thử lại lệnh hoàn tiền đã thất bại', description: 'Lệnh đã thành công được trả về nguyên trạng, không hoàn lần hai.' })
  @ApiDataResponse(PaymentRefundResponseDto, 201, 'Kết quả lệnh hoàn tiền')
  async retryRefund(
    @CurrentUser() user: AuthenticatedUser,
    @Param('refundId', ParseUUIDPipe) refundId: string,
    @RequestId() requestId: string | undefined,
  ) {
    return this.payments.mapRefund(await this.refunds.executeRefund(refundId, actorFromUser(user, requestId)));
  }
}
