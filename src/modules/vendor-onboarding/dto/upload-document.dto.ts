import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsDateString, IsEnum, IsOptional } from 'class-validator';
import { VendorDocumentType } from '../../../generated/prisma/enums.js';

export class UploadVendorDocumentDto {
  @ApiProperty({ enum: VendorDocumentType }) @IsEnum(VendorDocumentType)
  documentType!: VendorDocumentType;
  @ApiPropertyOptional() @IsOptional() @IsDateString() issuedAt?: string;
  @ApiPropertyOptional() @IsOptional() @IsDateString() expiresAt?: string;
}
