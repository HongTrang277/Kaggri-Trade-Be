import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
  StreamableFile,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { CurrentUser } from '../../../common/decorators/current-user.decorator.js';
import { Roles } from '../../../common/decorators/roles.decorator.js';
import { UserRole } from '../../../generated/prisma/enums.js';
import type { AuthenticatedUser } from '../../auth/auth.types.js';
import {
  ApiDebtIdempotencyKey,
  DebtApiErrors,
  debtActorFromUser,
  RequestId,
} from '../debt.decorator.js';
import {
  AdminAgingQueryDto,
  AdminExportDebtQueryDto,
  AdminExtensionQueryDto,
  AdminHoldQueryDto,
  AdminPayableQueryDto,
  AdminReceivableQueryDto,
  AdminSummaryQueryDto,
  CreateDebtAdjustmentDto,
  CreateDebtAgreementDto,
  CreateDebtHoldDto,
  CreateSettlementDto,
  InitiatePayoutDto,
  PayoutQueryDto,
  ReconcilePayoutDto,
  SettlementQueryDto,
  SettlementRevisionDto,
} from '../dto/debt.dto.js';
import { DebtExtensionReportService } from '../services/debt-extension-report.service.js';
import { DebtHoldAdjustmentService } from '../services/debt-hold-adjustment.service.js';
import { DebtAgreementSigningService } from '../services/debt-agreement-signing.service.js';
import { DebtSettlementService } from '../services/debt-settlement.service.js';

@ApiTags('Quản trị Công nợ, Đối soát & Chi trả (Admin)')
@ApiBearerAuth()
@Roles(UserRole.ADMIN)
@Controller('admin')
@DebtApiErrors()
export class AdminDebtController {
  constructor(
    private readonly reports: DebtExtensionReportService,
    private readonly holdAdjustment: DebtHoldAdjustmentService,
    private readonly settlements: DebtSettlementService,
    private readonly agreements: DebtAgreementSigningService,
  ) {}

  @Get('debts/summary')
  @ApiOperation({ summary: 'Tổng hợp AR/AP toàn nền tảng, dư địa ngân sách tín dụng và dự báo dòng tiền' })
  getSummary(@Query() query: AdminSummaryQueryDto) {
    return this.reports.getAdminSummary(query.asOf);
  }

  @Get('debts/aging')
  @ApiOperation({ summary: 'Báo cáo tuổi nợ 6 nhóm (AR hoặc AP)' })
  getAging(@Query() query: AdminAgingQueryDto) {
    return this.reports.getAdminAging(query.type, query.asOf);
  }

  @Get('debts/receivables')
  @ApiOperation({ summary: 'Danh sách khoản phải thu (AR) toàn nền tảng' })
  listReceivables(@Query() query: AdminReceivableQueryDto) {
    return this.reports.listAdminReceivables(query);
  }

  @Get('debts/receivables/:id')
  @ApiOperation({ summary: 'Chi tiết một khoản phải thu (AR) kèm lịch sử sổ cái' })
  getReceivableDetail(@Param('id', ParseUUIDPipe) id: string) {
    return this.reports.getAdminReceivableDetail(id);
  }

  @Get('debts/payables')
  @ApiOperation({ summary: 'Danh sách khoản phải trả Vendor (AP) toàn nền tảng' })
  listPayables(@Query() query: AdminPayableQueryDto) {
    return this.reports.listAdminPayables(query);
  }

  @Get('debts/payables/:id')
  @ApiOperation({ summary: 'Chi tiết một khoản phải trả Vendor (AP) kèm bucket và sổ cái' })
  getPayableDetail(@Param('id', ParseUUIDPipe) id: string) {
    return this.reports.getAdminPayableDetail(id);
  }

