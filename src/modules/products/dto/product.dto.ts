import { Type, Transform } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsDateString, IsEnum, IsInt, IsNotEmpty, IsNumber, IsObject, IsOptional, IsString, IsUUID, Max, MaxLength, Min, Matches, ValidateNested } from 'class-validator';
import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { ProductReviewDecision, ProductRevisionStatus, ProductVisibility, SaleUnit } from '../../../generated/prisma/enums.js';

export class CreateCategoryDto {
  @ApiProperty() @IsString() @IsNotEmpty() @MaxLength(120) name!: string;
  @ApiProperty() @IsString() @Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/) @MaxLength(140) slug!: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(2000) description?: string;
  @ApiPropertyOptional({ default: 0 }) @IsOptional() @IsInt() displayOrder?: number;
  @ApiPropertyOptional({ default: true }) @IsOptional() @IsBoolean() isActive?: boolean;
}
export class UpdateCategoryDto extends PartialType(CreateCategoryDto) {}

export class CreateCommodityDto {
  @ApiProperty() @IsUUID() categoryId!: string;
  @ApiProperty() @IsString() @IsNotEmpty() @MaxLength(64) code!: string;
  @ApiProperty() @IsString() @IsNotEmpty() @MaxLength(150) name!: string;
  @ApiProperty() @IsString() @Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/) @MaxLength(160) slug!: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(2000) description?: string;
  @ApiPropertyOptional({ enum: SaleUnit, default: SaleUnit.KG }) @IsOptional() @IsEnum(SaleUnit) defaultSaleUnit?: SaleUnit;
  @ApiPropertyOptional({ default: true }) @IsOptional() @IsBoolean() forecastEligible?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(300) excludeReason?: string | null;
  @ApiPropertyOptional({ default: 0 }) @IsOptional() @IsInt() displayOrder?: number;
  @ApiPropertyOptional({ default: true }) @IsOptional() @IsBoolean() isActive?: boolean;
}
export class UpdateCommodityDto extends PartialType(CreateCommodityDto) {}

export class CreateCommodityVarietyDto {
  @ApiProperty() @IsUUID() commodityId!: string;
  @ApiProperty() @IsString() @IsNotEmpty() @MaxLength(64) code!: string;
  @ApiProperty() @IsString() @IsNotEmpty() @MaxLength(150) name!: string;
  @ApiProperty() @IsString() @Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/) @MaxLength(160) slug!: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(2000) description?: string;
  @ApiPropertyOptional({ default: 0 }) @IsOptional() @IsInt() displayOrder?: number;
  @ApiPropertyOptional({ default: true }) @IsOptional() @IsBoolean() isActive?: boolean;
}
export class UpdateCommodityVarietyDto extends PartialType(CreateCommodityVarietyDto) {}

export class CreateProductGradeDto {
  @ApiProperty() @IsString() @IsNotEmpty() @MaxLength(32) code!: string;
  @ApiProperty() @IsString() @IsNotEmpty() @MaxLength(100) name!: string;
  @ApiPropertyOptional({ default: 0 }) @IsOptional() @IsInt() rankOrder?: number;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(2000) description?: string;
  @ApiPropertyOptional({ default: true }) @IsOptional() @IsBoolean() isActive?: boolean;
}
export class UpdateProductGradeDto extends PartialType(CreateProductGradeDto) {}

