import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsEmail,
  IsEnum,
  IsIn,
  IsOptional,
  IsString,
  Length,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';
import { BuyerType, UserRole } from '../../../generated/prisma/enums.js';
import { E164_PHONE, NormalizePhone } from '../../../common/utils/phone.js';

export class RegisterDto {
  @ApiProperty({ enum: [UserRole.BUYER, UserRole.VENDOR] })
  @IsEnum(UserRole)
  @IsIn([UserRole.BUYER, UserRole.VENDOR])
  role!: UserRole;

  @ApiProperty({ example: 'buyer@example.com' })
  @Transform(({ value }): unknown => (typeof value === 'string' ? value.trim().toLowerCase() : value))
  @IsEmail()
  @MaxLength(320)
  email!: string;

  @ApiProperty({ minLength: 10, example: 'DemoPass123!' })
  @IsString()
  @MinLength(10)
  @MaxLength(128)
  password!: string;

  @ApiProperty({ example: 'Nguyen Van A' })
  @Transform(({ value }): unknown => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @Length(2, 150)
  fullName!: string;

  @ApiPropertyOptional({ example: '0901234567', description: 'Số dạng 09xxxxxxxx được tự đổi sang +849xxxxxxxx' })
  @NormalizePhone()
  @IsOptional()
  @IsString()
  @Matches(E164_PHONE, { message: 'Số điện thoại không hợp lệ' })
  phone?: string;

  @ApiPropertyOptional({ enum: BuyerType, description: 'Required when role is BUYER' })
  @IsOptional()
  @IsEnum(BuyerType)
  buyerType?: BuyerType;
}
