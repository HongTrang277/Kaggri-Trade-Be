import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ArrayUnique, IsArray, IsEnum, IsOptional, IsString, MaxLength } from 'class-validator';
import { ApplicationDecision, VendorDocumentType } from '../../../generated/prisma/enums.js';

export class ApplicationDecisionDto {
  @ApiProperty({ enum: ApplicationDecision }) @IsEnum(ApplicationDecision) decision!: ApplicationDecision;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(2000) reason?: string;
  @ApiPropertyOptional({ enum: VendorDocumentType, isArray: true }) @IsOptional() @IsArray() @ArrayUnique() @IsEnum(VendorDocumentType, { each: true }) requestedDocumentTypes?: VendorDocumentType[];
}