export class PriceTierDto {
  @ApiProperty({ example: 100, description: 'Áp dụng khi đặt từ số lượng này trở lên' }) @IsNumber({ maxDecimalPlaces: 3 }) @Min(0.001) minQuantity!: number;
  @ApiProperty({ example: 30000 }) @IsInt() @Min(1) @Max(2147483647) unitPriceVnd!: number;
}
export class ProductContentDto {
  @ApiProperty() @IsString() @IsNotEmpty() @MaxLength(200) name!: string;
  @ApiProperty() @IsUUID() categoryId!: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() commodityId?: string | null;
  @ApiPropertyOptional() @IsOptional() @IsUUID() varietyId?: string | null;
  @ApiPropertyOptional() @IsOptional() @IsUUID() gradeId?: string | null;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(16) originProvinceCode?: string | null;
  @ApiPropertyOptional() @IsOptional() @IsUUID() warehouseId?: string | null;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(120) processingForm?: string | null;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 4 }) @Min(0.0001) packWeightKg?: number | null;
  @ApiProperty() @IsString() @IsNotEmpty() @MaxLength(10000) description!: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) originProvince?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) originDistrict?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(150) variety?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) grade?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) packagingDescription?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) storageCondition?: string;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(1) @Max(3650) shelfLifeDays?: number;
  @ApiProperty({ enum: SaleUnit }) @IsEnum(SaleUnit) saleUnit!: SaleUnit;
  @ApiProperty({ example: 32000 }) @IsInt() @Min(1) @Max(2147483647) unitPriceVnd!: number;
  @ApiPropertyOptional({ type: [PriceTierDto], description: 'Các mức giá thấp hơn khi đặt nhiều; số lượng tăng dần, đơn giá giảm dần' }) @IsOptional() @IsArray() @ArrayMaxSize(5) @ValidateNested({ each: true }) @Type(() => PriceTierDto) priceTiers?: PriceTierDto[];
  @ApiProperty({ example: 5 }) @IsNumber({ maxDecimalPlaces: 3 }) @Min(0.001) minimumOrderQuantity!: number;
  @ApiPropertyOptional() @IsOptional() @IsObject() certificationClaims?: Record<string, unknown>;
  @ApiPropertyOptional() @IsOptional() @IsObject() attributes?: Record<string, unknown>;
}
export class UpdateProductDto extends PartialType(ProductContentDto) {}
export class ProductDecisionDto {
  @ApiProperty() @IsUUID() revisionId!: string;
  @ApiProperty({ enum: ProductReviewDecision }) @IsEnum(ProductReviewDecision) decision!: ProductReviewDecision;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(2000) reason?: string;
}
export class InventoryAdjustmentDto {
  @ApiProperty({ description: 'Số lượng cộng/trừ, khác 0', example: 100 }) @IsNumber({ maxDecimalPlaces: 3 }) changeQuantity!: number;
  @ApiProperty() @IsString() @IsNotEmpty() @MaxLength(500) reason!: string;
}
export class PreorderDto {
  @ApiProperty() @IsBoolean() preorderEnabled!: boolean;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(1) @Max(365) preorderLeadDays?: number;
}
export class VisibilityDto { @ApiProperty({ enum: ProductVisibility }) @IsEnum(ProductVisibility) visibility!: ProductVisibility; }
export class ImageMetadataDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(250) altText?: string;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(0) displayOrder?: number;
  @ApiPropertyOptional() @IsOptional() @Transform(({ value }) => value === 'true' ? true : value === 'false' ? false : value) @IsBoolean() isMain?: boolean;
}
export class PageQueryDto {
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1) page = 1;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit = 20;
  @ApiPropertyOptional() @IsOptional() @IsString() search?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() categoryId?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() commodityId?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() varietyId?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() gradeId?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() originProvinceCode?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() regionCode?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() vendorId?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() province?: string;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(0) minPrice?: number;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(0) maxPrice?: number;
  @ApiPropertyOptional({ enum: ['newest', 'priceAsc', 'priceDesc', 'stockDesc'] }) @IsOptional() @IsEnum({ newest: 'newest', priceAsc: 'priceAsc', priceDesc: 'priceDesc', stockDesc: 'stockDesc' }) sort?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() certification?: string;
  @ApiPropertyOptional({ enum: ['IN_STOCK', 'PREORDER_AVAILABLE', 'OUT_OF_STOCK'] }) @IsOptional() @IsEnum({ IN_STOCK: 'IN_STOCK', PREORDER_AVAILABLE: 'PREORDER_AVAILABLE', OUT_OF_STOCK: 'OUT_OF_STOCK' }) availability?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(({ value }) => value === 'true' ? true : value === 'false' ? false : value) @IsBoolean() preorderEnabled?: boolean;
  @ApiPropertyOptional({ enum: ProductVisibility }) @IsOptional() @IsEnum(ProductVisibility) visibility?: ProductVisibility;
  @ApiPropertyOptional({ enum: ProductRevisionStatus }) @IsOptional() @IsEnum(ProductRevisionStatus) reviewStatus?: ProductRevisionStatus;
  @ApiPropertyOptional() @IsOptional() @IsDateString() submittedFrom?: string;
  @ApiPropertyOptional() @IsOptional() @IsDateString() submittedTo?: string;
}
