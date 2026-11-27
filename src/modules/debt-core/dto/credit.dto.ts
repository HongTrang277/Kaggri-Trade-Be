import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  Equals,
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsISO8601,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import {
  CreditAccountStatus,
  CreditApplicationStatus,
  DebtPaymentMode,
  PaymentPolicyInheritanceMode,
} from '../../../generated/prisma/enums.js';

export type CreditAccountAction = 'SUSPEND' | 'REACTIVATE' | 'NEW_POLICY';

export class CreateCreditApplicationDto {
  @ApiProperty({ description: 'ID nhà cung cấp (VendorProfile) mà người mua xin cấp hạn mức' })
  @IsUUID()
  vendorId!: string;

  @ApiProperty({ description: 'Hạn mức tín dụng đề nghị (VND)', example: 50000000, minimum: 1 })
  @IsInt()
  @Min(1)
  requestedLimitVnd!: number;

  @ApiProperty({ description: 'Mục đích sử dụng hạn mức mua chịu', maxLength: 1000 })
  @IsString()
  @IsNotEmpty()
  @MinLength(1)
  @MaxLength(1000)
  purpose!: string;

  @ApiProperty({ description: 'Mã tham chiếu hồ sơ xác minh doanh nghiệp / cá nhân', maxLength: 200 })
  @IsString()
  @IsNotEmpty()
  @MinLength(1)
  @MaxLength(200)
  verificationRef!: string;
}

export class AcceptCreditPolicyDto {
  @ApiProperty({ description: 'ID nhà cung cấp (VendorProfile) của tài khoản tín dụng' })
  @IsUUID()
  vendorId!: string;

  @ApiProperty({ description: 'ID phiên bản chính sách tín dụng cần chấp nhận' })
  @IsUUID()
  policyVersionId!: string;

  @ApiProperty({ description: 'Phiên bản lạc quan hiện tại của CreditAccount', minimum: 0 })
  @IsInt()
  @Min(0)
  version!: number;

  @ApiProperty({ description: 'Xác nhận chấp nhận điều khoản chính sách (phải là true)', example: true })
  @IsBoolean()
  @Equals(true, { message: 'Bạn phải xác nhận đồng ý điều khoản chính sách (accepted = true)' })
  accepted!: boolean;
}

export class ApproveCreditApplicationDto {
  @ApiProperty({ description: 'Phiên bản lạc quan hiện tại của hồ sơ đăng ký', minimum: 0 })
  @IsInt()
  @Min(0)
  version!: number;

  @ApiProperty({ description: 'Hạn mức tín dụng phê duyệt (VND)', example: 50000000, minimum: 1 })
  @IsInt()
  @Min(1)
  creditLimitVnd!: number;

  @ApiProperty({ description: 'Tỷ lệ trả trước tối thiểu cho PARTIAL_CREDIT (0..10000 bps)', example: 2000 })
  @IsInt()
  @Min(0)
  @Max(10000)
  minUpfrontBps!: number;

  @ApiProperty({ description: 'Cho phép hình thức đặt cọc khi nhận hàng (DEPOSIT_ON_RECEIPT)' })
  @IsBoolean()
  depositOnReceiptAllowed!: boolean;

  @ApiProperty({ description: 'Tỷ lệ đặt cọc tối thiểu cho DEPOSIT_ON_RECEIPT (0..10000 bps)', example: 3000 })
  @IsInt()
  @Min(0)
  @Max(10000)
  minReceiptDepositBps!: number;

  @ApiProperty({ description: 'Cho phép mua chịu một phần (PARTIAL_CREDIT)' })
  @IsBoolean()
  partialCreditAllowed!: boolean;

  @ApiProperty({ description: 'Cho phép mua chịu toàn bộ tiền hàng (FULL_CREDIT)' })
  @IsBoolean()
  fullCreditAllowed!: boolean;

  @ApiProperty({ description: 'Số ngày kỳ hạn thanh toán kể từ ngày nghiệm thu', example: 30, minimum: 0 })
  @IsInt()
  @Min(0)
  termDays!: number;

  @ApiProperty({ description: 'Thời điểm bắt đầu hiệu lực chính sách (ISO 8601)' })
  @IsISO8601()
  effectiveFrom!: string;

  @ApiPropertyOptional({ description: 'Thời điểm hết hiệu lực chính sách (ISO 8601)' })
  @IsOptional()
  @IsISO8601()
  effectiveTo?: string;

  @ApiProperty({ description: 'Chặn mua chịu mới khi có khoản nợ quá hạn' })
  @IsBoolean()
  overdueBlock!: boolean;

