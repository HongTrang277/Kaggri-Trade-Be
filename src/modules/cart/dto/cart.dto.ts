import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsNotEmpty, IsNumber, IsPositive, IsUUID } from 'class-validator';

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
