import { ApiProperty } from '@nestjs/swagger';
import {
  AccountStatus,
  BuyerBusinessType,
  BuyerKycStatus,
  BuyerType,
  UserRole,
  VendorApprovalStatus,
} from '../../../generated/prisma/enums.js';
import { BuyerDocumentResponseDto } from './buyer-document.dto.js';

class BuyerProfileResponseDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ enum: BuyerType })
  buyerType!: BuyerType;

  @ApiProperty({ enum: BuyerBusinessType, nullable: true })
  businessType!: BuyerBusinessType | null;

  @ApiProperty({ nullable: true })
  companyName!: string | null;

  @ApiProperty({ nullable: true })
  taxCode!: string | null;

  @ApiProperty({ nullable: true })
  registrationNumber!: string | null;

  @ApiProperty({ nullable: true })
  headquartersAddress!: string | null;

  @ApiProperty({ nullable: true })
  province!: string | null;

  @ApiProperty({ nullable: true })
  district!: string | null;

  @ApiProperty({ nullable: true })
  representativePosition!: string | null;

  @ApiProperty({ nullable: true })
  invoiceEmail!: string | null;

  @ApiProperty({ nullable: true })
  invoiceAddress!: string | null;

  @ApiProperty({ nullable: true })
  bankName!: string | null;

  @ApiProperty({ nullable: true })
  bankAccountNumber!: string | null;

  @ApiProperty({ nullable: true })
  bankAccountHolder!: string | null;

  @ApiProperty({ enum: BuyerKycStatus })
  kycStatus!: BuyerKycStatus;

  @ApiProperty({ type: [BuyerDocumentResponseDto] })
  documents!: BuyerDocumentResponseDto[];
}

class VendorProfileResponseDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ nullable: true })
  displayName!: string | null;

  @ApiProperty({ enum: VendorApprovalStatus })
  approvalStatus!: VendorApprovalStatus;
}

export class UserProfileResponseDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'email' })
  email!: string;

  @ApiProperty()
  fullName!: string;

  @ApiProperty({ nullable: true })
  phone!: string | null;

  @ApiProperty({ enum: UserRole })
  role!: UserRole;

  @ApiProperty({ enum: AccountStatus })
  accountStatus!: AccountStatus;

  @ApiProperty()
  createdAt!: Date;

  @ApiProperty()
  updatedAt!: Date;

  @ApiProperty({ type: BuyerProfileResponseDto, nullable: true })
  buyerProfile!: BuyerProfileResponseDto | null;

  @ApiProperty({ type: VendorProfileResponseDto, nullable: true })
  vendorProfile!: VendorProfileResponseDto | null;
}
