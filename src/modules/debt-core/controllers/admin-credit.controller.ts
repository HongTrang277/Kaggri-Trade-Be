import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Roles } from '../../../common/decorators/roles.decorator.js';
import { UserRole } from '../../../generated/prisma/enums.js';
import { CreditService } from '../credit.service.js';
import { SalesPaymentPolicyService } from '../sales-payment-policy.service.js';
import {
  AdminCreditAccountQueryDto,
  AdminCreditApplicationQueryDto,
  AdminVendorPaymentPolicyQueryDto,
} from '../dto/credit.dto.js';

@ApiTags('Quản trị Tín dụng & Ngân sách')
@ApiBearerAuth()
@Roles(UserRole.ADMIN)
@Controller('admin')
export class AdminCreditController {
  constructor(
    private readonly creditService: CreditService,
    private readonly policies: SalesPaymentPolicyService,
  ) {}

  @Get('vendor-payment-policies')
  listPolicies(@Query() query: AdminVendorPaymentPolicyQueryDto) {
    return this.policies.listAdminVendorPaymentPolicies(query);
  }

  @Get('credit-applications')
  @ApiOperation({ summary: 'Danh sách hồ sơ đăng ký mua chịu của Buyer' })
  listApplications(@Query() query: AdminCreditApplicationQueryDto) {
    return this.creditService.listAdminApplications(query);
  }

  @Get('credit-applications/:id')
  @ApiOperation({ summary: 'Xem chi tiết hồ sơ đăng ký mua chịu và hạn mức hiện tại' })
  getApplicationDetail(@Param('id', ParseUUIDPipe) id: string) {
    return this.creditService.getAdminApplicationDetail(id);
  }

  @Get('credit-accounts')
  @ApiOperation({ summary: 'Danh sách tài khoản tín dụng của Buyer' })
  listCreditAccounts(@Query() query: AdminCreditAccountQueryDto) {
    return this.creditService.listAdminCreditAccounts(query);
  }

  @Get('credit-accounts/:id')
  @ApiOperation({ summary: 'Chi tiết tài khoản tín dụng và lịch sử phiên bản chính sách' })
  getCreditAccountDetail(@Param('id', ParseUUIDPipe) id: string) {
    return this.creditService.getAdminCreditAccountDetail(id);
  }

  @Get('credit-budget')
  @ApiOperation({ summary: 'Xem ngân sách tín dụng toàn nền tảng và mức phơi nhiễm hiện tại' })
  getCreditBudget() {
    return this.creditService.getCreditBudget();
  }

}
