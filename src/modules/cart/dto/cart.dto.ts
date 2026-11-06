import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMinSize, IsArray, IsNotEmpty, IsNumber, IsPositive, IsUUID, ValidateNested } from 'class-validator';

export class AddToCartDto {
  @ApiProperty({ description: 'ID định danh sản phẩm cần thêm vào giỏ', example: 'e51e10c8-76cd-4e6e-9178-fd810b0c285e' })
  @IsUUID('4')
  @IsNotEmpty()
  productId!: string;

  @ApiProperty({ description: 'Số lượng mua (hỗ trợ tối đa 3 chữ số thập phân đối với KG; nguyên đối với BAG/BOX/BUNCH/PIECE)', example: 2.5 })
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 3 }, { message: 'Số lượng tối đa 3 chữ số thập phân' })
  @IsPositive({ message: 'Số lượng phải lớn hơn 0' })
  quantity!: number;
}

export class UpdateCartItemDto {
  @ApiProperty({ description: 'Số lượng cập nhật', example: 5 })
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 3 }, { message: 'Số lượng tối đa 3 chữ số thập phân' })
  @IsPositive({ message: 'Số lượng phải lớn hơn 0' })
  quantity!: number;
}

export class BulkUpdateCartItemEntryDto {
  @ApiProperty({ description: 'ID của dòng giỏ hàng cần cập nhật', example: '9a9b6911-3729-4d04-8146-2489e8ca3fa6' })
  @IsUUID('4')
  @IsNotEmpty()
  itemId!: string;

  @ApiProperty({ description: 'Số lượng thay thế mới', example: 5 })
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 3 }, { message: 'Số lượng tối đa 3 chữ số thập phân' })
  @IsPositive({ message: 'Số lượng phải lớn hơn 0' })
  quantity!: number;
}

export class BulkUpdateCartItemsDto {
  @ApiProperty({
    description: 'Danh sách các dòng giỏ hàng và số lượng thay thế mới',
    type: [BulkUpdateCartItemEntryDto],
  })
  @IsArray()
  @ArrayMinSize(1, { message: 'Danh sách cập nhật phải có ít nhất 1 dòng' })
  @ValidateNested({ each: true })
  @Type(() => BulkUpdateCartItemEntryDto)
  items!: BulkUpdateCartItemEntryDto[];
}

export class BulkDeleteCartItemsDto {
  @ApiProperty({
    description: 'Danh sách ID các dòng giỏ hàng cần xóa',
    example: ['9a9b6911-3729-4d04-8146-2489e8ca3fa6', '0632bfa0-5d66-410a-a9f7-66236b22bbf5'],
    type: [String],
  })
  @IsArray()
  @ArrayMinSize(1, { message: 'Danh sách xóa phải có ít nhất 1 ID' })
  @IsUUID('4', { each: true, message: 'Mỗi ID phải là UUID hợp lệ' })
  itemIds!: string[];
}

