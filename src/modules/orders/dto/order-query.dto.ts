import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsDateString, IsEnum, IsInt, IsOptional, Max, Min } from 'class-validator';
import { CheckoutType, ParentOrderStatus, VendorOrderStatus } from '../../../generated/prisma/enums.js';

export class OrderQueryDto {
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

  @ApiPropertyOptional({ enum: CheckoutType, description: 'Lọc theo loại đơn hàng' })
  @IsOptional()
  @IsEnum(CheckoutType)
  checkoutType?: CheckoutType;

  @ApiPropertyOptional({ enum: ParentOrderStatus, description: 'Lọc theo trạng thái đơn cha (cho Buyer/Admin)' })
  @IsOptional()
  @IsEnum(ParentOrderStatus)
  status?: ParentOrderStatus;

  @ApiPropertyOptional({ description: 'Lọc từ ngày (ISO format)', example: '2026-11-01T00:00:00Z' })
  @IsOptional()
  @IsDateString()
  fromDate?: string;

  @ApiPropertyOptional({ description: 'Lọc đến ngày (ISO format)', example: '2026-11-30T23:59:59Z' })
  @IsOptional()
  @IsDateString()
  toDate?: string;
}

export class VendorOrderQueryDto {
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

  @ApiPropertyOptional({ enum: VendorOrderStatus, description: 'Lọc theo trạng thái đơn con của Vendor' })
  @IsOptional()
  @IsEnum(VendorOrderStatus)
  status?: VendorOrderStatus;

  @ApiPropertyOptional({ description: 'Lọc từ ngày (ISO format)' })
  @IsOptional()
  @IsDateString()
  fromDate?: string;

  @ApiPropertyOptional({ description: 'Lọc đến ngày (ISO format)' })
  @IsOptional()
  @IsDateString()
  toDate?: string;
}
