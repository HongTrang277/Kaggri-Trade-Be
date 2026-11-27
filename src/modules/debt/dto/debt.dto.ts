import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsISO8601,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  NotEquals,
  ValidateNested,
} from 'class-validator';
import {
  CollectionLotStatus,
  DebtAdjustmentReasonCode,
  DebtAgreementType,
  DebtCollectionStrategy,
  DebtHoldStatus,
  DebtLedgerEntryType,
  DebtPaymentPurpose,
  DebtPaymentStatus,
  DebtRecordStatus,
  DebtResponsibility,
  DebtType,
  ExtensionRequestStatus,
  PayoutStatus,
  SettlementStatus,
} from '../../../generated/prisma/enums.js';

export class DebtPaymentAllocationItemDto {
  @ApiProperty({ format: 'uuid', description: 'ID khoản phải thu (AR)' })
  @IsUUID()
  receivableId!: string;

  @ApiProperty({ example: 1000000, minimum: 1, description: 'Số tiền phân bổ (VND nguyên > 0)' })
  @IsInt()
  @Min(1)
  amountVnd!: number;
}

export class PreviewDebtPaymentDto {
  @ApiProperty({ format: 'uuid', description: 'ID nhà cung cấp chủ nợ (creditorVendorId)' })
  @IsUUID()
  vendorId!: string;

  @ApiPropertyOptional({ maxLength: 120, description: 'Phiên bản báo giá thu nợ từ preview' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  quoteVersion?: string;

  @ApiProperty({
    enum: DebtPaymentPurpose,
    description: 'Mục đích thanh toán: RECEIPT_BALANCE (trả phần còn lại khi nhận hàng) hoặc DEBT_COLLECTION (thu nợ)',
  })
  @IsEnum(DebtPaymentPurpose)
  purpose!: DebtPaymentPurpose;

  @ApiProperty({
    enum: DebtCollectionStrategy,
    description: 'Chiến lược phân bổ: SELECTED hoặc AUTO',
  })
  @IsEnum(DebtCollectionStrategy)
  strategy!: DebtCollectionStrategy;

  @ApiProperty({ example: 2000000, minimum: 1, description: 'Tổng số tiền thanh toán (VND nguyên > 0)' })
  @IsInt()
  @Min(1)
  amountVnd!: number;

  @ApiPropertyOptional({
    type: [String],
    description: 'Danh sách ID khoản phải thu được chọn (dùng với SELECTED)',
  })
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @IsUUID(undefined, { each: true })
  receivableIds?: string[];

  @ApiPropertyOptional({
    type: [DebtPaymentAllocationItemDto],
    description: 'Chi tiết phân bổ từng khoản phải thu (dùng với SELECTED)',
  })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => DebtPaymentAllocationItemDto)
  allocations?: DebtPaymentAllocationItemDto[];
}

export class CreateDebtPaymentDto extends PreviewDebtPaymentDto {
  @ApiPropertyOptional({ enum: ['MOCK', 'PAYOS'], default: 'MOCK', description: 'Cổng thanh toán' })
  @IsOptional()
  @IsIn(['MOCK', 'PAYOS'])
  provider?: 'MOCK' | 'PAYOS';
}

export class ResolveMockDebtPaymentDto {
  @ApiProperty({
    enum: ['SUCCEEDED', 'FAILED', 'UNKNOWN', 'REVERSED'],
    description: 'Kết quả mô phỏng từ cổng thanh toán',
  })
  @IsIn(['SUCCEEDED', 'FAILED', 'UNKNOWN', 'REVERSED'])
  outcome!: 'SUCCEEDED' | 'FAILED' | 'UNKNOWN' | 'REVERSED';

  @ApiPropertyOptional({ description: 'Lý do (tùy chọn)', maxLength: 1000 })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  reason?: string;
}

export class CreateExtensionRequestDto {
  @ApiProperty({ example: '2026-12-15T16:59:59.000Z', description: 'Ngày đến hạn đề xuất (ISO 8601)' })
  @IsISO8601()
  requestedDueAt!: string;

