import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsOptional, IsString, Length, Matches, MaxLength } from 'class-validator';
import { VendorBusinessType } from '../../../generated/prisma/enums.js';

export class UpsertVendorApplicationDto {
  @ApiPropertyOptional({ enum: VendorBusinessType }) @IsOptional() @IsEnum(VendorBusinessType)
  businessType?: VendorBusinessType;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(2, 200) legalName?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(2, 200) displayName?: string;
  @ApiPropertyOptional() @IsOptional() @Matches(/^\+?[1-9]\d{7,14}$/) contactPhone?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(5, 500) businessAddress?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) province?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) district?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(2, 150) representativeName?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(150) representativePosition?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) registrationNumber?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(64) taxCode?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(2000) businessDescription?: string;
}
