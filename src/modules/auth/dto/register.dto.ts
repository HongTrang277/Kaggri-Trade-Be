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

  @ApiPropertyOptional({ example: '+84901234567' })
  @IsOptional()
  @IsString()
  @Matches(/^\+?[1-9]\d{7,14}$/)
  phone?: string;

  @ApiPropertyOptional({ enum: BuyerType, description: 'Required when role is BUYER' })
  @IsOptional()
  @IsEnum(BuyerType)
  buyerType?: BuyerType;
}
