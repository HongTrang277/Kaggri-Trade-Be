import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../../common/decorators/current-user.decorator.js';
import { Roles } from '../../../common/decorators/roles.decorator.js';
import { UserRole } from '../../../generated/prisma/enums.js';
import type { AuthenticatedUser } from '../../auth/auth.types.js';
import {
  DebtApiErrors,
  debtActorFromUser,
  RequestId,
} from '../debt.decorator.js';
import {
  BuyerDebtQueryDto,
  CreateVendorBankAccountDto,
  PayoutQueryDto,
  ReviewExtensionRequestDto,
  SettlementQueryDto,
  SettlementRevisionDto,
  VendorCollectionQueryDto,
  VendorCustomerSummaryQueryDto,
  VendorDisputeSettlementDto,
  VendorExtensionQueryDto,
  VendorLedgerQueryDto,
  VendorPayableQueryDto,
} from '../dto/debt.dto.js';
import { DebtExtensionReportService } from '../services/debt-extension-report.service.js';
import { DebtSettlementService } from '../services/debt-settlement.service.js';

@ApiTags('Công nợ Nhà cung cấp (Vendor AP, Đối soát & Chi trả)')
@ApiBearerAuth()
@Roles(UserRole.VENDOR)
@Controller('vendor')
@DebtApiErrors()
export class VendorDebtController {
  constructor(
    private readonly reports: DebtExtensionReportService,
    private readonly settlements: DebtSettlementService,
  ) {}

  @Get('debts/summary')
  @ApiOperation({ summary: 'Tổng quan công nợ phải trả (AP) theo các bucket của Vendor' })
  getSummary(@CurrentUser() user: AuthenticatedUser) {
    return this.reports.getVendorSummary(user.id);
  }

  @Get('debts/ledger')
  @ApiOperation({ summary: 'Sổ cái công nợ AP của Vendor' })
  listLedger(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: VendorLedgerQueryDto,
  ) {
    return this.reports.listVendorLedger(user.id, query);
  }

  @Get('debts/holds')
  @ApiOperation({ summary: 'Danh sách các khoản tạm giữ (Hold) trên AP của Vendor' })
  listHolds(@CurrentUser() user: AuthenticatedUser) {
    return this.reports.listVendorHolds(user.id);
  }

  @Get('debts/payables')
  @ApiOperation({ summary: 'Danh sách các khoản phải trả (AP) của Vendor' })
  listPayables(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: VendorPayableQueryDto,
  ) {
    return this.reports.listVendorPayables(user.id, query);
  }

  @Get('debts/payables/:id')
  @ApiOperation({ summary: 'Chi tiết một khoản phải trả (AP) của Vendor' })
  getPayableDetail(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) payableId: string,
  ) {
    return this.reports.getVendorPayableDetail(user.id, payableId);
  }

  @Get('debts/receivables')
  @ApiOperation({ summary: 'Danh sách các khoản phải thu (AR) từ Buyer nợ Vendor' })
  listReceivables(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: BuyerDebtQueryDto,
  ) {
    return this.reports.listVendorReceivables(user.id, query);
  }

  @Get('debts/receivables/:id')
  @ApiOperation({ summary: 'Chi tiết một khoản phải thu (AR) của Vendor' })
  getReceivableDetail(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) receivableId: string,
  ) {
    return this.reports.getVendorReceivableDetail(user.id, receivableId);
  }

  @Get('debts/customer-summary')
  @ApiOperation({ summary: 'Tổng quan hạn mức và công nợ của một Buyer với Vendor' })
  getCustomerSummary(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: VendorCustomerSummaryQueryDto,
  ) {
    return this.reports.getVendorCustomerSummary(user.id, query.buyerId);
  }

  @Get('debts/collections')
  @ApiOperation({ summary: 'Danh sách các lô tiền thu hộ (CollectionLot) của Vendor' })
  listCollections(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: VendorCollectionQueryDto,
  ) {
    return this.reports.listVendorCollections(user.id, query);
  }

  @Get('extension-requests')
  @ApiOperation({ summary: 'Danh sách yêu cầu gia hạn công nợ gửi tới Vendor' })
  listExtensions(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: VendorExtensionQueryDto,
  ) {
    return this.reports.listVendorExtensions(user.id, query);
  }

  @Post('extension-requests/:id/approve')
  @ApiOperation({ summary: 'Vendor phê duyệt gia hạn ngày đến hạn khoản phải thu' })
  approveExtension(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReviewExtensionRequestDto,
    @RequestId() requestId: string | undefined,
  ) {
    return this.reports.reviewVendorExtension(
      user.id,
      id,
      true,
      dto,
      debtActorFromUser(user, requestId),
    );
  }

  @Post('extension-requests/:id/reject')
  @ApiOperation({ summary: 'Vendor từ chối yêu cầu gia hạn ngày đến hạn khoản phải thu' })
  rejectExtension(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReviewExtensionRequestDto,
    @RequestId() requestId: string | undefined,
  ) {
    return this.reports.reviewVendorExtension(
      user.id,
      id,
      false,
      dto,
      debtActorFromUser(user, requestId),
    );
  }

  @Get('bank-accounts')
  @ApiOperation({ summary: 'Danh sách tài khoản ngân hàng nhận chi trả (đã che số tài khoản)' })
  listBankAccounts(@CurrentUser() user: AuthenticatedUser) {
    return this.settlements.listVendorBankAccounts(user.id);
  }

  @Post('bank-accounts')
  @ApiOperation({ summary: 'Thêm tài khoản ngân hàng nhận chi trả cho Vendor (chỉ lưu bản che)' })
  createBankAccount(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateVendorBankAccountDto,
    @RequestId() requestId: string | undefined,
  ) {
    return this.settlements.createVendorBankAccount(
      user.id,
      dto,
      debtActorFromUser(user, requestId),
    );
  }

  @Get('settlements')
  @ApiOperation({ summary: 'Danh sách bảng kê đối soát của Vendor' })
  listSettlements(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: SettlementQueryDto,
  ) {
    return this.settlements.listVendorSettlements(user.id, query);
  }

  @Get('settlements/:id')
  @ApiOperation({ summary: 'Chi tiết bảng kê đối soát của Vendor' })
  getSettlementDetail(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.settlements.getVendorSettlementDetail(user.id, id);
  }

  @Post('settlements/:id/confirm')
  @ApiOperation({ summary: 'Vendor xác nhận đồng ý số liệu bảng kê đối soát' })
  confirmSettlement(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SettlementRevisionDto,
    @RequestId() requestId: string | undefined,
  ) {
    return this.settlements.vendorConfirmSettlement(
      user.id,
      id,
      dto.revision,
      debtActorFromUser(user, requestId),
    );
  }

  @Post('settlements/:id/dispute')
  @ApiOperation({ summary: 'Vendor phản hồi chênh lệch bảng kê đối soát trước khi chốt' })
  disputeSettlement(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: VendorDisputeSettlementDto,
    @RequestId() requestId: string | undefined,
  ) {
    return this.settlements.vendorDisputeSettlement(
      user.id,
      id,
      dto,
      debtActorFromUser(user, requestId),
    );
  }

  @Get('payouts')
  @ApiOperation({ summary: 'Lịch sử các lệnh chi trả (Payout) của Vendor' })
  listPayouts(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: PayoutQueryDto,
  ) {
    return this.settlements.listVendorPayouts(user.id, query);
  }
}
