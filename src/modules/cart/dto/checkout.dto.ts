import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export class DeliveryAddressDto {
  @ApiProperty({ description: 'Họ và tên người nhận hàng', example: 'Nguyễn Văn A' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  recipientName!: string;

  @ApiProperty({ description: 'Số điện thoại người nhận', example: '0901234567' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(32)
  recipientPhone!: string;

  @ApiProperty({ description: 'Tỉnh / Thành phố', example: 'Đà Nẵng' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  province!: string;

  @ApiPropertyOptional({ description: 'Quận / Huyện (nếu có)', example: 'Hải Châu' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  district?: string;

  @ApiProperty({ description: 'Phường / Xã', example: 'Hòa Cường Bắc' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  ward!: string;

  @ApiProperty({ description: 'Địa chỉ chi tiết (số nhà, tên đường, thôn xóm...)', example: '123 Đường 2 Tháng 9' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  addressLine!: string;

  @ApiPropertyOptional({ description: 'Ghi chú giao hàng', example: 'Gọi trước khi giao hàng 15 phút' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  deliveryNote?: string;
}

export class CheckoutPreviewDto {
  @ApiPropertyOptional({
    description: 'Danh sách ID các dòng sản phẩm trong giỏ muốn mua. Nếu không truyền, hệ thống sẽ chọn tất cả sản phẩm trong giỏ.',
    type: [String],
    example: ['e51e10c8-76cd-4e6e-9178-fd810b0c285e'],
  })
  @IsOptional()
  @IsArray()
  @IsUUID('4', { each: true })
  cartItemIds?: string[];

  @ApiProperty({ description: 'Thông tin địa chỉ giao nhận', type: DeliveryAddressDto })
  @ValidateNested()
  @Type(() => DeliveryAddressDto)
  @IsNotEmpty()
  deliveryAddress!: DeliveryAddressDto;
}

export enum QuoteFilterStatus {
  ACTIVE = 'ACTIVE',
  EXPIRED = 'EXPIRED',
  CONSUMED = 'CONSUMED',
}

export class ListQuotesQueryDto {
  @ApiPropertyOptional({
    description: 'Lọc trạng thái báo giá: ACTIVE (chưa dùng & còn hạn), EXPIRED (chưa dùng & hết hạn), CONSUMED (đã dùng tạo đơn)',
    enum: QuoteFilterStatus,
    example: QuoteFilterStatus.ACTIVE,
  })
  @IsOptional()
  @IsEnum(QuoteFilterStatus)
  status?: QuoteFilterStatus;

  @ApiPropertyOptional({ description: 'Trang hiện tại (bắt đầu từ 1)', default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({ description: 'Số lượng bản ghi mỗi trang (tối đa 50)', default: 10 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number = 10;
}

