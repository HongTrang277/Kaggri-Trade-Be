import { Controller, Get, Headers, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiExtraModels, ApiOperation, ApiResponse, ApiTags, getSchemaPath } from '@nestjs/swagger';
import { CurrentUser } from '../../../common/decorators/current-user.decorator.js';
import { Roles } from '../../../common/decorators/roles.decorator.js';
import { ApiDataResponse } from '../../../common/swagger/api-response.decorators.js';
import { UserRole } from '../../../generated/prisma/enums.js';
import type { AuthenticatedUser } from '../../auth/auth.types.js';
import { OrderPaymentResponseDto, PaymentAttemptResponseDto, PaymentInitiationResponseDto, PaymentTransactionResponseDto } from '../dto/payment-response.dto.js';
import { ApiPaymentIdempotencyKey, PaymentsApiErrors, RequestId } from '../payments.decorator.js';
import { actorFromUser } from '../services/payment-audit.js';
import { PaymentsService } from '../services/payments.service.js';

@ApiTags('Thanh toán của Người mua')
@ApiBearerAuth()
@Roles(UserRole.BUYER)
@Controller('payments')
@PaymentsApiErrors()
@ApiExtraModels(PaymentAttemptResponseDto, PaymentTransactionResponseDto)
export class BuyerPaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  @Post('orders/:orderId/initiate')
  @ApiOperation({
    summary: 'Tạo hoặc lấy lần thử thanh toán đang hợp lệ của đơn hàng',
    description:
      'Chỉ thanh toán trước 100%, không COD. Số tiền lấy từ snapshot đơn hàng, không nhận từ client. Đơn đặt trước chỉ thanh toán được sau khi mọi nhà cung cấp xác nhận. Đây là giao dịch mô phỏng, không có tiền thật được chuyển.',
  })
  @ApiPaymentIdempotencyKey('Khóa chống tạo trùng. Gửi lại cùng khóa trả về đúng lần thử đã tạo; thử lại sau khi thất bại dùng khóa mới.')
  @ApiDataResponse(PaymentInitiationResponseDto, 201, 'Thông tin lần thử thanh toán')
  initiate(
    @CurrentUser() user: AuthenticatedUser,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @RequestId() requestId: string | undefined,
  ) {
    return this.payments.initiatePayment(user.id, orderId, idempotencyKey, actorFromUser(user, requestId));
  }

  @Get('orders/:orderId')
  @ApiOperation({ summary: 'Xem tình trạng thanh toán của đơn hàng' })
  @ApiDataResponse(OrderPaymentResponseDto, 200, 'Tình trạng thanh toán, thời gian còn lại và tóm tắt hoàn tiền')
  getOrderPayment(@CurrentUser() user: AuthenticatedUser, @Param('orderId', ParseUUIDPipe) orderId: string) {
    return this.payments.getOrderPayment(user.id, orderId);
  }

  @Get(':paymentId/attempts')
  @ApiOperation({ summary: 'Xem các lần thử thanh toán của Người mua' })
  @ApiResponse({ status: 200, description: 'Danh sách lần thử', schema: { type: 'object', properties: { data: { type: 'array', items: { $ref: getSchemaPath(PaymentAttemptResponseDto) } } } } })
  listAttempts(@CurrentUser() user: AuthenticatedUser, @Param('paymentId', ParseUUIDPipe) paymentId: string) {
    return this.payments.listAttempts(user.id, paymentId);
  }

  @Get(':paymentId/transactions')
  @ApiOperation({ summary: 'Xem lịch sử giao dịch thanh toán và hoàn tiền' })
  @ApiResponse({ status: 200, description: 'Lịch sử giao dịch', schema: { type: 'object', properties: { data: { type: 'array', items: { $ref: getSchemaPath(PaymentTransactionResponseDto) } } } } })
  listTransactions(@CurrentUser() user: AuthenticatedUser, @Param('paymentId', ParseUUIDPipe) paymentId: string) {
    return this.payments.listTransactions(user.id, paymentId);
  }
}
