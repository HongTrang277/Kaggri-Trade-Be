import { ApiProperty } from '@nestjs/swagger';
import { SaleUnit } from '../../../generated/prisma/enums.js';
import { PriceTierDto } from './product.dto.js';

export class PublicProductResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) vendorId!: string;
  @ApiProperty() sku!: string;
  @ApiProperty() slug!: string;
  @ApiProperty() name!: string;
  @ApiProperty() description!: string;
  @ApiProperty({ enum: SaleUnit }) saleUnit!: SaleUnit;
  @ApiProperty({ example: 32000 }) unitPriceVnd!: number;
  @ApiProperty({ type: [PriceTierDto], nullable: true }) priceTiers!: PriceTierDto[] | null;
  @ApiProperty({ type: 'string', example: '0.5', description: 'Số lượng Decimal theo đơn vị bán' }) minimumOrderQuantity!: string;
  @ApiProperty() preorderEnabled!: boolean;
  @ApiProperty({ nullable: true }) preorderLeadDays!: number | null;
  @ApiProperty({ example: false }) certificationVerified!: boolean;
  @ApiProperty({ type: 'object', additionalProperties: true }) category!: object;
  @ApiProperty({ type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, url: { type: 'string' }, altText: { type: 'string', nullable: true }, isMain: { type: 'boolean' } } } }) images!: object[];
  @ApiProperty({ type: 'object', properties: { availableQuantity: { type: 'number' }, availability: { type: 'string', enum: ['IN_STOCK', 'PREORDER_AVAILABLE', 'OUT_OF_STOCK'] } } }) inventory!: object;
  @ApiProperty({ type: 'object', properties: { displayName: { type: 'string' }, logoUrl: { type: 'string', nullable: true }, coverImageUrl: { type: 'string', nullable: true }, businessType: { type: 'string' }, province: { type: 'string' }, businessDescription: { type: 'string' } } }) vendor!: object;
}
export class ProductCatalogResponseDto {
  @ApiProperty({ type: [PublicProductResponseDto] }) items!: PublicProductResponseDto[];
  @ApiProperty({ type: 'object', properties: { page: { type: 'integer' }, limit: { type: 'integer' }, total: { type: 'integer' }, pages: { type: 'integer' } } }) pagination!: object;
}
