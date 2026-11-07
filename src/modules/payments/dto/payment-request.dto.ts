import { ApiProperty } from '@nestjs/swagger';
import { IsIn, IsNotEmpty, IsString, MaxLength } from 'class-validator';

export class RefundRequestDto {
  @ApiProperty({ description: 'Lý do hoàn tiền (bắt buộc, được lưu vào audit)', example: 'Admin hủy đơn đã thanh toán, chưa giao hàng' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  reason!: string;
}

export class ReconcilePaymentDto {
  @ApiProperty({ description: 'Lý do và kết luận đối soát (bắt buộc)', example: 'Đã kiểm tra với provider, khoản này đã được xử lý ngoài luồng' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  reason!: string;
}

export class ResolveMockPaymentDto {
  @ApiProperty({
    enum: ['SUCCESS', 'FAILURE', 'PENDING', 'EXPIRED'],
    description: 'Kết quả mô phỏng từ provider. Gửi lại cùng kết quả được xử lý như sự kiện trùng.',
    example: 'SUCCESS',
  })
  @IsIn(['SUCCESS', 'FAILURE', 'PENDING', 'EXPIRED'])
  result!: 'SUCCESS' | 'FAILURE' | 'PENDING' | 'EXPIRED';
}

export class ExecuteMockRefundDto {
  @ApiProperty({ enum: ['SUCCESS', 'FAILURE'], description: 'Kết quả hoàn tiền mô phỏng', example: 'FAILURE' })
  @IsIn(['SUCCESS', 'FAILURE'])
  result!: 'SUCCESS' | 'FAILURE';
}