  @ApiProperty({ minLength: 1, maxLength: 1000, description: 'Lý do xin gia hạn' })
  @IsString()
  @IsNotEmpty()
  @MinLength(1)
  @MaxLength(1000)
  reason!: string;

  @ApiProperty({ minimum: 0, description: 'Phiên bản hiện tại của khoản phải thu (optimistic lock)' })
  @IsInt()
  @Min(0)
  version!: number;
}

export class ReviewExtensionRequestDto {
  @ApiProperty({ minimum: 0, description: 'Phiên bản hiện tại của yêu cầu gia hạn' })
  @IsInt()
  @Min(0)
  version!: number;

  @ApiProperty({ minLength: 1, maxLength: 1000, description: 'Lý do phê duyệt hoặc từ chối' })
  @IsString()
  @IsNotEmpty()
  @MinLength(1)
  @MaxLength(1000)
  reason!: string;

  @ApiPropertyOptional({ example: '2026-12-15T16:59:59.000Z', description: 'Ngày đến hạn mới do Admin chốt (nếu duyệt)' })
  @IsOptional()
  @IsISO8601()
  newDueAt?: string;
}

export class CreateDebtHoldDto {
  @ApiPropertyOptional({ format: 'uuid', description: 'ID khoản phải trả Vendor (SP/AP) đã thu tiền' })
  @IsOptional()
  @IsUUID()
  payableId?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'ID khoản phải thu (AR) nếu tranh chấp trên công nợ chưa thu' })
  @IsOptional()
  @IsUUID()
  receivableId?: string;

  @ApiProperty({ description: 'Mã hồ sơ tranh chấp / khiếu nại', maxLength: 120 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  disputeId!: string;

  @ApiProperty({ minimum: 1, description: 'Số tiền tạm giữ (VND nguyên > 0)' })
  @IsInt()
  @Min(1)
  heldAmountVnd!: number;

  @ApiProperty({ minLength: 1, maxLength: 1000, description: 'Lý do tạm giữ' })
  @IsString()
  @IsNotEmpty()
  @MinLength(1)
  @MaxLength(1000)
  reason!: string;
}

export class CreateDebtAdjustmentDto {
  @ApiProperty({ enum: DebtType, description: 'Loại nghĩa vụ: AR hoặc AP' })
  @IsEnum(DebtType)
  obligationType!: DebtType;

  @ApiProperty({ format: 'uuid', description: 'ID của Receivable (AR) hoặc Payable (AP)' })
  @IsUUID()
  obligationId!: string;

  @ApiProperty({ description: 'Mã quyết định/biên bản làm căn cứ điều chỉnh', maxLength: 120 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  decisionRef!: string;

  @ApiProperty({ enum: DebtAdjustmentReasonCode, description: 'Mã lý do điều chỉnh' })
  @IsEnum(DebtAdjustmentReasonCode)
  reasonCode!: DebtAdjustmentReasonCode;

  @ApiProperty({ enum: DebtResponsibility, description: 'Bên chịu trách nhiệm' })
  @IsEnum(DebtResponsibility)
  responsibility!: DebtResponsibility;

  @ApiProperty({ description: 'Số tiền điều chỉnh có dấu (VND nguyên khác 0)' })
  @IsInt()
  @NotEquals(0)
  signedAmountVnd!: number;

  @ApiProperty({ minLength: 1, maxLength: 1000, description: 'Diễn giải chi tiết' })
  @IsString()
  @IsNotEmpty()
  @MinLength(1)
  @MaxLength(1000)
  reason!: string;

  @ApiProperty({ minimum: 0, description: 'Phiên bản hiện tại của nghĩa vụ' })
  @IsInt()
  @Min(0)
  version!: number;

  @ApiPropertyOptional({ format: 'uuid', description: 'ID khoản tạm giữ cần xử lý kèm (nếu có)' })
  @IsOptional()
  @IsUUID()
  holdId?: string;

  @ApiPropertyOptional({ description: 'Tạo yêu cầu hoàn tiền nếu đã thu dư (mặc định true)' })
  @IsOptional()
  @IsBoolean()
  createRefundIfOverpaid?: boolean;
}

export class CreateSettlementDto {
  @ApiProperty({ format: 'uuid', description: 'ID hồ sơ nhà cung cấp (VendorProfile)' })
  @IsUUID()
  vendorId!: string;

  @ApiProperty({ example: '2026-11-01', description: 'Ngày bắt đầu kỳ đối soát (YYYY-MM-DD)' })
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'periodStart phải có định dạng YYYY-MM-DD' })
  periodStart!: string;

  @ApiProperty({ example: '2026-11-30', description: 'Ngày kết thúc kỳ đối soát (YYYY-MM-DD)' })
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'periodEnd phải có định dạng YYYY-MM-DD' })
  periodEnd!: string;
}

