import { HttpStatus, Injectable } from '@nestjs/common';
import { BuyerType, UserRole } from '../../generated/prisma/enums.js';
import { PrismaService } from '../../database/prisma.service.js';
import { AppException } from '../../common/errors/app.exception.js';
import { ErrorCode } from '../../common/errors/error-code.js';
import type { UpdateProfileDto } from './dto/update-profile.dto.js';

const profileSelect = {
  id: true,
  email: true,
  fullName: true,
  phone: true,
  role: true,
  accountStatus: true,
  createdAt: true,
  updatedAt: true,
  buyerProfile: {
    select: {
      id: true,
      buyerType: true,
      companyName: true,
      taxCode: true,
      createdAt: true,
      updatedAt: true,
    },
  },
  vendorProfile: {
    select: {
      id: true,
      displayName: true,
      approvalStatus: true,
      createdAt: true,
      updatedAt: true,
    },
  },
} as const;

@Injectable()
export class UsersService {
  constructor(private readonly prisma: PrismaService) {}

  async getMyProfile(userId: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: profileSelect });
    if (!user) {
      throw new AppException(ErrorCode.RESOURCE_NOT_FOUND, 'User not found', HttpStatus.NOT_FOUND);
    }
    return user;
  }

  async updateMyProfile(userId: string, dto: UpdateProfileDto) {
    const current = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { role: true, buyerProfile: { select: { buyerType: true } } },
    });
    if (!current) {
      throw new AppException(ErrorCode.RESOURCE_NOT_FOUND, 'User not found', HttpStatus.NOT_FOUND);
    }

    const updatesBusinessData = dto.companyName !== undefined || dto.taxCode !== undefined;
    if (
      updatesBusinessData &&
      (current.role !== UserRole.BUYER || current.buyerProfile?.buyerType !== BuyerType.BUSINESS)
    ) {
      throw new AppException(
        ErrorCode.FORBIDDEN,
        'Company name and tax code can only be updated by business Buyers',
        HttpStatus.FORBIDDEN,
      );
    }

    await this.prisma.$transaction(async (transaction) => {
      if (dto.fullName !== undefined || dto.phone !== undefined) {
        await transaction.user.update({
          where: { id: userId },
          data: {
            ...(dto.fullName !== undefined ? { fullName: dto.fullName } : {}),
            ...(dto.phone !== undefined ? { phone: dto.phone } : {}),
          },
        });
      }
      if (updatesBusinessData) {
        await transaction.buyerProfile.update({
          where: { userId },
          data: {
            ...(dto.companyName !== undefined ? { companyName: dto.companyName } : {}),
            ...(dto.taxCode !== undefined ? { taxCode: dto.taxCode } : {}),
          },
        });
      }
    });

    return this.getMyProfile(userId);
  }
}
