import {
  Body,
  Controller,
  Get,
  Headers,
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
import { AppException } from '../../../common/errors/app.exception.js';
import { ErrorCode } from '../../../common/errors/error-code.js';
import { DebtPaymentStatus, PaymentProviderCode, UserRole } from '../../../generated/prisma/enums.js';
import type { AuthenticatedUser } from '../../auth/auth.types.js';
import { isMockPaymentEnabled } from '../../payments/mock-payment.config.js';
import { PayosService } from '../../payments/services/payos.service.js';
import {
  ApiDebtIdempotencyKey,
  DebtApiErrors,
  debtActorFromUser,
  RequestId,
} from '../debt.decorator.js';
import {
  BuyerDebtPaymentQueryDto,
  BuyerDebtQueryDto,
  CreateDebtPaymentDto,
  CreateExtensionRequestDto,
  DebtStatementQueryDto,
  PreviewDebtPaymentDto,
} from '../dto/debt.dto.js';
import { DebtCollectionService } from '../services/debt-collection.service.js';
import { DebtExtensionReportService } from '../services/debt-extension-report.service.js';

@ApiTags('Công nợ Người mua (Buyer AR & Thanh toán nợ)')
@ApiBearerAuth()
@Roles(UserRole.BUYER)
@Controller('buyer')
@DebtApiErrors()
export class BuyerDebtController {
  constructor(
    private readonly collection: DebtCollectionService,
    private readonly reports: DebtExtensionReportService,
    private readonly payos: PayosService,
  ) {}

  @Get('debts/summary')
  @ApiOperation({ summary: 'Tổng quan hạn mức tín dụng và công nợ phải thu của Người mua' })
  getSummary(@CurrentUser() user: AuthenticatedUser) {
    return this.collection.getBuyerDebtsSummary(user.id);
  }

  @Get('debts')
  @ApiOperation({ summary: 'Danh sách các khoản phải thu (AR) của Người mua' })
  listDebts(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: BuyerDebtQueryDto,
  ) {
    return this.collection.listBuyerDebts(user.id, query);
  }

  @Get('debts/:id')
  @ApiOperation({ summary: 'Chi tiết một khoản phải thu (AR) của Người mua' })
  getDebtDetail(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.collection.getBuyerDebtDetail(user.id, id);
  }

  @Post('debt-payments/preview')
  @ApiOperation({ summary: 'Xem trước phân bổ thanh toán công nợ (SELECTED hoặc AUTO)' })
  previewPayment(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: PreviewDebtPaymentDto,
  ) {
    return this.collection.previewCollection(user.id, dto).then((plan) => ({
      ...plan,
      mockEnabled: isMockPaymentEnabled(process.env),
      payosEnabled: this.payos.isConfigured(),
    }));
  }

  @Post('debt-payments')
  @ApiOperation({
    summary: 'Tạo phiên thanh toán công nợ / phần còn lại khi nhận hàng',
    description:
      'Hỗ trợ purpose=RECEIPT_BALANCE (trả phần còn lại khi nghiệm thu đơn DEPOSIT_ON_RECEIPT) và DEBT_COLLECTION.',
  })
  @ApiDebtIdempotencyKey('Khóa chống tạo trùng phiên thu nợ')
  createPayment(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() dto: CreateDebtPaymentDto,
    @RequestId() requestId: string | undefined,
  ) {
    if (!dto.quoteVersion) {
      throw new AppException(ErrorCode.VALIDATION_ERROR, 'Cần xem trước phân bổ trước khi tạo giao dịch', HttpStatus.UNPROCESSABLE_ENTITY);
    }
    if (dto.provider !== 'PAYOS' && !isMockPaymentEnabled(process.env)) {
      throw new AppException(ErrorCode.MOCK_PAYMENT_DISABLED, 'Thanh toán kiểm thử đang tắt', HttpStatus.FORBIDDEN);
    }
    if (dto.provider === 'PAYOS' && !this.payos.isConfigured()) {
      throw new AppException(ErrorCode.PROVIDER_UNAVAILABLE, 'Cổng PayOS chưa được cấu hình', HttpStatus.SERVICE_UNAVAILABLE);
    }
    return this.collection.createDebtPayment(
      user.id,
      idempotencyKey,
      dto,
      debtActorFromUser(user, requestId),
    );
  }

  @Get('debt-payments')
  @ApiOperation({ summary: 'Danh sách các giao dịch thanh toán công nợ của Người mua' })
  listPayments(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: BuyerDebtPaymentQueryDto,
  ) {
    return this.collection.listBuyerDebtPayments(user.id, query);
  }

  @Get('debt-payments/:id')
  @ApiOperation({ summary: 'Chi tiết một giao dịch thanh toán công nợ' })
  async getPaymentDetail(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    const payment = await this.collection.getBuyerDebtPaymentDetail(user.id, id);
    if (payment.provider === PaymentProviderCode.PAYOS &&
      (payment.status === DebtPaymentStatus.PENDING || payment.status === DebtPaymentStatus.UNKNOWN) &&
      await this.payos.reconcileDebtPayment(payment.id, payment.providerReference)) {
      return this.collection.getBuyerDebtPaymentDetail(user.id, id);
    }
    return payment;
  }

  @Post('debts/:id/extension-requests')
  @ApiOperation({ summary: 'Gửi yêu cầu gia hạn ngày đến hạn khoản phải thu' })
  requestExtension(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) receivableId: string,
    @Body() dto: CreateExtensionRequestDto,
    @RequestId() requestId: string | undefined,
  ) {
    return this.reports.requestExtension(
      user.id,
      receivableId,
      dto,
      debtActorFromUser(user, requestId),
    );
  }

  @Get('extension-requests')
  @ApiOperation({ summary: 'Lịch sử yêu cầu gia hạn công nợ của Người mua' })
  listExtensions(@CurrentUser() user: AuthenticatedUser) {
    return this.reports.listBuyerExtensions(user.id);
  }

  @Get('debt-statements')
  @ApiOperation({ summary: 'Sao kê công nợ theo sổ cái (JSON hoặc CSV)' })
  async getStatement(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: DebtStatementQueryDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.reports.getBuyerStatement(
      user.id,
      query.from,
      query.to,
      query.format ?? 'json',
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
}