  @ApiProperty({ description: 'Thời gian ân hạn quá hạn tính bằng phút', example: 0, minimum: 0 })
  @IsInt()
  @Min(0)
  graceMinutes!: number;

  @ApiPropertyOptional({ description: 'Ghi chú / lý do phê duyệt', maxLength: 1000 })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  reason?: string;
}

export class RejectCreditApplicationDto {
  @ApiProperty({ description: 'Phiên bản lạc quan hiện tại của hồ sơ đăng ký', minimum: 0 })
  @IsInt()
  @Min(0)
  version!: number;

  @ApiProperty({ description: 'Lý do từ chối hồ sơ (bắt buộc)', maxLength: 1000 })
  @IsString()
  @IsNotEmpty()
  @MinLength(1)
  @MaxLength(1000)
  reason!: string;
}

export class CreditPolicyFieldsDto {
  @ApiProperty({ description: 'Hạn mức tín dụng phê duyệt (VND)', example: 50000000, minimum: 0 })
  @IsInt()
  @Min(0)
  creditLimitVnd!: number;

  @ApiProperty({ description: 'Tỷ lệ trả trước tối thiểu cho PARTIAL_CREDIT (0..10000 bps)', example: 2000 })
  @IsInt()
  @Min(0)
  @Max(10000)
  minUpfrontBps!: number;

  @ApiProperty({ description: 'Cho phép hình thức đặt cọc khi nhận hàng (DEPOSIT_ON_RECEIPT)' })
  @IsBoolean()
  depositOnReceiptAllowed!: boolean;

  @ApiProperty({ description: 'Tỷ lệ đặt cọc tối thiểu cho DEPOSIT_ON_RECEIPT (0..10000 bps)', example: 3000 })
  @IsInt()
  @Min(0)
  @Max(10000)
  minReceiptDepositBps!: number;

  @ApiProperty({ description: 'Cho phép mua chịu một phần (PARTIAL_CREDIT)' })
  @IsBoolean()
  partialCreditAllowed!: boolean;

  @ApiProperty({ description: 'Cho phép mua chịu toàn bộ tiền hàng (FULL_CREDIT)' })
  @IsBoolean()
  fullCreditAllowed!: boolean;

  @ApiProperty({ description: 'Số ngày kỳ hạn thanh toán kể từ ngày nghiệm thu', example: 30, minimum: 0 })
  @IsInt()
  @Min(0)
  termDays!: number;

  @ApiProperty({ description: 'Thời điểm bắt đầu hiệu lực chính sách (ISO 8601)' })
  @IsISO8601()
  effectiveFrom!: string;

  @ApiPropertyOptional({ description: 'Thời điểm hết hiệu lực chính sách (ISO 8601)' })
  @IsOptional()
  @IsISO8601()
  effectiveTo?: string;

  @ApiProperty({ description: 'Chặn mua chịu mới khi có khoản nợ quá hạn' })
  @IsBoolean()
  overdueBlock!: boolean;

  @ApiProperty({ description: 'Thời gian ân hạn quá hạn tính bằng phút', example: 0, minimum: 0 })
  @IsInt()
  @Min(0)
  graceMinutes!: number;
}

export class UpdateCreditAccountDto {
  @ApiProperty({ description: 'Phiên bản lạc quan hiện tại của tài khoản tín dụng', minimum: 0 })
  @IsInt()
  @Min(0)
  version!: number;

  @ApiProperty({
    description: 'Hành động cập nhật tài khoản tín dụng',
    enum: ['SUSPEND', 'REACTIVATE', 'NEW_POLICY'],
  })
  @IsIn(['SUSPEND', 'REACTIVATE', 'NEW_POLICY'])
  action!: CreditAccountAction;

  @ApiProperty({ description: 'Lý do thực hiện thay đổi', maxLength: 1000 })
  @IsString()
  @IsNotEmpty()
  @MinLength(1)
  @MaxLength(1000)
  reason!: string;

  @ApiPropertyOptional({ type: CreditPolicyFieldsDto, description: 'Thông số chính sách mới khi action = NEW_POLICY' })
  @IsOptional()
  @ValidateNested()
  @Type(() => CreditPolicyFieldsDto)
  policy?: CreditPolicyFieldsDto;
}

export class UpdateCreditBudgetDto {
  @ApiProperty({ description: 'Phiên bản lạc quan hiện tại của ngân sách tín dụng', minimum: 0 })
  @IsInt()
  @Min(0)
  version!: number;

  @ApiProperty({ description: 'Giới hạn ngân sách tín dụng toàn sàn (VND)', minimum: 0 })
  @IsInt()
  @Min(0)
  limitAmountVnd!: number;

