import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsDateString, IsInt, IsNotEmpty, IsOptional, IsString, MaxLength, Min } from 'class-validator';

export class ConfirmPreorderDto {
  @ApiProperty({
    description: 'Thời điểm dự kiến có hàng để giao (ISO string)',
    example: '2026-11-20T08:00:00Z',
  })
  @IsDateString()
  @IsNotEmpty()
  estimatedReadyAt!: string;

  @ApiPropertyOptional({
    description: 'Ghi chú thêm từ nhà cung cấp',
    example: 'Hàng thu hoạch đợt mới sáng sớm ngày 20/11',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  vendorNote?: string;
}

export class RejectPreorderDto {
  @ApiProperty({
    description: 'Lý do bắt buộc khi từ chối đơn hàng đặt trước',
    example: 'Nguồn cung vụ này bị ảnh hưởng do thời tiết, không đủ số lượng cam kết',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  reason!: string;
}

export class CancelOrderDto {
  @ApiPropertyOptional({
    description: 'Lý do hủy đơn hàng',
    example: 'Thay đổi kế hoạch thu mua',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class AcceptDeliveryDto {
  @ApiPropertyOptional({
    description: 'Giá trị tiền hàng hợp lệ được nghiệm thu (VND). Mặc định bằng tiền hàng của đơn con nếu nghiệm thu đủ.',
    minimum: 0,
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  acceptedGoodsAmountVnd?: number;

  @ApiPropertyOptional({
    description: 'Mã tham chiếu biên bản nghiệm thu / POD',
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  acceptanceRef?: string;

  @ApiPropertyOptional({
    description: 'Ghi chú nghiệm thu của người mua',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class ShipOrderDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(80)
  trackingCode?: string;
}
