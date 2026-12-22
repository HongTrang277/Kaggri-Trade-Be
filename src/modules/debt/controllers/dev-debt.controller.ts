import {
  Body,
  Controller,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../../common/decorators/current-user.decorator.js';
import { Roles } from '../../../common/decorators/roles.decorator.js';
import { AppException } from '../../../common/errors/app.exception.js';
import { ErrorCode } from '../../../common/errors/error-code.js';
import { PaymentProviderCode, UserRole } from '../../../generated/prisma/enums.js';
import type { AuthenticatedUser } from '../../auth/auth.types.js';
import { isMockPaymentEnabled } from '../../payments/mock-payment.config.js';
import {
  DebtApiErrors,
  debtActorFromUser,
  RequestId,
} from '../debt.decorator.js';
import { ResolveMockDebtPaymentDto, ResolveMockPayoutDto } from '../dto/debt.dto.js';
import { DebtCollectionService } from '../services/debt-collection.service.js';
import { DebtSettlementService } from '../services/debt-settlement.service.js';

@ApiTags('CHỈ DÙNG KHI PHÁT TRIỂN - Mô phỏng thu nợ & chi trả sandbox')
@ApiBearerAuth()
@Roles(UserRole.BUYER, UserRole.ADMIN)
@Controller('dev/mock-debt-payments')
@DebtApiErrors()
export class DevDebtController {
  constructor(
    private readonly collection: DebtCollectionService,
    private readonly settlements: DebtSettlementService,
  ) {}

  @Post(':paymentId/resolve')
  @ApiOperation({
    summary: '[CHỈ DEV] Mô phỏng kết quả cổng thanh toán cho phiên thu nợ Buyer',
  })
  async resolveDebtPayment(
    @CurrentUser() user: AuthenticatedUser,
    @Param('paymentId', ParseUUIDPipe) paymentId: string,
    @Body() dto: ResolveMockDebtPaymentDto,
    @RequestId() requestId: string | undefined,
  ) {
    this.assertMockEnabled();
    return this.collection.resolveDebtPayment(
      paymentId,
      dto.outcome,
      debtActorFromUser(user, requestId),
      dto.reason,
      { provider: PaymentProviderCode.MOCK, buyerId: user.role === UserRole.BUYER ? user.id : null },
    );
  }

  @Post('payouts/:payoutId/resolve')
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: '[CHỈ DEV] Mô phỏng kết quả ngân hàng cho lệnh chi trả Vendor',
  })
  resolveMockPayout(
    @CurrentUser() user: AuthenticatedUser,
    @Param('payoutId', ParseUUIDPipe) payoutId: string,
    @Body() dto: ResolveMockPayoutDto,
    @RequestId() requestId: string | undefined,
  ) {
    this.assertMockEnabled();
    return this.settlements.reconcileOrResolvePayout(
      user.id,
      payoutId,
      dto.outcome,
      dto.reason ?? `MOCK_${dto.outcome}`,
      dto.externalReference,
      dto.version,
      debtActorFromUser(user, requestId),
    );
  }

  private assertMockEnabled(): void {
    if (!isMockPaymentEnabled(process.env)) {
      throw new AppException(
        ErrorCode.MOCK_PAYMENT_DISABLED,
        'Endpoint mô phỏng thanh toán công nợ đang bị tắt',
        HttpStatus.FORBIDDEN,
      );
    }
  }
}
