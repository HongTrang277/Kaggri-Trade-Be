import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsDateString, IsEnum, IsOptional } from 'class-validator';
import {
  BuyerDocumentType,
  DocumentVerificationStatus,
} from '../../../generated/prisma/enums.js';

export class UploadBuyerDocumentDto {
  @ApiProperty({ enum: BuyerDocumentType })
  @IsEnum(BuyerDocumentType)
  documentType!: BuyerDocumentType;

  @ApiPropertyOptional({ format: 'date' })
  @IsOptional()
  @IsDateString()
  issuedAt?: string;

  @ApiPropertyOptional({ format: 'date' })
  @IsOptional()
  @IsDateString()
  expiresAt?: string;
}

export class BuyerDocumentResponseDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ enum: BuyerDocumentType })
  documentType!: BuyerDocumentType;

  @ApiProperty()
  originalFileName!: string;

  @ApiProperty()
  mimeType!: string;

  @ApiProperty()
  sizeBytes!: number;

  @ApiProperty({ enum: DocumentVerificationStatus })
  verificationStatus!: DocumentVerificationStatus;

  @ApiProperty({ nullable: true, format: 'date' })
  issuedAt!: Date | null;

  @ApiProperty({ nullable: true, format: 'date' })
  expiresAt!: Date | null;

  @ApiProperty()
  uploadedAt!: Date;
}
