import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../../common/decorators/current-user.decorator.js';
import { Roles } from '../../../common/decorators/roles.decorator.js';
import { UserRole } from '../../../generated/prisma/enums.js';
import type { AuthenticatedUser } from '../../auth/auth.types.js';
import { CreditService } from '../credit.service.js';
import {
  AdminCreditAccountQueryDto,
  AdminCreditApplicationQueryDto,
  ApproveCreditApplicationDto,
  RejectCreditApplicationDto,
  UpdateCreditAccountDto,
  UpdateProductPaymentPolicyDto,
  UpdateVendorPaymentPolicyDto,
} from '../dto/credit.dto.js';
import { SalesPaymentPolicyService } from '../sales-payment-policy.service.js';

@ApiTags('Chính sách thanh toán & tín dụng của nhà cung cấp')
@ApiBearerAuth()
@Roles(UserRole.VENDOR)
@Controller('vendor')
export class VendorCreditController {
  constructor(
    private readonly credit: CreditService,
    private readonly policies: SalesPaymentPolicyService,
  ) {}

  @Get('credit-applications')
  listApplications(@CurrentUser() user: AuthenticatedUser, @Query() query: AdminCreditApplicationQueryDto) {
    return this.credit.listVendorApplications(user.id, query);
  }

  @Get('credit-applications/:id')
  getApplication(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.credit.getVendorApplicationDetail(user.id, id);
  }

  @Post('credit-applications/:id/approve')
  approve(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ApproveCreditApplicationDto) {
    return this.credit.approveApplication(user.id, id, dto);
  }

  @Post('credit-applications/:id/reject')
  reject(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: RejectCreditApplicationDto) {
    return this.credit.rejectApplication(user.id, id, dto);
  }

  @Get('credit-accounts')
  listAccounts(@CurrentUser() user: AuthenticatedUser, @Query() query: AdminCreditAccountQueryDto) {
    return this.credit.listVendorCreditAccounts(user.id, query);
  }

  @Get('credit-accounts/:id')
  getAccount(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.credit.getVendorCreditAccountDetail(user.id, id);
  }

  @Patch('credit-accounts/:id')
  updateAccount(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateCreditAccountDto) {
    return this.credit.updateVendorCreditAccount(user.id, id, dto);
  }

  @Get('payment-policy')
  getPolicy(@CurrentUser() user: AuthenticatedUser) {
    return this.policies.getVendorPaymentPolicy(user.id);
  }

  @Put('payment-policy')
  updatePolicy(@CurrentUser() user: AuthenticatedUser, @Body() dto: UpdateVendorPaymentPolicyDto) {
    return this.policies.updateVendorPaymentPolicy(user.id, dto);
  }

  @Get('products/:id/payment-policy')
  getProductPolicy(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.policies.getProductPaymentPolicy(user.id, id);
  }

  @Put('products/:id/payment-policy')
  updateProductPolicy(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateProductPaymentPolicyDto) {
    return this.policies.updateProductPaymentPolicy(user.id, id, dto);
  }
}
