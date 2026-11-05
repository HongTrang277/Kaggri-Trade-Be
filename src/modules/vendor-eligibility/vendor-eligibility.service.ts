import { HttpStatus, Injectable } from '@nestjs/common';
import { AccountStatus, VendorAgreementStatus, VendorApplicationStatus } from '../../generated/prisma/enums.js';
import { AppException } from '../../common/errors/app.exception.js';
import { ErrorCode } from '../../common/errors/error-code.js';
import { PrismaService } from '../../database/prisma.service.js';

@Injectable()
export class VendorEligibilityService {
  constructor(private readonly prisma: PrismaService) {}

  async getEligibility(vendorUserId: string) {
    const now = new Date();
    const vendor = await this.prisma.vendorProfile.findUnique({
      where: { userId: vendorUserId },
      include: {
        user: { select: { accountStatus: true } },
        applications: { where: { status: VendorApplicationStatus.APPROVED }, select: { id: true }, take: 1 },
        agreements: {
          where: { status: VendorAgreementStatus.SIGNED, AND: [{ OR: [{ effectiveFrom: null }, { effectiveFrom: { lte: now } }] }, { OR: [{ effectiveUntil: null }, { effectiveUntil: { gt: now } }] }] },
          select: { id: true }, take: 1,
        },
      },
    });
    const requirements = {
      applicationApproved: !!vendor?.applications.length,
      agreementSigned: !!vendor?.agreements.length,
      accountActive: vendor?.user.accountStatus === AccountStatus.ACTIVE,
    };
    const reasons: string[] = [];
    if (!requirements.applicationApproved) reasons.push('APPLICATION_NOT_APPROVED');
    if (!requirements.agreementSigned) reasons.push('AGREEMENT_NOT_SIGNED_OR_ACTIVE');
    if (!requirements.accountActive) reasons.push('ACCOUNT_NOT_ACTIVE');
    return { eligible: Object.values(requirements).every(Boolean), requirements, reasons };
  }

  async assertCanSell(vendorUserId: string): Promise<void> {
    const result = await this.getEligibility(vendorUserId);
    if (!result.eligible) throw new AppException(ErrorCode.VENDOR_NOT_ELIGIBLE, 'Vendor is not eligible to sell', HttpStatus.FORBIDDEN, { reasons: result.reasons });
  }
}