  @ApiProperty({ description: 'Bật hoặc tắt kiểm tra giới hạn ngân sách toàn sàn' })
  @IsBoolean()
  enabled!: boolean;

  @ApiProperty({ description: 'Lý do thay đổi ngân sách', maxLength: 1000 })
  @IsString()
  @IsNotEmpty()
  @MinLength(1)
  @MaxLength(1000)
  reason!: string;
}

export class CheckoutPaymentOptionsDto {
  @ApiProperty({ description: 'ID của CheckoutQuote cần tính phương án thanh toán' })
  @IsUUID()
  checkoutQuoteId!: string;
}

export class CheckoutConfirmDto {
  @ApiProperty({ description: 'ID của CheckoutQuote cần xác nhận đặt đơn' })
  @IsUUID()
  checkoutQuoteId!: string;

  @ApiProperty({ enum: DebtPaymentMode, description: 'Hình thức thanh toán được chọn' })
  @IsEnum(DebtPaymentMode)
  paymentMode!: DebtPaymentMode;

  @ApiPropertyOptional({ description: 'Tỷ lệ trả trước (0..10000 bps)', minimum: 0, maximum: 10000 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10000)
  upfrontBps?: number;

  @ApiPropertyOptional({ description: 'ID phiên bản chính sách tín dụng đã xác nhận' })
  @IsOptional()
  @IsUUID()
  policyVersionId?: string;
}

export class AdminCreditApplicationQueryDto {
  @ApiPropertyOptional({ description: 'Trang hiện tại', default: 1, minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page: number = 1;

  @ApiPropertyOptional({ description: 'Số lượng mỗi trang', default: 20, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit: number = 20;

  @ApiPropertyOptional({ enum: CreditApplicationStatus, description: 'Lọc theo trạng thái hồ sơ' })
  @IsOptional()
  @IsEnum(CreditApplicationStatus)
  status?: CreditApplicationStatus;

  @ApiPropertyOptional({ description: 'Lọc theo ID Buyer' })
  @IsOptional()
  @IsUUID()
  buyerId?: string;

  @ApiPropertyOptional({ description: 'Lọc theo ID Vendor' })
  @IsOptional()
  @IsUUID()
  vendorId?: string;
}

export class AdminCreditAccountQueryDto {
  @ApiPropertyOptional({ description: 'Trang hiện tại', default: 1, minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page: number = 1;

  @ApiPropertyOptional({ description: 'Số lượng mỗi trang', default: 20, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit: number = 20;

  @ApiPropertyOptional({ enum: CreditAccountStatus, description: 'Lọc theo trạng thái tài khoản tín dụng' })
  @IsOptional()
  @IsEnum(CreditAccountStatus)
  status?: CreditAccountStatus;

  @ApiPropertyOptional({ description: 'Lọc theo ID Buyer' })
  @IsOptional()
  @IsUUID()
  buyerId?: string;

  @ApiPropertyOptional({ description: 'Lọc theo ID Vendor' })
  @IsOptional()
  @IsUUID()
  vendorId?: string;
}

export class UpdateVendorPaymentPolicyDto {
  @ApiPropertyOptional({ description: 'Phiên bản lạc quan hiện tại của chính sách cửa hàng', minimum: 0 })
  @IsOptional()
  @IsInt()
  @Min(0)
  expectedVersion?: number;

  @ApiPropertyOptional({ description: 'Bắt buộc bật thanh toán toàn bộ (phải là true)' })
  @IsOptional()
  @IsBoolean()
  fullPaymentRequired?: boolean;

  @ApiPropertyOptional({ description: 'Bắt buộc bật đặt cọc khi nhận hàng (phải là true)' })
  @IsOptional()
  @IsBoolean()
  depositOnReceiptRequired?: boolean;

  @ApiProperty({ description: 'Tỷ lệ đặt cọc tối thiểu khi nhận hàng (1..9999 bps)', example: 3000 })
  @IsInt()
  @Min(1)
  @Max(9999)
  receiptDepositMinBps!: number;

  @ApiProperty({ description: 'Bật/tắt hình thức mua chịu một phần (PARTIAL_CREDIT)' })
  @IsBoolean()
  partialCreditEnabled!: boolean;

  @ApiPropertyOptional({ description: 'Tỷ lệ trả trước tối thiểu cho PARTIAL_CREDIT (1..9999 bps)' })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(9999)
  partialMinUpfrontBps?: number | null;

  @ApiPropertyOptional({ description: 'Số ngày kỳ hạn tối đa cho PARTIAL_CREDIT (> 0)' })
  @IsOptional()
  @IsInt()
  @Min(1)
  partialMaxTermDays?: number | null;

  @ApiProperty({ description: 'Bật/tắt hình thức mua chịu toàn bộ (FULL_CREDIT)' })
  @IsBoolean()
  fullCreditEnabled!: boolean;

  @ApiPropertyOptional({ description: 'Số ngày kỳ hạn tối đa cho FULL_CREDIT (> 0)' })
  @IsOptional()
  @IsInt()
  @Min(1)
  fullMaxTermDays?: number | null;
}

export class UpdateProductPaymentPolicyDto {
  @ApiPropertyOptional({ description: 'Phiên bản lạc quan hiện tại của chính sách sản phẩm', minimum: 0 })
  @IsOptional()
  @IsInt()
  @Min(0)
  expectedVersion?: number;

  @ApiProperty({ enum: PaymentPolicyInheritanceMode, description: 'Chế độ kế thừa hoặc ghi đè chính sách cửa hàng' })
  @IsEnum(PaymentPolicyInheritanceMode)
  inheritanceMode!: PaymentPolicyInheritanceMode;

  @ApiPropertyOptional({ description: 'Không cho phép tắt FULL_PAYMENT' })
  @IsOptional()
  @IsBoolean()
  fullPaymentRequired?: boolean;

  @ApiPropertyOptional({ description: 'Không cho phép tắt DEPOSIT_ON_RECEIPT' })
  @IsOptional()
  @IsBoolean()
  depositOnReceiptRequired?: boolean;

  @ApiPropertyOptional({ description: 'Tỷ lệ đặt cọc tối thiểu khi nhận hàng (1..9999 bps)' })
  @IsOptional()
  @IsInt()
  receiptDepositMinBps?: number | null;

  @ApiPropertyOptional({ description: 'Bật/tắt PARTIAL_CREDIT cho sản phẩm' })
  @IsOptional()
  @IsBoolean()
  partialCreditEnabled?: boolean | null;

  @ApiPropertyOptional({ description: 'Tỷ lệ trả trước tối thiểu cho PARTIAL_CREDIT (1..9999 bps)' })
  @IsOptional()
  @IsInt()
  partialMinUpfrontBps?: number | null;

  @ApiPropertyOptional({ description: 'Số ngày kỳ hạn tối đa cho PARTIAL_CREDIT' })
  @IsOptional()
  @IsInt()
  partialMaxTermDays?: number | null;

  @ApiPropertyOptional({ description: 'Bật/tắt FULL_CREDIT cho sản phẩm' })
  @IsOptional()
  @IsBoolean()
  fullCreditEnabled?: boolean | null;

  @ApiPropertyOptional({ description: 'Số ngày kỳ hạn tối đa cho FULL_CREDIT' })
  @IsOptional()
  @IsInt()
  fullMaxTermDays?: number | null;
}

export class AdminVendorPaymentPolicyQueryDto {
  @ApiPropertyOptional({ description: 'Trang hiện tại', default: 1, minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page: number = 1;

  @ApiPropertyOptional({ description: 'Số lượng mỗi trang', default: 20, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit: number = 20;

  @ApiPropertyOptional({ description: 'Lọc theo ID Vendor' })
  @IsOptional()
  @IsUUID()
  vendorId?: string;
}

export class CheckoutVendorSelectionDto {
  @ApiPropertyOptional({ description: 'ID nhóm đơn theo Vendor trong CheckoutQuote' })
  @IsOptional()
  @IsUUID()
  vendorGroupId?: string;

  @ApiPropertyOptional({ description: 'ID nhà cung cấp (VendorProfile)' })
  @IsOptional()
  @IsUUID()
  vendorId?: string;

  @ApiProperty({ enum: DebtPaymentMode, description: 'Hình thức thanh toán cho nhóm đơn của nhà cung cấp này' })
  @IsEnum(DebtPaymentMode)
  paymentMode!: DebtPaymentMode;

  @ApiPropertyOptional({ description: 'Tỷ lệ trả trước (0..10000 bps)', minimum: 0, maximum: 10000 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10000)
  upfrontBps?: number;

  @ApiPropertyOptional({ description: 'ID phiên bản chính sách tín dụng đã xác nhận' })
  @IsOptional()
  @IsUUID()
  policyVersionId?: string;

  @ApiPropertyOptional({ description: 'Dấu vân tay SHA-256 của chính sách bán hàng' })
  @IsOptional()
  @IsString()
  policyFingerprint?: string;
}
