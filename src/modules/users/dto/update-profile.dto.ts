import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsEmail,
  IsEnum,
  IsOptional,
  IsString,
  Length,
  Matches,
  MaxLength,
} from 'class-validator';
import { BuyerBusinessType } from '../../../generated/prisma/enums.js';

const trimString = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

export class UpdateProfileDto {
  @ApiPropertyOptional({ example: 'Nguyen Van A' })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @Length(2, 150)
  fullName?: string;

  @ApiPropertyOptional({ example: '+84901234567' })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @Matches(/^\+?[0-9]{8,15}$/)
  phone?: string;

  @ApiPropertyOptional({ enum: BuyerBusinessType, description: 'Only available to BUSINESS buyers' })
  @IsOptional()
  @IsEnum(BuyerBusinessType)
  businessType?: BuyerBusinessType;

  @ApiPropertyOptional({ description: 'Only available to BUSINESS buyers' })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(200)
  companyName?: string;

  @ApiPropertyOptional({ description: 'Only available to BUSINESS buyers (10 or 13 digits)' })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(64)
  taxCode?: string;

  @ApiPropertyOptional({ description: 'Business registration number (GPKD / DKKD)' })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(100)
  registrationNumber?: string;

  @ApiPropertyOptional({ description: 'Headquarters or contact address' })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(500)
  headquartersAddress?: string;

  @ApiPropertyOptional({ description: 'Province or city' })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(100)
  province?: string;

  @ApiPropertyOptional({ description: 'District' })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(100)
  district?: string;

  @ApiPropertyOptional({ description: 'Position of the representative (BUSINESS buyers)' })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(150)
  representativePosition?: string;

  @ApiPropertyOptional({ description: 'Email for electronic VAT invoices' })
  @IsOptional()
  @Transform(trimString)
  @IsEmail()
  @MaxLength(320)
  invoiceEmail?: string;

  @ApiPropertyOptional({ description: 'Address for electronic VAT invoices' })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(500)
  invoiceAddress?: string;

  @ApiPropertyOptional({ description: 'Bank name for refunds / reconciliation' })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(150)
  bankName?: string;

  @ApiPropertyOptional({ description: 'Bank account number' })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(64)
  bankAccountNumber?: string;

  @ApiPropertyOptional({ description: 'Bank account holder name' })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(150)
  bankAccountHolder?: string;
}
