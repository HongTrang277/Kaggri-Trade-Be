import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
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
  UpdateCreditBudgetDto,
} from '../dto/credit.dto.js';

@ApiTags('Quản trị Tín dụng & Ngân sách')
@ApiBearerAuth()
@Roles(UserRole.ADMIN)
@Controller('admin')
export class AdminCreditController {
  constructor(private readonly creditService: CreditService) {}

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

  @Post('credit-applications/:id/approve')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Phê duyệt hồ sơ đăng ký và ban hành phiên bản chính sách tín dụng' })
  approveApplication(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ApproveCreditApplicationDto,
  ) {
    return this.creditService.approveApplication(user.id, id, dto);
  }

  @Post('credit-applications/:id/reject')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Từ chối hồ sơ đăng ký mua chịu (yêu cầu lý do)' })
  rejectApplication(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RejectCreditApplicationDto,
  ) {
    return this.creditService.rejectApplication(user.id, id, dto);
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

  @Patch('credit-accounts/:id')
  @ApiOperation({ summary: 'Đình chỉ, khôi phục hoặc ban hành chính sách mới cho tài khoản tín dụng' })
  updateCreditAccount(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateCreditAccountDto,
  ) {
    return this.creditService.updateAdminCreditAccount(user.id, id, dto);
  }

  @Get('credit-budget')
  @ApiOperation({ summary: 'Xem ngân sách tín dụng toàn nền tảng và mức phơi nhiễm hiện tại' })
  getCreditBudget() {
    return this.creditService.getCreditBudget();
  }

  @Patch('credit-budget')
  @ApiOperation({ summary: 'Cập nhật giới hạn ngân sách tín dụng toàn nền tảng' })
  updateCreditBudget(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: UpdateCreditBudgetDto,
  ) {
    return this.creditService.updateCreditBudget(user.id, dto);
  }
}