export class SettlementRevisionDto {
  @ApiProperty({ minimum: 1, description: 'Số revision hiện tại của bảng kê' })
  @IsInt()
  @Min(1)
  revision!: number;
}

export class VendorDisputeSettlementDto {
  @ApiProperty({ minimum: 1, description: 'Số revision hiện tại của bảng kê' })
  @IsInt()
  @Min(1)
  revision!: number;

  @ApiProperty({ minLength: 1, maxLength: 1000, description: 'Lý do phản hồi/khiếu nại chênh lệch' })
  @IsString()
  @IsNotEmpty()
  @MinLength(1)
  @MaxLength(1000)
  reason!: string;

  @ApiPropertyOptional({ type: [String], description: 'Danh sách ID dòng bảng kê có chênh lệch' })
  @IsOptional()
  @IsArray()
  @IsUUID(undefined, { each: true })
  itemIds?: string[];
}

export class InitiatePayoutDto {
  @ApiProperty({ minimum: 1, description: 'Số revision của bảng kê đã chốt' })
  @IsInt()
  @Min(1)
  revision!: number;

  @ApiPropertyOptional({ minimum: 1, description: 'Số tiền chi trả (nếu chi một phần); bỏ trống để chi tối đa khả dụng' })
  @IsOptional()
  @IsInt()
  @Min(1)
  amountVnd?: number;

  @ApiPropertyOptional({ format: 'uuid', description: 'ID tài khoản ngân hàng Vendor (bỏ trống dùng mặc định)' })
  @IsOptional()
  @IsUUID()
  bankAccountId?: string;
}

export class ReconcilePayoutDto {
  @ApiProperty({ minimum: 0, description: 'Phiên bản hiện tại của lệnh chi' })
  @IsInt()
  @Min(0)
  version!: number;

  @ApiProperty({
    enum: ['SUCCEEDED', 'FAILED', 'REVERSED'],
    description: 'Kết quả đối soát xác nhận từ kênh chi trả',
  })
  @IsIn(['SUCCEEDED', 'FAILED', 'REVERSED'])
  outcome!: 'SUCCEEDED' | 'FAILED' | 'REVERSED';

  @ApiProperty({ minLength: 1, maxLength: 1000, description: 'Lý do và bằng chứng đối soát' })
  @IsString()
  @IsNotEmpty()
  @MinLength(1)
  @MaxLength(1000)
  reason!: string;

  @ApiPropertyOptional({ maxLength: 150, description: 'Mã tham chiếu giao dịch ngân hàng/PSP' })
  @IsOptional()
  @IsString()
  @MaxLength(150)
  externalReference?: string;
}

export class ResolveMockPayoutDto {
  @ApiProperty({ minimum: 0, description: 'Phiên bản hiện tại của lệnh chi' })
  @IsInt()
  @Min(0)
  version!: number;

  @ApiProperty({
    enum: ['SUCCEEDED', 'FAILED', 'UNKNOWN', 'REVERSED'],
    description: 'Kết quả mô phỏng từ ngân hàng/kênh chi trả',
  })
  @IsIn(['SUCCEEDED', 'FAILED', 'UNKNOWN', 'REVERSED'])
  outcome!: 'SUCCEEDED' | 'FAILED' | 'UNKNOWN' | 'REVERSED';

  @ApiPropertyOptional({ maxLength: 1000, description: 'Lý do mô phỏng' })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  reason?: string;

