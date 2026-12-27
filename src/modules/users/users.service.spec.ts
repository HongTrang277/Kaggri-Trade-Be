import { ValidationPipe } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import {
  AccountStatus,
  BuyerKycStatus,
  BuyerType,
  UserRole,
} from '../../generated/prisma/enums.js';
import type { PrismaService } from '../../database/prisma.service.js';
import { UpdateProfileDto } from './dto/update-profile.dto.js';
import { UsersService } from './users.service.js';

describe('UsersService', () => {
  it('returns only the requested safe profile fields', async () => {
    const profile = {
      id: '793a3365-9a33-4c4a-91af-3a1d94692420',
      email: 'buyer@example.com',
      fullName: 'Buyer',
      phone: null,
      role: UserRole.BUYER,
      accountStatus: AccountStatus.ACTIVE,
      buyerProfile: { buyerType: BuyerType.INDIVIDUAL },
      vendorProfile: null,
    };
    const database = {
      user: { findUnique: vi.fn().mockResolvedValue(profile) },
    } as unknown as PrismaService;

    const result = await new UsersService(database).getMyProfile(profile.id);
    expect(result).toEqual(profile);
    expect(result).not.toHaveProperty('passwordHash');
  });

  it('does not let an individual Buyer update business-only fields', async () => {
    const database = {
      user: {
        findUnique: vi.fn().mockResolvedValue({
          role: UserRole.BUYER,
          buyerProfile: { id: 'bp-1', buyerType: BuyerType.INDIVIDUAL, kycStatus: BuyerKycStatus.UNVERIFIED },
        }),
      },
    } as unknown as PrismaService;

    await expect(
      new UsersService(database).updateMyProfile('user-id', { companyName: 'Not Allowed' }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN', status: 403 });
  });

  it('locks legal identity fields after buyer KYC is verified', async () => {
    const database = {
      user: {
        findUnique: vi.fn().mockResolvedValue({
          role: UserRole.BUYER,
          buyerProfile: { id: 'bp-1', buyerType: BuyerType.BUSINESS, kycStatus: BuyerKycStatus.VERIFIED },
        }),
      },
    } as unknown as PrismaService;

    await expect(
      new UsersService(database).updateMyProfile('user-id', { taxCode: '0312345678' }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN', status: 403 });
  });

  it('rejects attempts to update role or accountStatus at DTO validation', async () => {
    const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });
    await expect(
      pipe.transform(
        { fullName: 'Allowed Name', role: UserRole.ADMIN, accountStatus: AccountStatus.ACTIVE },
        { type: 'body', metatype: UpdateProfileDto },
      ),
    ).rejects.toMatchObject({ status: 400 });
  });
});
