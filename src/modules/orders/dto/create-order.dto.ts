import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayNotEmpty, IsArray, IsEnum, IsInt, IsNotEmpty, IsOptional, IsUUID, Max, Min, ValidateNested } from 'class-validator';
import { DebtPaymentMode } from '../../../generated/prisma/enums.js';
import { CheckoutVendorSelectionDto } from '../../debt-core/dto/credit.dto.js';

export class CreateOrderDto {
  @ApiProperty({
    description: 'ID của CheckoutQuote hợp lệ đã được tạo ở bước Checkout Preview',
    example: '577438e5-7540-4bfc-9c19-3cd368781c04',
  })
  @IsUUID('4')
  @IsNotEmpty()
  checkoutQuoteId!: string;

  @ApiPropertyOptional({ type: [CheckoutVendorSelectionDto] })
  @IsOptional()
  @IsArray()
  @ArrayNotEmpty()
  @ValidateNested({ each: true })
  @Type(() => CheckoutVendorSelectionDto)
  vendorSelections?: CheckoutVendorSelectionDto[];

  @ApiPropertyOptional({
    enum: DebtPaymentMode,
    description: 'Hình thức thanh toán (mặc định FULL_PAYMENT)',
    default: DebtPaymentMode.FULL_PAYMENT,
  })
  @IsOptional()
  @IsEnum(DebtPaymentMode)
  paymentMode?: DebtPaymentMode;

  @ApiPropertyOptional({
    description: 'Tỷ lệ trả trước / đặt cọc (basis points 0..10000, ví dụ 3000 = 30%)',
    minimum: 0,
    maximum: 10000,
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10000)
  upfrontBps?: number;

  @ApiPropertyOptional({
    description: 'ID phiên bản chính sách tín dụng đang áp dụng',
  })
  @IsOptional()
  @IsUUID('4')
  policyVersionId?: string;
}