  @ApiPropertyOptional({ maxLength: 150, description: 'Mã tham chiếu giao dịch ngân hàng/PSP' })
  @IsOptional()
  @IsString()
  @MaxLength(150)
  externalReference?: string;
}

export class CreateDebtAgreementDto {
  @ApiProperty({ minimum: 1, description: 'Số revision hiện tại của bảng kê' })
  @IsInt()
  @Min(1)
  revision!: number;

  @ApiProperty({ enum: DebtAgreementType, description: 'Loại biên bản: G3_A, G3_B, G3_C' })
  @IsEnum(DebtAgreementType)
  type!: DebtAgreementType;

  @ApiProperty({ minLength: 1, maxLength: 1000, description: 'Lý do lập biên bản G3' })
  @IsString()
  @IsNotEmpty()
  @MinLength(1)
  @MaxLength(1000)
  reason!: string;
}

export class CreateVendorBankAccountDto {
  @ApiProperty({ maxLength: 120, example: 'Vietcombank' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  bankName!: string;

  @ApiProperty({ maxLength: 150, example: 'CONG TY TNHH NONG SAN A' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  accountHolder!: string;

  @ApiProperty({ minLength: 4, maxLength: 32, example: '0123456789' })
  @IsString()
  @IsNotEmpty()
  @MinLength(4)
  @MaxLength(32)
  @Matches(/^[A-Za-z0-9-]+$/, { message: 'Số tài khoản chỉ chứa chữ, số và dấu gạch ngang' })
  accountNumber!: string;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  isDefault?: boolean;
}

export class DebtPaginationQueryDto {
  @ApiPropertyOptional({ default: 1, minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({ default: 20, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @ApiPropertyOptional({ default: 20, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize?: number;
}

export class BuyerDebtQueryDto extends DebtPaginationQueryDto {
  @ApiPropertyOptional({ enum: ['NOT_DUE', 'DUE_TODAY', 'OVERDUE', 'SETTLED'] })
  @IsOptional()
  @IsIn(['NOT_DUE', 'DUE_TODAY', 'OVERDUE', 'SETTLED'])
  dueStatus?: 'NOT_DUE' | 'DUE_TODAY' | 'OVERDUE' | 'SETTLED';

  @ApiPropertyOptional({ enum: ['UNPAID', 'PARTIALLY_PAID', 'PAID', 'VOIDED'] })
  @IsOptional()
  @IsIn(['UNPAID', 'PARTIALLY_PAID', 'PAID', 'VOIDED'])
  paymentStatus?: 'UNPAID' | 'PARTIALLY_PAID' | 'PAID' | 'VOIDED';

  @ApiPropertyOptional({ enum: DebtRecordStatus })
  @IsOptional()
  @IsEnum(DebtRecordStatus)
  status?: DebtRecordStatus;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  vendorOrderId?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'Lọc theo nhà cung cấp chủ nợ (creditorVendorId)' })
  @IsOptional()
  @IsUUID()
  vendorId?: string;
}

export class BuyerDebtPaymentQueryDto extends DebtPaginationQueryDto {
  @ApiPropertyOptional({ enum: DebtPaymentStatus })
  @IsOptional()
  @IsEnum(DebtPaymentStatus)
  status?: DebtPaymentStatus;
}

export class DebtStatementQueryDto {
  @ApiPropertyOptional({ description: 'Từ ngày (ISO 8601 hoặc YYYY-MM-DD)' })
  @IsOptional()
  @IsString()
  from?: string;

  @ApiPropertyOptional({ description: 'Đến ngày (ISO 8601 hoặc YYYY-MM-DD)' })
  @IsOptional()
  @IsString()
  to?: string;

  @ApiPropertyOptional({ enum: ['json', 'csv'], default: 'json' })
  @IsOptional()
  @IsIn(['json', 'csv'])
  format?: 'json' | 'csv' = 'json';
}

export class VendorLedgerQueryDto extends DebtPaginationQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  from?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  to?: string;

  @ApiPropertyOptional({ enum: DebtLedgerEntryType })
  @IsOptional()
  @IsEnum(DebtLedgerEntryType)
  type?: DebtLedgerEntryType;
}

export class VendorPayableQueryDto extends DebtPaginationQueryDto {
  @ApiPropertyOptional({ enum: ['OPEN', 'HELD', 'FINALIZED_UNPAID', 'PARTIALLY_PAID', 'PAID'] })
  @IsOptional()
  @IsIn(['OPEN', 'HELD', 'FINALIZED_UNPAID', 'PARTIALLY_PAID', 'PAID'])
  status?: 'OPEN' | 'HELD' | 'FINALIZED_UNPAID' | 'PARTIALLY_PAID' | 'PAID';

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  from?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  to?: string;
}

export class SettlementQueryDto extends DebtPaginationQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  vendorId?: string;

  @ApiPropertyOptional({ enum: SettlementStatus })
  @IsOptional()
  @IsEnum(SettlementStatus)
  status?: SettlementStatus;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  from?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  to?: string;
}

export class PayoutQueryDto extends DebtPaginationQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  vendorId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  settlementId?: string;

  @ApiPropertyOptional({ enum: PayoutStatus })
  @IsOptional()
  @IsEnum(PayoutStatus)
  status?: PayoutStatus;
}

export class AdminSummaryQueryDto {
  @ApiPropertyOptional({ description: 'Thời điểm tổng hợp (ISO 8601)' })
  @IsOptional()
  @IsISO8601()
  asOf?: string;
}

export class AdminAgingQueryDto {
  @ApiProperty({
    enum: ['AR', 'AP', 'VENDOR_AR', 'SETTLEMENT_PAYABLE'],
    description: 'VENDOR_AR | SETTLEMENT_PAYABLE (hoặc AR | AP)',
  })
  @IsIn(['AR', 'AP', 'VENDOR_AR', 'SETTLEMENT_PAYABLE'])
  type!: 'AR' | 'AP' | 'VENDOR_AR' | 'SETTLEMENT_PAYABLE';

  @ApiPropertyOptional({ description: 'Thời điểm tính tuổi nợ (ISO 8601)' })
  @IsOptional()
  @IsISO8601()
  asOf?: string;
}

export class AdminReceivableQueryDto extends BuyerDebtQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  buyerId?: string;
}

export class AdminPayableQueryDto extends VendorPayableQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  vendorId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  vendorOrderId?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'Lọc theo nhà cung cấp chủ nợ (creditorVendorId)' })
  @IsOptional()
  @IsUUID()
  vendorId?: string;
}

export class AdminExportDebtQueryDto {
  @ApiProperty({ enum: DebtType, description: 'AR hoặc AP' })
  @IsEnum(DebtType)
  type!: DebtType;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  from?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  to?: string;

