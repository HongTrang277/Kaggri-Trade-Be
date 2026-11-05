import { ApiProperty } from '@nestjs/swagger';
import {
  AccountStatus,
  BuyerType,
  UserRole,
  VendorApprovalStatus,
} from '../../../generated/prisma/enums.js';

class BuyerProfileResponseDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ enum: BuyerType })
  buyerType!: BuyerType;

  @ApiProperty({ nullable: true })
  companyName!: string | null;

  @ApiProperty({ nullable: true })
  taxCode!: string | null;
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

  @ApiProperty({ type: BuyerProfileResponseDto, nullable: true })
  buyerProfile!: BuyerProfileResponseDto | null;

  @ApiProperty({ type: VendorProfileResponseDto, nullable: true })
  vendorProfile!: VendorProfileResponseDto | null;
}