  @Get('debts/export')
  @ApiOperation({ summary: 'Xuất báo cáo AR/AP dạng CSV an toàn hoặc JSON' })
  async exportDebts(
    @Query() query: AdminExportDebtQueryDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.reports.exportDebts(
      query.type,
      query.from,
      query.to,
      query.format ?? 'csv',
    );
    if (result.format === 'csv') {
      res.setHeader('Content-Type', result.contentType);
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${result.filename}"`,
      );
      return new StreamableFile(Buffer.from(result.csv, 'utf8'));
    }
    return result;
  }

  @Get('debts/holds')
  @ApiOperation({ summary: 'Danh sách các khoản tạm giữ AP (phục vụ xử lý khiếu nại)' })
  listHolds(@Query() query: AdminHoldQueryDto) {
    return this.reports.listAdminHolds(query);
  }

  @Post('debts/holds')
  @ApiOperation({ summary: 'Tạo khoản tạm giữ AP cho tranh chấp (không làm giảm tổng nghĩa vụ)' })
  createHold(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateDebtHoldDto,
    @RequestId() requestId: string | undefined,
  ) {
    return this.holdAdjustment.createHold(
      user.id,
      dto,
      debtActorFromUser(user, requestId),
    );
  }

  @Post('debt-adjustments')
  @ApiOperation({ summary: 'Áp dụng điều chỉnh công nợ AR/AP có căn cứ decisionRef' })
  applyAdjustment(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateDebtAdjustmentDto,
    @RequestId() requestId: string | undefined,
  ) {
    return this.holdAdjustment.applyAdjustment(
      user.id,
      dto,
      debtActorFromUser(user, requestId),
    );
  }

  @Get('extension-requests')
  @ApiOperation({ summary: 'Danh sách yêu cầu gia hạn công nợ của Buyer (chỉ đọc giám sát)' })
  listExtensions(@Query() query: AdminExtensionQueryDto) {
    return this.reports.listAdminExtensions(query);
  }

  @Get('settlements')
  @ApiOperation({ summary: 'Danh sách bảng kê đối soát Vendor' })
  listSettlements(@Query() query: SettlementQueryDto) {
    return this.settlements.listAdminSettlements(query);
  }

  @Post('settlements')
  @ApiOperation({ summary: 'Tạo kỳ bảng kê đối soát mới ở trạng thái DRAFT' })
  createSettlement(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateSettlementDto,
    @RequestId() requestId: string | undefined,
  ) {
    return this.settlements.createSettlement(
      user.id,
      dto,
      debtActorFromUser(user, requestId),
    );
  }

  @Get('settlements/:id')
  @ApiOperation({ summary: 'Chi tiết bảng kê đối soát Vendor' })
  getSettlementDetail(@Param('id', ParseUUIDPipe) id: string) {
    return this.settlements.getAdminSettlementDetail(id);
  }

  @Post('settlements/:id/calculate')
  @ApiOperation({ summary: 'Tổng hợp AP khả dụng vào bảng kê và chuyển sang UNDER_REVIEW' })
  calculateSettlement(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SettlementRevisionDto,
    @RequestId() requestId: string | undefined,
  ) {
    return this.settlements.calculateSettlement(
      user.id,
      id,
      dto.revision,
      debtActorFromUser(user, requestId),
    );
  }

  @Post('settlements/:id/finalize')
  @ApiOperation({ summary: 'Chốt bất biến bảng kê đối soát (FINALIZED) và khóa AP sang FINALIZED_UNPAID' })
  finalizeSettlement(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SettlementRevisionDto,
    @RequestId() requestId: string | undefined,
  ) {
    return this.settlements.finalizeSettlement(
      user.id,
      id,
      dto.revision,
      debtActorFromUser(user, requestId),
    );
  }

  @Post('settlements/:id/payout')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({ summary: 'Lập lệnh chi trả sandbox cho bảng kê đã FINALIZED' })
  @ApiDebtIdempotencyKey('Khóa chống chi trùng cho lệnh payout')
  initiatePayout(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() dto: InitiatePayoutDto,
    @RequestId() requestId: string | undefined,
  ) {
    return this.settlements.initiatePayout(
      user.id,
      id,
      idempotencyKey,
      dto,
      debtActorFromUser(user, requestId),
    );
  }

  @Post('settlements/:id/agreement')
  @ApiOperation({ summary: 'Tạo biên bản thỏa thuận công nợ G3 (G3_A / G3_B / G3_C)' })
  createAgreement(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateDebtAgreementDto,
    @RequestId() requestId: string | undefined,
  ) {
    return this.agreements.create(
      user.id,
      id,
      dto,
      debtActorFromUser(user, requestId),
    );
  }

  @Get('payouts')
  @ApiOperation({ summary: 'Danh sách các lệnh chi trả Vendor' })
  listPayouts(@Query() query: PayoutQueryDto) {
    return this.settlements.listAdminPayouts(query);
  }

  @Get('payouts/:id')
  @ApiOperation({ summary: 'Chi tiết một lệnh chi trả Vendor' })
  getPayoutDetail(@Param('id', ParseUUIDPipe) id: string) {
    return this.settlements.getAdminPayoutDetail(id);
  }

  @Post('payouts/:id/reconcile')
  @ApiOperation({ summary: 'Đối soát / xác nhận kết quả lệnh chi trả Vendor' })
  reconcilePayout(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReconcilePayoutDto,
    @RequestId() requestId: string | undefined,
  ) {
    return this.settlements.reconcileOrResolvePayout(
      user.id,
      id,
      dto.outcome,
      dto.reason,
      dto.externalReference,
      dto.version,
      debtActorFromUser(user, requestId),
    );
  }
}
