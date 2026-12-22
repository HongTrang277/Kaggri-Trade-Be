import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, Max, Min } from 'class-validator';

export class VendorDemandQueryDto {
  @ApiPropertyOptional() @IsOptional() @IsString() search?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() catalogItemCode?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() categorySlug?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() commodityCode?: string;
  @ApiPropertyOptional({ enum: ['ALL', 'NORTH', 'CENTRAL', 'SOUTH'] })
  @IsOptional() @IsIn(['ALL', 'NORTH', 'CENTRAL', 'SOUTH']) regionCode?: string;
  @ApiPropertyOptional({ minimum: 1, maximum: 4 })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(4) horizonH?: number;
  @ApiPropertyOptional({ enum: ['OK', 'LOW_HISTORY', 'INSUFFICIENT_HISTORY', 'UNSUPPORTED_UNIT', 'NO_DATA'] })
  @IsOptional() @IsIn(['OK', 'LOW_HISTORY', 'INSUFFICIENT_HISTORY', 'UNSUPPORTED_UNIT', 'NO_DATA']) status?: string;
  @ApiPropertyOptional()
  @IsOptional() @Transform(({ value }) => value === true || value === 'true') @IsBoolean() inventoryAlertOnly?: boolean;
  @ApiPropertyOptional({ description: 'Bị chặn nếu cố truyền vendorId khác chủ sở hữu' })
  @IsOptional() @IsString() vendorId?: string;
  @ApiPropertyOptional({ default: 1 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) page?: number;
  @ApiPropertyOptional({ default: 20 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit?: number;
}

export class MarketDemandQueryDto {
  @ApiPropertyOptional() @IsOptional() @IsString() search?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() catalogItemCode?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() categorySlug?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() commodityCode?: string;
  @ApiPropertyOptional({ enum: ['ITEM', 'COMMODITY', 'CATEGORY', 'PLATFORM'] })
  @IsOptional() @IsIn(['ITEM', 'COMMODITY', 'CATEGORY', 'PLATFORM']) level?: string;
  @ApiPropertyOptional({ enum: ['ALL', 'NORTH', 'CENTRAL', 'SOUTH'] })
  @IsOptional() @IsIn(['ALL', 'NORTH', 'CENTRAL', 'SOUTH']) regionCode?: string;
  @ApiPropertyOptional({ minimum: 1, maximum: 4 })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(4) horizonH?: number;
  @ApiPropertyOptional({ enum: ['UP', 'DOWN', 'STABLE'] })
  @IsOptional() @IsIn(['UP', 'DOWN', 'STABLE']) trend?: string;
  @ApiPropertyOptional({ enum: ['OK', 'LOW_HISTORY', 'INSUFFICIENT_HISTORY', 'UNSUPPORTED_UNIT', 'RESTRICTED', 'NO_DATA'] })
  @IsOptional() @IsIn(['OK', 'LOW_HISTORY', 'INSUFFICIENT_HISTORY', 'UNSUPPORTED_UNIT', 'RESTRICTED', 'NO_DATA']) status?: string;
  @ApiPropertyOptional({ description: 'Chỉ dùng cho Vendor để thu hẹp danh sách mã cửa hàng đang bán' })
  @IsOptional() @Transform(({ value }) => value === true || value === 'true') @IsBoolean() myItemsOnly?: boolean;
  @ApiPropertyOptional({ enum: ['PBL6_EXPERIMENT', 'DEMO_ONLY'], default: 'PBL6_EXPERIMENT' })
  @IsOptional() @IsIn(['PBL6_EXPERIMENT', 'DEMO_ONLY']) sourceMode?: string;
  @ApiPropertyOptional({ default: 1 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) page?: number;
  @ApiPropertyOptional({ default: 20 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit?: number;
}

export class DemandDetailQueryDto {
  @ApiPropertyOptional({ enum: ['ALL', 'NORTH', 'CENTRAL', 'SOUTH'], default: 'ALL' })
  @IsOptional() @IsIn(['ALL', 'NORTH', 'CENTRAL', 'SOUTH']) regionCode?: string;
  @ApiPropertyOptional({ enum: ['PBL6_EXPERIMENT', 'DEMO_ONLY'], default: 'PBL6_EXPERIMENT' })
  @IsOptional() @IsIn(['PBL6_EXPERIMENT', 'DEMO_ONLY']) sourceMode?: string;
  @ApiPropertyOptional({ description: 'Bị chặn trên endpoint riêng Vendor nếu truyền vendorId khác chủ sở hữu' })
  @IsOptional() @IsString() vendorId?: string;
}