  @ApiPropertyOptional({ enum: ['csv', 'json'], default: 'csv' })
  @IsOptional()
  @IsIn(['csv', 'json'])
  format?: 'csv' | 'json' = 'csv';
}

export class AdminExtensionQueryDto extends DebtPaginationQueryDto {
  @ApiPropertyOptional({ enum: ExtensionRequestStatus })
  @IsOptional()
  @IsEnum(ExtensionRequestStatus)
  status?: ExtensionRequestStatus;
}

export class AdminHoldQueryDto extends DebtPaginationQueryDto {
  @ApiPropertyOptional({ enum: DebtHoldStatus })
  @IsOptional()
  @IsEnum(DebtHoldStatus)
  status?: DebtHoldStatus;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  vendorId?: string;
}

export class VendorCollectionQueryDto extends DebtPaginationQueryDto {
  @ApiPropertyOptional({ enum: CollectionLotStatus })
  @IsOptional()
  @IsEnum(CollectionLotStatus)
  status?: CollectionLotStatus;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  vendorOrderId?: string;
}

export class VendorExtensionQueryDto extends DebtPaginationQueryDto {
  @ApiPropertyOptional({ enum: ExtensionRequestStatus })
  @IsOptional()
  @IsEnum(ExtensionRequestStatus)
  status?: ExtensionRequestStatus;
}

export class VendorCustomerSummaryQueryDto {
  @ApiProperty({ format: 'uuid', description: 'ID Buyer cần xem tổng quan công nợ với Vendor' })
  @IsUUID()
  buyerId!: string;
}
