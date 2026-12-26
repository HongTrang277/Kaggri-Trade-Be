import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayNotEmpty,
  ArrayUnique,
  IsArray,
  IsIn,
  IsInt,
  IsISO8601,
  IsNotEmpty,
  IsNumber,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { RecurringOccurrenceStatus, RecurringOrderStatus, SaleUnit } from '../../../generated/prisma/enums.js';
import { DeliveryAddressDto } from '../../cart/dto/checkout.dto.js';

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

export class CreateRecurringOrderDto {
  @ApiProperty({ description: 'ID sản phẩm cần mua lặp lại' })
  @IsUUID()
  productId!: string;

  @ApiProperty({ description: 'Số lượng mỗi kỳ giao', example: 300 })
  @IsNumber({ allowNaN: false, allowInfinity: false, maxDecimalPlaces: 3 })
  @Min(0.001)
  @Max(1_000_000)
  quantity!: number;

  @ApiProperty({ description: 'Thứ giao hàng, 1 = Thứ Hai ... 7 = Chủ nhật', type: [Number], example: [1, 4] })
  @IsArray()
  @ArrayNotEmpty()
  @ArrayUnique()
  @IsInt({ each: true })
  @Min(1, { each: true })
  @Max(7, { each: true })
  weekdays!: number[];

  @ApiProperty({ description: 'Lặp lại mỗi 1 hoặc 2 tuần', enum: [1, 2], example: 1 })
  @IsIn([1, 2])
  intervalWeeks!: number;

  @ApiProperty({ description: 'Ngày bắt đầu (YYYY-MM-DD, giờ Việt Nam)', example: '2026-12-28' })
  @Matches(DATE_ONLY)
  @IsISO8601({ strict: true })
  startDate!: string;

  @ApiProperty({ description: 'Ngày kết thúc (YYYY-MM-DD), tối đa 1 năm kể từ ngày bắt đầu', example: '2027-03-28' })
  @Matches(DATE_ONLY)
  @IsISO8601({ strict: true })
  endDate!: string;

  @ApiProperty({ type: DeliveryAddressDto })
  @IsNotEmpty()
  @ValidateNested()
  @Type(() => DeliveryAddressDto)
  deliveryAddress!: DeliveryAddressDto;
}

export class RejectRecurringOrderDto {
  @ApiProperty({ description: 'Lý do từ chối gửi cho Buyer', example: 'Không đủ sản lượng trong giai đoạn này' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  reason!: string;
}

export class RecurringOccurrenceResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty({ example: '2026-12-28' }) deliveryDate!: string;
  @ApiProperty({ enum: RecurringOccurrenceStatus }) status!: RecurringOccurrenceStatus;
  @ApiPropertyOptional({ type: String, nullable: true, description: 'Mã đơn hàng đã sinh cho kỳ này' }) orderNumber!: string | null;
  @ApiPropertyOptional({ type: String, nullable: true }) orderStatus!: string | null;
}

export class RecurringOrderResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() productId!: string;
  @ApiProperty() productName!: string;
  @ApiProperty({ enum: SaleUnit }) saleUnit!: SaleUnit;
  @ApiProperty() vendorDisplayName!: string;
  @ApiProperty() quantity!: number;
  @ApiProperty({ description: 'Đơn giá khi lập lịch, dùng để đối chiếu' }) referenceUnitPriceVnd!: number;
  @ApiPropertyOptional({ type: Number, nullable: true, description: 'Đơn giá đang áp dụng' }) currentUnitPriceVnd!: number | null;
  @ApiProperty({ type: [Number] }) weekdays!: number[];
  @ApiProperty() intervalWeeks!: number;
  @ApiProperty() startDate!: string;
  @ApiProperty() endDate!: string;
  @ApiPropertyOptional({ type: String, nullable: true }) nextDeliveryDate!: string | null;
  @ApiProperty({ enum: RecurringOrderStatus }) status!: RecurringOrderStatus;
  @ApiPropertyOptional({ type: String, nullable: true }) rejectionReason!: string | null;
  @ApiProperty() deliveryProvince!: string;
  @ApiPropertyOptional({ type: DeliveryAddressDto, description: 'Chỉ trả cho Buyer sở hữu lịch' }) deliveryAddress?: DeliveryAddressDto;
  @ApiPropertyOptional({ type: String, nullable: true, description: 'Lý do kỳ đang chờ chưa đặt được (chỉ trả cho Buyer)' }) issue?: string | null;
  @ApiProperty() createdAt!: string;
  @ApiProperty({ type: [RecurringOccurrenceResponseDto] }) occurrences!: RecurringOccurrenceResponseDto[];
}

export class RecurringOrderListResponseDto {
  @ApiProperty({ type: [RecurringOrderResponseDto] }) items!: RecurringOrderResponseDto[];
}
