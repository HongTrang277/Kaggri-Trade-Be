import { Body, Controller, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../../common/decorators/current-user.decorator.js';
import { Roles } from '../../../common/decorators/roles.decorator.js';
import { ApiDataResponse } from '../../../common/swagger/api-response.decorators.js';
import { UserRole } from '../../../generated/prisma/enums.js';
import type { AuthenticatedUser } from '../../auth/auth.types.js';
import { ExecuteMockRefundDto, ResolveMockPaymentDto } from '../dto/payment-request.dto.js';
import { MockExpiredOrderResponseDto, PaymentRefundResponseDto, ProviderResultSummaryDto } from '../dto/payment-response.dto.js';
import { PaymentsApiErrors, RequestId } from '../payments.decorator.js';
import { MockPaymentSimulatorService } from '../services/mock-payment-simulator.service.js';
import { actorFromUser } from '../services/payment-audit.js';
import { PaymentsService } from '../services/payments.service.js';

/** Chỉ được đăng ký khi isMockPaymentEnabled() đúng; không tồn tại trong production. */
@ApiTags('CHỈ DÙNG KHI PHÁT TRIỂN - Mô phỏng thanh toán')
@ApiBearerAuth()
@Roles(UserRole.BUYER, UserRole.ADMIN)
@Controller('dev/mock-payments')
@PaymentsApiErrors()
export class DevMockPaymentsController {
  constructor(
    private readonly simulator: MockPaymentSimulatorService,
    private readonly payments: PaymentsService,
  ) {}

  @Post(':attemptId/resolve')
  @ApiOperation({
    summary: '[CHỈ DEV] Mô phỏng kết quả từ cổng thanh toán cho một lần thử',
    description:
      'Không nhận số tiền hay mã giao dịch từ người gọi. Gửi lại cùng kết quả mô phỏng sự kiện trùng. Gửi SUCCESS sau khi đơn hết hạn mô phỏng tiền về muộn. Không có tiền thật được chuyển.',
  })
  @ApiDataResponse(ProviderResultSummaryDto, 201, 'Kết quả xử lý')
  resolve(
    @CurrentUser() user: AuthenticatedUser,
    @Param('attemptId', ParseUUIDPipe) attemptId: string,
    @Body() dto: ResolveMockPaymentDto,
    @RequestId() requestId: string | undefined,
  ) {
    return this.simulator.resolveAttempt(attemptId, dto.result, user, actorFromUser(user, requestId));
  }

  @Post('orders/:orderId/expire-now')
  @ApiOperation({
    summary: '[CHỈ DEV] Đưa đơn về quá hạn thanh toán ngay',
    description: 'Module 5 vẫn là bên xử lý hết hạn và giải phóng tồn kho; endpoint này chỉ giúp không phải chờ 15 phút khi demo.',
  })
  @ApiDataResponse(MockExpiredOrderResponseDto, 201, 'Trạng thái đơn sau khi xử lý hết hạn')
  expireNow(@CurrentUser() user: AuthenticatedUser, @Param('orderId', ParseUUIDPipe) orderId: string) {
    return this.simulator.expireOrderNow(orderId, user);
  }

  @Post('refunds/:refundId/execute')
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: '[CHỈ DEV] Thực hiện lệnh hoàn tiền với kết quả mô phỏng chỉ định', description: 'Dùng để kiểm thử nhánh hoàn tiền thất bại.' })
  @ApiDataResponse(PaymentRefundResponseDto, 201, 'Kết quả lệnh hoàn tiền')
  async executeRefund(
    @CurrentUser() user: AuthenticatedUser,
    @Param('refundId', ParseUUIDPipe) refundId: string,
    @Body() dto: ExecuteMockRefundDto,
    @RequestId() requestId: string | undefined,
  ) {
    return this.payments.mapRefund(await this.simulator.executeRefund(refundId, dto.result, actorFromUser(user, requestId)));
  }
}
