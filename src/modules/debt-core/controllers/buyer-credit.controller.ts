import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../../common/decorators/current-user.decorator.js';
import { Roles } from '../../../common/decorators/roles.decorator.js';
import { UserRole } from '../../../generated/prisma/enums.js';
import type { AuthenticatedUser } from '../../auth/auth.types.js';
import { CreditService } from '../credit.service.js';
import { DebtCheckoutService } from '../debt-checkout.service.js';
import {
  AcceptCreditPolicyDto,
  CheckoutPaymentOptionsDto,
  CreateCreditApplicationDto,
} from '../dto/credit.dto.js';

@ApiTags('Tín dụng & Thanh toán Người mua')
@ApiBearerAuth()
@Roles(UserRole.BUYER)
@Controller('buyer')
export class BuyerCreditController {
  constructor(
    private readonly creditService: CreditService,
    private readonly debtCheckoutService: DebtCheckoutService,
  ) {}

  @Get('credit-account')
  @ApiOperation({ summary: 'Xem thông tin tài khoản hạn mức mua chịu của người mua' })
  getCreditAccount(@CurrentUser() user: AuthenticatedUser) {
    return this.creditService.getBuyerCreditAccount(user.id);
  }

  @Post('credit-applications')
  @ApiOperation({ summary: 'Gửi hồ sơ đăng ký cấp hạn mức mua chịu' })
  createApplication(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateCreditApplicationDto,
  ) {
    return this.creditService.applyForCredit(user.id, dto);
  }

  @Get('credit-applications')
  @ApiOperation({ summary: 'Xem danh sách hồ sơ đăng ký mua chịu của người mua' })
  listApplications(@CurrentUser() user: AuthenticatedUser) {
    return this.creditService.listBuyerApplications(user.id);
  }

  @Get('credit-applications/:id')
  @ApiOperation({ summary: 'Xem chi tiết hồ sơ đăng ký mua chịu của người mua' })
  getApplication(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.creditService.getBuyerApplication(user.id, id);
  }

  @Post('credit-account/accept')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Xác nhận chấp nhận phiên bản chính sách tín dụng để kích hoạt hạn mức' })
  acceptPolicy(@CurrentUser() user: AuthenticatedUser, @Body() dto: AcceptCreditPolicyDto) {
    return this.creditService.acceptPolicy(user.id, dto);
  }

  @Post('checkout/payment-options')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Tính toán 4 phương thức thanh toán và điều kiện hạn mức cho CheckoutQuote' })
  getCheckoutPaymentOptions(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CheckoutPaymentOptionsDto,
  ) {
    return this.debtCheckoutService.getPaymentOptions(user.id, dto.checkoutQuoteId);
  }
}
