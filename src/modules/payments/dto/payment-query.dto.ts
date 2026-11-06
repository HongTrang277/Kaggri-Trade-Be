import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsDateString, IsEnum, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from 'class-validator';
import { PaymentSummaryStatus } from '../../../generated/prisma/enums.js';

export class AdminPaymentQueryDto {
  @ApiPropertyOptional({ description: 'Trang hiện tại (bắt đầu từ 1)', default: 1, minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page: number = 1;

  @ApiPropertyOptional({ description: 'Số lượng bản ghi mỗi trang', default: 20, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit: number = 20;

  @ApiPropertyOptional({ enum: PaymentSummaryStatus, description: 'Lọc theo trạng thái thanh toán' })
  @IsOptional()
  @IsEnum(PaymentSummaryStatus)
  status?: PaymentSummaryStatus;

  @ApiPropertyOptional({ description: 'Lọc theo ID người mua' })
  @IsOptional()
  @IsUUID()
  buyerId?: string;

  @ApiPropertyOptional({ description: 'Lọc theo mã đơn hàng' })
  @IsOptional()
  @IsString()
  @MaxLength(50)
  orderNumber?: string;

  @ApiPropertyOptional({ description: 'Chỉ lấy các thanh toán đang cần đối soát' })
  @IsOptional()
  @Transform(({ value }) => (value === 'true' ? true : value === 'false' ? false : value))
  @IsBoolean()
  requiresReconciliation?: boolean;

  @ApiPropertyOptional({ description: 'Lọc từ ngày (ISO format)', example: '2026-11-01T00:00:00Z' })
  @IsOptional()
  @IsDateString()
  fromDate?: string;

  @ApiPropertyOptional({ description: 'Lọc đến ngày (ISO format)', example: '2026-11-30T23:59:59Z' })
  @IsOptional()
  @IsDateString()
  toDate?: string;
}
