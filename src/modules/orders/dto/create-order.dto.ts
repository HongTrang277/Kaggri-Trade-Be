import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsUUID } from 'class-validator';

export class CreateOrderDto {
  @ApiProperty({
    description: 'ID của CheckoutQuote hợp lệ đã được tạo ở bước Checkout Preview',
    example: '577438e5-7540-4bfc-9c19-3cd368781c04',
  })
  @IsUUID('4')
  @IsNotEmpty()
  checkoutQuoteId!: string;
}
