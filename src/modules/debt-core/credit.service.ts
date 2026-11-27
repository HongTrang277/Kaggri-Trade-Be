import { HttpStatus, Injectable } from '@nestjs/common';
import { AppException } from '../../common/errors/app.exception.js';
import { ErrorCode } from '../../common/errors/error-code.js';
import { PrismaService } from '../../database/prisma.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import {
  AccountStatus,
  BuyerType,
  CreditAccountStatus,
  CreditApplicationStatus,
  CreditDueAnchor,
  DebtPaymentMode,
  OrderActorType,
  UserRole,
} from '../../generated/prisma/enums.js';
import type { PrismaTransactionClient } from '../cart/contracts/checkout-quote.contract.js';
import { CreditReservationService, toSafeVndNumber } from './credit-reservation.service.js';
import { lockCreditAccounts } from './debt-lock.js';
import type {
  AcceptCreditPolicyDto,
  AdminCreditAccountQueryDto,
  AdminCreditApplicationQueryDto,
  ApproveCreditApplicationDto,
  CreateCreditApplicationDto,
  CreditPolicyFieldsDto,
  RejectCreditApplicationDto,
  UpdateCreditAccountDto,
} from './dto/credit.dto.js';

export interface CreditPolicySummaryDto {
  id: string;
  versionNo: number;
  creditLimitVnd: number;
  minUpfrontBps: number;
  depositOnReceiptAllowed: boolean;
  minReceiptDepositBps: number;
  partialCreditAllowed: boolean;
  fullCreditAllowed: boolean;
  allowedModes: DebtPaymentMode[];
  termDays: number;
  dueAnchor: CreditDueAnchor;
  effectiveFrom: string;
  effectiveTo: string | null;
  acceptedAt: string | null;
  overdueBlock: boolean;
  graceMinutes: number;
  rejectionReason: string | null;
}

export interface BuyerCreditAccountResponseDto {
  id: string | null;
  vendorId: string;
  vendorName: string | null;
  status: CreditAccountStatus | 'NOT_APPLIED';
  applicationStatus: CreditApplicationStatus | null;
  creditLimitVnd: number;
  outstandingAmountVnd: number;
  reservedAmountVnd: number;
  availableCreditVnd: number;
  overdueAmountVnd: number;
  policy: CreditPolicySummaryDto | null;
  blockedReasons: string[];
  allowedActions: string[];
  version: number;
}

function buildAllowedModes(policy: {
  depositOnReceiptAllowed: boolean;
  partialCreditAllowed: boolean;
  fullCreditAllowed: boolean;
}): DebtPaymentMode[] {
  const modes: DebtPaymentMode[] = [DebtPaymentMode.FULL_PAYMENT];
  if (policy.depositOnReceiptAllowed) modes.push(DebtPaymentMode.DEPOSIT_ON_RECEIPT);
  if (policy.partialCreditAllowed) modes.push(DebtPaymentMode.PARTIAL_CREDIT);
  if (policy.fullCreditAllowed) modes.push(DebtPaymentMode.FULL_CREDIT);
  return modes;
}

function mapPolicySummary(policy: {
  id: string;
  versionNo: number;
  creditLimitVnd: bigint;
  minUpfrontBps: number;
  depositOnReceiptAllowed: boolean;
  minReceiptDepositBps: number;
  partialCreditAllowed: boolean;
  fullCreditAllowed: boolean;
  termDays: number;
  dueAnchor: CreditDueAnchor;
  effectiveFrom: Date;
  effectiveTo: Date | null;
  acceptedAt: Date | null;
  overdueBlock: boolean;
  graceMinutes: number;
  rejectionReason?: string | null;
}): CreditPolicySummaryDto {
  return {
    id: policy.id,
    versionNo: policy.versionNo,
    creditLimitVnd: toSafeVndNumber(policy.creditLimitVnd),
    minUpfrontBps: policy.minUpfrontBps,
    depositOnReceiptAllowed: policy.depositOnReceiptAllowed,
    minReceiptDepositBps: policy.minReceiptDepositBps,
    partialCreditAllowed: policy.partialCreditAllowed,
    fullCreditAllowed: policy.fullCreditAllowed,
    allowedModes: buildAllowedModes(policy),
    termDays: policy.termDays,
    dueAnchor: policy.dueAnchor,
    effectiveFrom: policy.effectiveFrom.toISOString(),
    effectiveTo: policy.effectiveTo ? policy.effectiveTo.toISOString() : null,
    acceptedAt: policy.acceptedAt ? policy.acceptedAt.toISOString() : null,
    overdueBlock: policy.overdueBlock,
    graceMinutes: policy.graceMinutes,
    rejectionReason: policy.rejectionReason ?? null,
  };
}

function mapApplicationDto(app: any) {
  return {
    id: app.id,
    buyerId: app.buyerId,
    vendorId: app.vendorId,
    requestedLimitVnd: toSafeVndNumber(app.requestedLimitVnd),
    purpose: app.purpose,
    verificationRef: app.verificationRef,
    status: app.status,
    reviewedByUserId: app.reviewedByUserId ?? null,
    reviewedAt: app.reviewedAt ? app.reviewedAt.toISOString() : null,
    reviewReason: app.reviewReason ?? null,
    approvedPolicyId: app.approvedPolicyId ?? null,
    approvedPolicy: app.approvedPolicy ? mapPolicySummary(app.approvedPolicy) : null,
    version: app.version,
    createdAt: app.createdAt.toISOString(),
    updatedAt: app.updatedAt.toISOString(),
    ...(app.vendor
      ? {
          vendor: {
            id: app.vendor.id,
            displayName: app.vendor.displayName ?? null,
          },
        }
      : {}),
    ...(app.buyer
      ? {
          buyer: {
            id: app.buyer.id,
            email: app.buyer.email,
            fullName: app.buyer.fullName,
            phone: app.buyer.phone ?? null,
            accountStatus: app.buyer.accountStatus,
            buyerProfile: app.buyer.buyerProfile ?? null,
          },
        }
      : {}),
    ...(app.reviewedBy
      ? {
          reviewedBy: {
            id: app.reviewedBy.id,
            email: app.reviewedBy.email,
            fullName: app.reviewedBy.fullName,
          },
        }
      : {}),
  };
}

@Injectable()
export class CreditService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reservationService: CreditReservationService,
  ) {}

  private async requireVendorProfile(
    vendorUserId: string,
    client: PrismaTransactionClient | PrismaService = this.prisma,
  ) {
    const vendor = await client.vendorProfile.findUnique({
      where: { userId: vendorUserId },
      select: { id: true, userId: true, displayName: true },
    });
    if (!vendor) {
      throw new AppException(
        ErrorCode.FORBIDDEN,
        'Không tìm thấy hồ sơ nhà cung cấp cho tài khoản này',
        HttpStatus.FORBIDDEN,
      );
    }
    return vendor;
  }

  /**
   * Đảm bảo hàng singleton ngân sách tín dụng ('GLOBAL') tồn tại (chỉ phục vụ tương thích/giám sát).
   */
  async ensureBudget(tx?: PrismaTransactionClient) {
    return this.reservationService.ensureBudgetRow(tx ?? this.prisma);
  }

  /**
   * Lấy tổng quan tài khoản tín dụng của Buyer theo từng nhà cung cấp (không bao giờ trả 404 khi chưa đăng ký).
   */
  async getBuyerCreditAccount(
    buyerId: string,
    vendorId: string,
    client: PrismaTransactionClient | PrismaService = this.prisma,
  ): Promise<BuyerCreditAccountResponseDto> {
    const [account, latestApplication, vendor] = await Promise.all([
      client.creditAccount.findUnique({
        where: { buyerId_vendorId: { buyerId, vendorId } },
        include: {
          vendor: { select: { id: true, displayName: true } },
          activePolicyVersion: true,
          policyVersions: {
            orderBy: { versionNo: 'desc' },
            take: 1,
          },
        },
      }),
      client.creditApplication.findFirst({
        where: { buyerId, vendorId },
        orderBy: { createdAt: 'desc' },
        select: { status: true },
      }),
      client.vendorProfile.findUnique({
        where: { id: vendorId },
        select: { id: true, displayName: true },
      }),
    ]);

    const vendorName = account?.vendor?.displayName ?? vendor?.displayName ?? null;
    const applicationStatus = latestApplication?.status ?? null;
    const hasOpenApplication =
      applicationStatus === CreditApplicationStatus.SUBMITTED ||
      applicationStatus === CreditApplicationStatus.UNDER_REVIEW;

    if (!account) {
      return {
        id: null,
        vendorId,
        vendorName,
        status: 'NOT_APPLIED',
        applicationStatus,
        creditLimitVnd: 0,
        outstandingAmountVnd: 0,
        reservedAmountVnd: 0,
        availableCreditVnd: 0,
        overdueAmountVnd: 0,
        policy: null,
        blockedReasons: ['CREDIT_NOT_APPROVED'],
        allowedActions: hasOpenApplication ? [] : ['APPLY_CREDIT'],
        version: 0,
      };
    }

    const now = new Date();
    const latestPolicy = account.policyVersions[0] ?? null;
    const displayPolicy =
      account.status === CreditAccountStatus.PENDING_ACCEPTANCE
        ? (latestPolicy ?? account.activePolicyVersion)
        : (account.activePolicyVersion ?? latestPolicy);

    const graceMinutes = displayPolicy?.graceMinutes ?? 0;

    const [exposure, overdueAmountVnd] = await Promise.all([
      this.reservationService.computeAccountExposure(client, account.id, buyerId),
      this.reservationService.computeOverdueAmountVnd(client, account.id, graceMinutes, now),
    ]);

    const creditLimitVnd = toSafeVndNumber(account.creditLimitVnd);
    const availableCreditVnd = Math.max(0, creditLimitVnd - exposure.totalExposureVnd);

    const isPolicyExpired = Boolean(
      displayPolicy?.effectiveTo && displayPolicy.effectiveTo <= now,
    );
    const effectiveStatus: CreditAccountStatus =
      account.status === CreditAccountStatus.ACTIVE && isPolicyExpired
        ? CreditAccountStatus.EXPIRED
        : account.status;

    const blockedReasons: string[] = [];
    if (effectiveStatus === CreditAccountStatus.PENDING_ACCEPTANCE) {
      blockedReasons.push('POLICY_NOT_ACCEPTED');
    } else if (effectiveStatus === CreditAccountStatus.SUSPENDED) {
      blockedReasons.push('CREDIT_SUSPENDED');
    } else if (effectiveStatus === CreditAccountStatus.EXPIRED) {
      blockedReasons.push('CREDIT_NOT_APPROVED');
    } else if (effectiveStatus === CreditAccountStatus.ACTIVE) {
      if (displayPolicy?.overdueBlock && overdueAmountVnd > 0) {
        blockedReasons.push('OVERDUE_DEBT');
      }
      if (displayPolicy && displayPolicy.effectiveFrom > now) {
        blockedReasons.push('POLICY_NOT_EFFECTIVE');
      }
    }

    const allowedActions: string[] = [];
    if (
      effectiveStatus === CreditAccountStatus.PENDING_ACCEPTANCE &&
      displayPolicy &&
      !displayPolicy.acceptedAt &&
      !isPolicyExpired
    ) {
      allowedActions.push('ACCEPT_POLICY');
    }
    if (effectiveStatus === CreditAccountStatus.ACTIVE && blockedReasons.length === 0) {
      allowedActions.push('CHECKOUT');
    }
    if (exposure.outstandingAmountVnd > 0) {
      allowedActions.push('PAY_DEBT');
    }
    if (!hasOpenApplication && effectiveStatus !== CreditAccountStatus.PENDING_ACCEPTANCE) {
      allowedActions.push('APPLY_CREDIT');
    }

    return {
      id: account.id,
      vendorId,
      vendorName,
      status: effectiveStatus,
      applicationStatus,
      creditLimitVnd,
      outstandingAmountVnd: exposure.outstandingAmountVnd,
      reservedAmountVnd: exposure.reservedAmountVnd,
      availableCreditVnd,
      overdueAmountVnd,
      policy: displayPolicy ? mapPolicySummary(displayPolicy) : null,
      blockedReasons,
      allowedActions,
      version: account.version,
    };
  }

  /**
   * Buyer xem danh sách tài khoản tín dụng của mình trên các nhà cung cấp (hoặc lọc theo vendorId).
   */
  async listBuyerCreditAccounts(
    buyerId: string,
    vendorId?: string,
  ): Promise<BuyerCreditAccountResponseDto[]> {
    if (vendorId) {
      return [await this.getBuyerCreditAccount(buyerId, vendorId)];
    }

    const accounts = await this.prisma.creditAccount.findMany({
      where: { buyerId },
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
      select: { vendorId: true },
    });

    return Promise.all(
      accounts.map((acc) => this.getBuyerCreditAccount(buyerId, acc.vendorId)),
    );
  }

  /**
   * Buyer gửi hồ sơ đăng ký cấp hạn mức mua chịu tới một nhà cung cấp cụ thể.
   */
  async applyForCredit(buyerId: string, dto: CreateCreditApplicationDto) {
    if (!Number.isSafeInteger(dto.requestedLimitVnd) || dto.requestedLimitVnd <= 0) {
      throw new AppException(
        ErrorCode.INVALID_AMOUNT,
        'Hạn mức đề nghị phải là số nguyên dương',
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }

    const [user, vendor] = await Promise.all([
      this.prisma.user.findUnique({
        where: { id: buyerId },
        include: { buyerProfile: true },
      }),
      this.prisma.vendorProfile.findUnique({
        where: { id: dto.vendorId },
        select: { id: true, displayName: true },
      }),
    ]);

    if (!user) {
      throw new AppException(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Không tìm thấy tài khoản người mua',
        HttpStatus.NOT_FOUND,
      );
    }

    if (!vendor) {
      throw new AppException(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Không tìm thấy nhà cung cấp',
        HttpStatus.NOT_FOUND,
      );
    }

    if (user.role !== UserRole.BUYER) {
      throw new AppException(
        ErrorCode.FORBIDDEN,
        'Chỉ tài khoản Buyer mới được phép đăng ký hạn mức mua chịu',
        HttpStatus.FORBIDDEN,
      );
    }

    if (user.accountStatus === AccountStatus.SUSPENDED) {
      throw new AppException(
        ErrorCode.ACCOUNT_SUSPENDED,
        'Tài khoản đang bị tạm khóa',
        HttpStatus.FORBIDDEN,
      );
    }

    if (user.accountStatus !== AccountStatus.ACTIVE) {
      throw new AppException(
        ErrorCode.FORBIDDEN,
        'Tài khoản người mua chưa ở trạng thái hoạt động',
        HttpStatus.FORBIDDEN,
      );
    }

    if (!user.buyerProfile) {
      throw new AppException(
        ErrorCode.FORBIDDEN,
        'Người mua cần hoàn thiện hồ sơ trước khi đăng ký tín dụng',
        HttpStatus.FORBIDDEN,
      );
    }

    const verificationRef = dto.verificationRef.trim();
    const purpose = dto.purpose.trim();

    if (!purpose) {
      throw new AppException(
        ErrorCode.VALIDATION_ERROR,
        'Mục đích sử dụng hạn mức không được để trống',
        HttpStatus.BAD_REQUEST,
      );
    }

    if (user.buyerProfile.buyerType === BuyerType.INDIVIDUAL && !verificationRef) {
      throw new AppException(
        ErrorCode.REQUIRED_DOCUMENT_MISSING,
        'Khách hàng cá nhân cần cung cấp mã tham chiếu xác minh (verificationRef)',
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }

    return this.prisma.$transaction(async (tx) => {
      const existingOpen = await tx.creditApplication.findFirst({
        where: {
          buyerId,
          vendorId: dto.vendorId,
          status: {
            in: [CreditApplicationStatus.SUBMITTED, CreditApplicationStatus.UNDER_REVIEW],
          },
        },
        select: { id: true },
      });

      if (existingOpen) {
        throw new AppException(
          ErrorCode.DUPLICATE_APPLICATION,
          'Bạn đã có một hồ sơ đăng ký mua chịu đang chờ xét duyệt tại nhà cung cấp này',
          HttpStatus.CONFLICT,
          { existingApplicationId: existingOpen.id },
        );
      }

      const created = await tx.creditApplication.create({
        data: {
          buyerId,
          vendorId: dto.vendorId,
          requestedLimitVnd: BigInt(dto.requestedLimitVnd),
          purpose,
          verificationRef,
          status: CreditApplicationStatus.SUBMITTED,
        },
        include: {
          approvedPolicy: true,
          vendor: { select: { id: true, displayName: true } },
        },
      });

      await tx.debtAuditEvent.create({
        data: {
          actorUserId: buyerId,
          actorType: OrderActorType.BUYER,
          action: 'CREDIT_APPLICATION_SUBMITTED',
          objectType: 'CreditApplication',
          objectId: created.id,
          afterData: {
            vendorId: dto.vendorId,
            requestedLimitVnd: dto.requestedLimitVnd,
            verificationRef,
            status: created.status,
          },
        },
      });

      return mapApplicationDto(created);
    });
  }

  /**
   * Buyer xem chi tiết một hồ sơ đăng ký mua chịu của mình.
   */
  async getBuyerApplication(buyerId: string, applicationId: string) {
    const application = await this.prisma.creditApplication.findUnique({
      where: { id: applicationId },
      include: {
        approvedPolicy: true,
        vendor: { select: { id: true, displayName: true } },
      },
    });

    if (!application) {
      throw new AppException(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Không tìm thấy hồ sơ đăng ký mua chịu',
        HttpStatus.NOT_FOUND,
      );
    }

    if (application.buyerId !== buyerId) {
      throw new AppException(
        ErrorCode.FORBIDDEN,
        'Bạn không có quyền truy cập hồ sơ đăng ký này',
        HttpStatus.FORBIDDEN,
      );
    }

    return mapApplicationDto(application);
  }

  /**
   * Buyer xem danh sách hồ sơ đăng ký mua chịu của mình.
   */
  async listBuyerApplications(buyerId: string) {
    const applications = await this.prisma.creditApplication.findMany({
      where: { buyerId },
      include: {
        approvedPolicy: true,
        vendor: { select: { id: true, displayName: true } },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });

    return applications.map(mapApplicationDto);
  }

  /**
   * Buyer xác nhận chấp nhận phiên bản chính sách tín dụng để kích hoạt tài khoản ACTIVE với Vendor.
   */
  async acceptPolicy(buyerId: string, dto: AcceptCreditPolicyDto) {
    if (dto.accepted !== true) {
      throw new AppException(
        ErrorCode.SIGNATURE_CONSENT_REQUIRED,
        'Bạn phải xác nhận đồng ý điều khoản chính sách tín dụng',
        HttpStatus.BAD_REQUEST,
      );
    }

    await this.prisma.$transaction(async (tx) => {
      const accountLookup = await tx.creditAccount.findUnique({
        where: { buyerId_vendorId: { buyerId, vendorId: dto.vendorId } },
        select: { id: true },
      });

      if (!accountLookup) {
        throw new AppException(
          ErrorCode.RESOURCE_NOT_FOUND,
          'Không tìm thấy tài khoản tín dụng của người mua tại nhà cung cấp này',
          HttpStatus.NOT_FOUND,
        );
      }

      await lockCreditAccounts(tx, [accountLookup.id]);

      const account = await tx.creditAccount.findUniqueOrThrow({
        where: { id: accountLookup.id },
      });

      if (account.version !== dto.version) {
        throw new AppException(
          ErrorCode.STALE_VERSION,
          'Phiên bản tài khoản tín dụng đã thay đổi, vui lòng tải lại',
          HttpStatus.CONFLICT,
        );
      }

      const policy = await tx.creditPolicyVersion.findUnique({
        where: { id: dto.policyVersionId },
      });

      if (!policy) {
        throw new AppException(
          ErrorCode.RESOURCE_NOT_FOUND,
          'Không tìm thấy phiên bản chính sách tín dụng',
          HttpStatus.NOT_FOUND,
        );
      }

      if (policy.accountId !== account.id) {
        throw new AppException(
          ErrorCode.FORBIDDEN,
          'Phiên bản chính sách không thuộc tài khoản tín dụng của bạn',
          HttpStatus.FORBIDDEN,
        );
      }

      if (policy.acceptedAt) {
        throw new AppException(
          ErrorCode.INVALID_TRANSITION,
          'Phiên bản chính sách này đã được chấp nhận trước đó',
          HttpStatus.CONFLICT,
        );
      }

      const now = new Date();
      if (policy.effectiveTo && policy.effectiveTo <= now) {
        throw new AppException(
          ErrorCode.INVALID_POLICY,
          'Phiên bản chính sách tín dụng đã hết hiệu lực',
          HttpStatus.CONFLICT,
        );
      }

      await tx.creditPolicyVersion.update({
        where: { id: policy.id },
        data: {
          acceptedAt: now,
          acceptedByUserId: buyerId,
        },
      });

      await tx.creditAccount.update({
        where: { id: account.id },
        data: {
          status: CreditAccountStatus.ACTIVE,
          activePolicyVersionId: policy.id,
          creditLimitVnd: policy.creditLimitVnd,
          suspendedReason: null,
          version: { increment: 1 },
        },
      });

      await tx.debtAuditEvent.create({
        data: {
          actorUserId: buyerId,
          actorType: OrderActorType.BUYER,
          action: 'CREDIT_POLICY_ACCEPTED',
          objectType: 'CreditAccount',
          objectId: account.id,
          beforeData: {
            status: account.status,
            activePolicyVersionId: account.activePolicyVersionId,
            creditLimitVnd: toSafeVndNumber(account.creditLimitVnd),
          },
          afterData: {
            vendorId: dto.vendorId,
            status: CreditAccountStatus.ACTIVE,
            activePolicyVersionId: policy.id,
            policyVersionNo: policy.versionNo,
            creditLimitVnd: toSafeVndNumber(policy.creditLimitVnd),
          },
        },
      });
    });

    return this.getBuyerCreditAccount(buyerId, dto.vendorId);
  }

  // =========================================================================
  // VENDOR MANAGER METHODS (Chủ sở hữu cấp & quản lý hạn mức mua chịu)
  // =========================================================================

  /**
   * Vendor xem danh sách hồ sơ đăng ký mua chịu gửi tới cửa hàng của mình.
   */
  async listVendorApplications(vendorUserId: string, query: AdminCreditApplicationQueryDto) {
    const vendor = await this.requireVendorProfile(vendorUserId);
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const where: Prisma.CreditApplicationWhereInput = { vendorId: vendor.id };

    if (query.status) where.status = query.status;
    if (query.buyerId) where.buyerId = query.buyerId;

    const [total, items] = await Promise.all([
      this.prisma.creditApplication.count({ where }),
      this.prisma.creditApplication.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        include: {
          buyer: {
            select: {
              id: true,
              email: true,
              fullName: true,
              phone: true,
              accountStatus: true,
              buyerProfile: true,
            },
          },
          reviewedBy: {
            select: { id: true, email: true, fullName: true },
          },
          approvedPolicy: true,
        },
      }),
    ]);

    return {
      items: items.map(mapApplicationDto),
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    };
  }

  /**
   * Vendor xem chi tiết hồ sơ đăng ký mua chịu thuộc cửa hàng của mình.
   */
  async getVendorApplicationDetail(vendorUserId: string, applicationId: string) {
    const vendor = await this.requireVendorProfile(vendorUserId);
    const application = await this.prisma.creditApplication.findUnique({
      where: { id: applicationId },
      include: {
        buyer: {
          select: {
            id: true,
            email: true,
            fullName: true,
            phone: true,
            accountStatus: true,
            buyerProfile: true,
          },
        },
        reviewedBy: {
          select: { id: true, email: true, fullName: true },
        },
        approvedPolicy: true,
      },
    });

    if (!application) {
      throw new AppException(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Không tìm thấy hồ sơ đăng ký mua chịu',
        HttpStatus.NOT_FOUND,
      );
    }

    if (application.vendorId !== vendor.id) {
      throw new AppException(
        ErrorCode.FORBIDDEN,
        'Bạn không có quyền truy cập hồ sơ đăng ký của nhà cung cấp khác',
        HttpStatus.FORBIDDEN,
      );
    }

    const creditAccount = await this.getBuyerCreditAccount(application.buyerId, vendor.id);

    return {
      ...mapApplicationDto(application),
      creditAccount,
    };
  }

  /**
   * Vendor phê duyệt hồ sơ: tạo/cập nhật CreditAccount (buyerId, vendorId) ở trạng thái PENDING_ACCEPTANCE
   * và ban hành CreditPolicyVersion mới.
   */
  async approveApplication(
    vendorUserId: string,
    applicationId: string,
    dto: ApproveCreditApplicationDto,
  ) {
    const vendor = await this.requireVendorProfile(vendorUserId);

    if (dto.depositOnReceiptAllowed === false && !dto.reason?.trim()) {
      throw new AppException(
        ErrorCode.VALIDATION_ERROR,
        'Phải nêu lý do khi không cấp quyền đặt cọc',
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }

    const { effectiveFromDate, effectiveToDate } = this.validatePolicyFields(dto, true);
    const reasonText = dto.reason?.trim() || null;

    return this.prisma.$transaction(async (tx) => {
      const app = await tx.creditApplication.findUnique({
        where: { id: applicationId },
      });

      if (!app) {
        throw new AppException(
          ErrorCode.RESOURCE_NOT_FOUND,
          'Không tìm thấy hồ sơ đăng ký mua chịu',
          HttpStatus.NOT_FOUND,
        );
      }

      if (app.vendorId !== vendor.id) {
        throw new AppException(
          ErrorCode.FORBIDDEN,
          'Bạn không có quyền phê duyệt hồ sơ của nhà cung cấp khác',
          HttpStatus.FORBIDDEN,
        );
      }

      if (
        app.status !== CreditApplicationStatus.SUBMITTED &&
        app.status !== CreditApplicationStatus.UNDER_REVIEW
      ) {
        throw new AppException(
          ErrorCode.INVALID_TRANSITION,
          `Không thể phê duyệt hồ sơ đang ở trạng thái ${app.status}`,
          HttpStatus.CONFLICT,
        );
      }

      if (app.version !== dto.version) {
        throw new AppException(
          ErrorCode.STALE_VERSION,
          'Hồ sơ đã bị thay đổi bởi thao tác khác, vui lòng tải lại',
          HttpStatus.CONFLICT,
        );
      }

      let account = await tx.creditAccount.findUnique({
        where: { buyerId_vendorId: { buyerId: app.buyerId, vendorId: vendor.id } },
      });

      if (!account) {
        account = await tx.creditAccount.create({
          data: {
            buyerId: app.buyerId,
            vendorId: vendor.id,
            status: CreditAccountStatus.PENDING_ACCEPTANCE,
            creditLimitVnd: 0n,
          },
        });
      } else {
        await lockCreditAccounts(tx, [account.id]);
        account = await tx.creditAccount.update({
          where: { id: account.id },
          data: {
            status: CreditAccountStatus.PENDING_ACCEPTANCE,
            version: { increment: 1 },
          },
        });
      }

      const latestPolicy = await tx.creditPolicyVersion.findFirst({
        where: { accountId: account.id },
        orderBy: { versionNo: 'desc' },
        select: { versionNo: true },
      });

      const nextVersionNo = (latestPolicy?.versionNo ?? 0) + 1;

      const policy = await tx.creditPolicyVersion.create({
        data: {
          accountId: account.id,
          versionNo: nextVersionNo,
          creditLimitVnd: BigInt(dto.creditLimitVnd),
          minUpfrontBps: dto.minUpfrontBps,
          depositOnReceiptAllowed: dto.depositOnReceiptAllowed,
          minReceiptDepositBps: dto.minReceiptDepositBps,
          partialCreditAllowed: dto.partialCreditAllowed,
          fullCreditAllowed: dto.fullCreditAllowed,
          termDays: dto.termDays,
          dueAnchor: CreditDueAnchor.ACCEPTED_AT,
          effectiveFrom: effectiveFromDate,
          effectiveTo: effectiveToDate,
          approvedByUserId: vendorUserId,
          overdueBlock: dto.overdueBlock,
          graceMinutes: dto.graceMinutes,
          rejectionReason: dto.depositOnReceiptAllowed === false ? reasonText : null,
        },
      });

      const now = new Date();
      const updatedCount = await tx.creditApplication.updateMany({
        where: {
          id: applicationId,
          version: dto.version,
          status: {
            in: [CreditApplicationStatus.SUBMITTED, CreditApplicationStatus.UNDER_REVIEW],
          },
        },
        data: {
          status: CreditApplicationStatus.APPROVED,
          reviewedByUserId: vendorUserId,
          reviewedAt: now,
          reviewReason: reasonText,
          approvedPolicyId: policy.id,
          version: { increment: 1 },
        },
      });

      if (updatedCount.count === 0) {
        throw new AppException(
          ErrorCode.STALE_VERSION,
          'Hồ sơ đã bị thay đổi đồng thời, vui lòng tải lại',
          HttpStatus.CONFLICT,
        );
      }

      const updatedApplication = await tx.creditApplication.findUniqueOrThrow({
        where: { id: applicationId },
        include: { approvedPolicy: true },
      });

      await tx.debtAuditEvent.create({
        data: {
          actorUserId: vendorUserId,
          actorType: OrderActorType.VENDOR,
          action: 'CREDIT_APPLICATION_APPROVED',
          objectType: 'CreditApplication',
          objectId: applicationId,
          reason: reasonText,
          beforeData: {
            status: app.status,
            version: app.version,
          },
          afterData: {
            status: updatedApplication.status,
            vendorId: vendor.id,
            accountId: account.id,
            policyVersionId: policy.id,
            policyVersionNo: policy.versionNo,
            creditLimitVnd: dto.creditLimitVnd,
            depositOnReceiptAllowed: dto.depositOnReceiptAllowed,
          },
        },
      });

      return {
        application: mapApplicationDto(updatedApplication),
        account: {
          id: account.id,
          buyerId: account.buyerId,
          vendorId: account.vendorId,
          status: account.status,
          creditLimitVnd: toSafeVndNumber(account.creditLimitVnd),
          activePolicyVersionId: account.activePolicyVersionId ?? null,
          version: account.version,
        },
        policy: mapPolicySummary(policy),
      };
    });
  }

  /**
   * Vendor từ chối hồ sơ đăng ký mua chịu (bắt buộc lý do và kiểm tra optimistic version).
   */
  async rejectApplication(
    vendorUserId: string,
    applicationId: string,
    dto: RejectCreditApplicationDto,
  ) {
    const vendor = await this.requireVendorProfile(vendorUserId);
    const reason = dto.reason.trim();
    if (!reason) {
      throw new AppException(
        ErrorCode.VALIDATION_ERROR,
        'Lý do từ chối hồ sơ không được để trống',
        HttpStatus.BAD_REQUEST,
      );
    }

    return this.prisma.$transaction(async (tx) => {
      const app = await tx.creditApplication.findUnique({
        where: { id: applicationId },
      });

      if (!app) {
        throw new AppException(
          ErrorCode.RESOURCE_NOT_FOUND,
          'Không tìm thấy hồ sơ đăng ký mua chịu',
          HttpStatus.NOT_FOUND,
        );
      }

      if (app.vendorId !== vendor.id) {
        throw new AppException(
          ErrorCode.FORBIDDEN,
          'Bạn không có quyền từ chối hồ sơ của nhà cung cấp khác',
          HttpStatus.FORBIDDEN,
        );
      }

      if (
        app.status !== CreditApplicationStatus.SUBMITTED &&
        app.status !== CreditApplicationStatus.UNDER_REVIEW
      ) {
        throw new AppException(
          ErrorCode.INVALID_TRANSITION,
          `Không thể từ chối hồ sơ đang ở trạng thái ${app.status}`,
          HttpStatus.CONFLICT,
        );
      }

      if (app.version !== dto.version) {
        throw new AppException(
          ErrorCode.STALE_VERSION,
          'Hồ sơ đã bị thay đổi bởi thao tác khác, vui lòng tải lại',
          HttpStatus.CONFLICT,
        );
      }

      const now = new Date();
      const updatedCount = await tx.creditApplication.updateMany({
        where: {
          id: applicationId,
          version: dto.version,
          status: {
            in: [CreditApplicationStatus.SUBMITTED, CreditApplicationStatus.UNDER_REVIEW],
          },
        },
        data: {
          status: CreditApplicationStatus.REJECTED,
          reviewedByUserId: vendorUserId,
          reviewedAt: now,
          reviewReason: reason,
          version: { increment: 1 },
        },
      });

      if (updatedCount.count === 0) {
        throw new AppException(
          ErrorCode.STALE_VERSION,
          'Hồ sơ đã bị thay đổi đồng thời, vui lòng tải lại',
          HttpStatus.CONFLICT,
        );
      }

      const updated = await tx.creditApplication.findUniqueOrThrow({
        where: { id: applicationId },
        include: { approvedPolicy: true },
      });

      await tx.debtAuditEvent.create({
        data: {
          actorUserId: vendorUserId,
          actorType: OrderActorType.VENDOR,
          action: 'CREDIT_APPLICATION_REJECTED',
          objectType: 'CreditApplication',
          objectId: applicationId,
          reason,
          beforeData: { status: app.status, version: app.version },
          afterData: { status: updated.status, version: updated.version },
        },
      });

      return mapApplicationDto(updated);
    });
  }

  /**
   * Vendor xem danh sách tài khoản tín dụng của khách hàng tại cửa hàng mình.
   */
  async listVendorCreditAccounts(vendorUserId: string, query: AdminCreditAccountQueryDto) {
    const vendor = await this.requireVendorProfile(vendorUserId);
    return this.listCreditAccountsInternal({
      ...query,
      vendorId: vendor.id,
    });
  }

  /**
   * Vendor xem chi tiết một tài khoản tín dụng tại cửa hàng mình.
   */
  async getVendorCreditAccountDetail(vendorUserId: string, accountId: string) {
    const vendor = await this.requireVendorProfile(vendorUserId);
    const detail = await this.getCreditAccountDetailInternal(accountId);
    if (detail.vendorId !== vendor.id) {
      throw new AppException(
        ErrorCode.FORBIDDEN,
        'Bạn không có quyền truy cập tài khoản tín dụng của nhà cung cấp khác',
        HttpStatus.FORBIDDEN,
      );
    }
    return detail;
  }

  /**
   * Vendor cập nhật tài khoản tín dụng: SUSPEND, REACTIVATE, hoặc NEW_POLICY.
   */
  async updateVendorCreditAccount(
    vendorUserId: string,
    accountId: string,
    dto: UpdateCreditAccountDto,
  ) {
    const vendor = await this.requireVendorProfile(vendorUserId);
    const reason = dto.reason.trim();
    if (!reason) {
      throw new AppException(
        ErrorCode.VALIDATION_ERROR,
        'Lý do thay đổi không được để trống',
        HttpStatus.BAD_REQUEST,
      );
    }

    let validatedPolicyDates: { effectiveFromDate: Date; effectiveToDate: Date | null } | null =
      null;
    if (dto.action === 'NEW_POLICY') {
      if (!dto.policy) {
        throw new AppException(
          ErrorCode.VALIDATION_ERROR,
          'Thiếu thông tin chính sách mới (policy) cho thao tác NEW_POLICY',
          HttpStatus.BAD_REQUEST,
        );
      }
      validatedPolicyDates = this.validatePolicyFields(dto.policy, false);
    }

    await this.prisma.$transaction(async (tx) => {
      const existing = await tx.creditAccount.findUnique({
        where: { id: accountId },
        select: { id: true, vendorId: true },
      });

      if (!existing) {
        throw new AppException(
          ErrorCode.RESOURCE_NOT_FOUND,
          'Không tìm thấy tài khoản tín dụng',
          HttpStatus.NOT_FOUND,
        );
      }

      if (existing.vendorId !== vendor.id) {
        throw new AppException(
          ErrorCode.FORBIDDEN,
          'Bạn không có quyền cập nhật tài khoản tín dụng của nhà cung cấp khác',
          HttpStatus.FORBIDDEN,
        );
      }

      await lockCreditAccounts(tx, [accountId]);

      const account = await tx.creditAccount.findUniqueOrThrow({
        where: { id: accountId },
        include: { activePolicyVersion: true },
      });

      if (account.version !== dto.version) {
        throw new AppException(
          ErrorCode.STALE_VERSION,
          'Tài khoản tín dụng đã bị thay đổi đồng thời, vui lòng tải lại',
          HttpStatus.CONFLICT,
        );
      }

      const beforeData = {
        status: account.status,
        activePolicyVersionId: account.activePolicyVersionId,
        creditLimitVnd: toSafeVndNumber(account.creditLimitVnd),
        suspendedReason: account.suspendedReason,
      };

      if (dto.action === 'SUSPEND') {
        if (account.status === CreditAccountStatus.SUSPENDED) {
          throw new AppException(
            ErrorCode.INVALID_TRANSITION,
            'Tài khoản tín dụng đã ở trạng thái tạm đình chỉ',
            HttpStatus.CONFLICT,
          );
        }

        const updated = await tx.creditAccount.update({
          where: { id: accountId },
          data: {
            status: CreditAccountStatus.SUSPENDED,
            suspendedReason: reason,
            version: { increment: 1 },
          },
        });

        await tx.debtAuditEvent.create({
          data: {
            actorUserId: vendorUserId,
            actorType: OrderActorType.VENDOR,
            action: 'CREDIT_ACCOUNT_SUSPENDED',
            objectType: 'CreditAccount',
            objectId: accountId,
            reason,
            beforeData,
            afterData: {
              status: updated.status,
              suspendedReason: updated.suspendedReason,
            },
          },
        });
      } else if (dto.action === 'REACTIVATE') {
        if (account.status !== CreditAccountStatus.SUSPENDED) {
          throw new AppException(
            ErrorCode.INVALID_TRANSITION,
            'Chỉ có thể khôi phục tài khoản đang ở trạng thái SUSPENDED',
            HttpStatus.CONFLICT,
          );
        }

        if (!account.activePolicyVersion || !account.activePolicyVersion.acceptedAt) {
          throw new AppException(
            ErrorCode.POLICY_NOT_ACCEPTED,
            'Tài khoản chưa có chính sách đã được Buyer chấp nhận để kích hoạt lại',
            HttpStatus.CONFLICT,
          );
        }

        const now = new Date();
        if (
          account.activePolicyVersion.effectiveTo &&
          account.activePolicyVersion.effectiveTo <= now
        ) {
          throw new AppException(
            ErrorCode.INVALID_POLICY,
            'Chính sách tín dụng hiện tại đã hết hiệu lực, cần ban hành chính sách mới',
            HttpStatus.CONFLICT,
          );
        }

        const updated = await tx.creditAccount.update({
          where: { id: accountId },
          data: {
            status: CreditAccountStatus.ACTIVE,
            suspendedReason: null,
            version: { increment: 1 },
          },
        });

        await tx.debtAuditEvent.create({
          data: {
            actorUserId: vendorUserId,
            actorType: OrderActorType.VENDOR,
            action: 'CREDIT_ACCOUNT_REACTIVATED',
            objectType: 'CreditAccount',
            objectId: accountId,
            reason,
            beforeData,
            afterData: {
              status: updated.status,
              suspendedReason: null,
            },
          },
        });
      } else if (dto.action === 'NEW_POLICY') {
        const policyDto = dto.policy!;
        const latestPolicy = await tx.creditPolicyVersion.findFirst({
          where: { accountId },
          orderBy: { versionNo: 'desc' },
          select: { versionNo: true },
        });
        const nextVersionNo = (latestPolicy?.versionNo ?? 0) + 1;

        const createdPolicy = await tx.creditPolicyVersion.create({
          data: {
            accountId,
            versionNo: nextVersionNo,
            creditLimitVnd: BigInt(policyDto.creditLimitVnd),
            minUpfrontBps: policyDto.minUpfrontBps,
            depositOnReceiptAllowed: policyDto.depositOnReceiptAllowed,
            minReceiptDepositBps: policyDto.minReceiptDepositBps,
            partialCreditAllowed: policyDto.partialCreditAllowed,
            fullCreditAllowed: policyDto.fullCreditAllowed,
            termDays: policyDto.termDays,
            dueAnchor: CreditDueAnchor.ACCEPTED_AT,
            effectiveFrom: validatedPolicyDates!.effectiveFromDate,
            effectiveTo: validatedPolicyDates!.effectiveToDate,
            approvedByUserId: vendorUserId,
            overdueBlock: policyDto.overdueBlock,
            graceMinutes: policyDto.graceMinutes,
            rejectionReason: policyDto.depositOnReceiptAllowed === false ? reason : null,
          },
        });

        const updated = await tx.creditAccount.update({
          where: { id: accountId },
          data: {
            status: CreditAccountStatus.PENDING_ACCEPTANCE,
            version: { increment: 1 },
          },
        });

        await tx.debtAuditEvent.create({
          data: {
            actorUserId: vendorUserId,
            actorType: OrderActorType.VENDOR,
            action: 'CREDIT_ACCOUNT_NEW_POLICY',
            objectType: 'CreditAccount',
            objectId: accountId,
            reason,
            beforeData,
            afterData: {
              status: updated.status,
              newPolicyVersionId: createdPolicy.id,
              newPolicyVersionNo: createdPolicy.versionNo,
              newCreditLimitVnd: policyDto.creditLimitVnd,
            },
          },
        });
      }
    });

    return this.getVendorCreditAccountDetail(vendorUserId, accountId);
  }

  // =========================================================================
  // ADMIN READ-ONLY MONITORING METHODS
  // =========================================================================

  /**
   * Admin xem danh sách hồ sơ đăng ký mua chịu (chỉ đọc, lọc & phân trang).
   */
  async listAdminApplications(query: AdminCreditApplicationQueryDto) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const where: Prisma.CreditApplicationWhereInput = {};

    if (query.status) where.status = query.status;
    if (query.buyerId) where.buyerId = query.buyerId;
    if (query.vendorId) where.vendorId = query.vendorId;

    const [total, items] = await Promise.all([
      this.prisma.creditApplication.count({ where }),
      this.prisma.creditApplication.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        include: {
          vendor: { select: { id: true, displayName: true } },
          buyer: {
            select: {
              id: true,
              email: true,
              fullName: true,
              phone: true,
              accountStatus: true,
              buyerProfile: true,
            },
          },
          reviewedBy: {
            select: { id: true, email: true, fullName: true },
          },
          approvedPolicy: true,
        },
      }),
    ]);

    return {
      items: items.map(mapApplicationDto),
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    };
  }

  /**
   * Admin xem chi tiết hồ sơ đăng ký mua chịu kèm tình trạng hạn mức hiện tại (chỉ đọc).
   */
  async getAdminApplicationDetail(applicationId: string) {
    const application = await this.prisma.creditApplication.findUnique({
      where: { id: applicationId },
      include: {
        vendor: { select: { id: true, displayName: true } },
        buyer: {
          select: {
            id: true,
            email: true,
            fullName: true,
            phone: true,
            accountStatus: true,
            buyerProfile: true,
          },
        },
        reviewedBy: {
          select: { id: true, email: true, fullName: true },
        },
        approvedPolicy: true,
      },
    });

    if (!application) {
      throw new AppException(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Không tìm thấy hồ sơ đăng ký mua chịu',
        HttpStatus.NOT_FOUND,
      );
    }

    const creditAccount = await this.getBuyerCreditAccount(
      application.buyerId,
      application.vendorId,
    );

    return {
      ...mapApplicationDto(application),
      creditAccount,
    };
  }

  /**
   * Admin xem danh sách tài khoản tín dụng Buyer-Vendor (chỉ đọc).
   */
  async listAdminCreditAccounts(query: AdminCreditAccountQueryDto) {
    return this.listCreditAccountsInternal(query);
  }

  /**
   * Admin xem chi tiết một tài khoản tín dụng kèm lịch sử phiên bản chính sách (chỉ đọc).
   */
  async getAdminCreditAccountDetail(accountId: string) {
    return this.getCreditAccountDetailInternal(accountId);
  }

  /**
   * Admin xem cấu hình ngân sách tín dụng tham chiếu (chỉ đọc).
   */
  async getCreditBudget() {
    const budget = await this.ensureBudget();
    const platformExposureVnd = await this.reservationService.computeExposure(this.prisma);
    const limitAmountVnd = toSafeVndNumber(budget.limitAmountVnd);
    const availableBudgetVnd = Math.max(0, limitAmountVnd - platformExposureVnd);

    return {
      id: budget.id,
      singletonKey: budget.singletonKey,
      limitAmountVnd,
      platformExposureVnd,
      availableBudgetVnd,
      enabled: budget.enabled,
      version: budget.version,
      reason: budget.reason ?? null,
      changedByUserId: budget.changedByUserId ?? null,
      updatedAt: budget.updatedAt.toISOString(),
    };
  }

  private async listCreditAccountsInternal(query: AdminCreditAccountQueryDto) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const where: Prisma.CreditAccountWhereInput = {};

    if (query.status) where.status = query.status;
    if (query.buyerId) where.buyerId = query.buyerId;
    if (query.vendorId) where.vendorId = query.vendorId;

    const [total, accounts] = await Promise.all([
      this.prisma.creditAccount.count({ where }),
      this.prisma.creditAccount.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
        include: {
          vendor: { select: { id: true, displayName: true } },
          buyer: {
            select: {
              id: true,
              email: true,
              fullName: true,
              phone: true,
              accountStatus: true,
              buyerProfile: true,
            },
          },
          activePolicyVersion: true,
          policyVersions: {
            orderBy: { versionNo: 'desc' },
            take: 1,
          },
        },
      }),
    ]);

    const now = new Date();
    const items = await Promise.all(
      accounts.map(async (acc) => {
        const displayPolicy = acc.activePolicyVersion ?? acc.policyVersions[0] ?? null;
        const [exposure, overdueAmountVnd] = await Promise.all([
          this.reservationService.computeAccountExposure(this.prisma, acc.id, acc.buyerId),
          this.reservationService.computeOverdueAmountVnd(
            this.prisma,
            acc.id,
            displayPolicy?.graceMinutes ?? 0,
            now,
          ),
        ]);
        const creditLimitVnd = toSafeVndNumber(acc.creditLimitVnd);
        return {
          id: acc.id,
          buyerId: acc.buyerId,
          vendorId: acc.vendorId,
          vendor: acc.vendor,
          buyer: acc.buyer,
          status: acc.status,
          creditLimitVnd,
          outstandingAmountVnd: exposure.outstandingAmountVnd,
          reservedAmountVnd: exposure.reservedAmountVnd,
          availableCreditVnd: Math.max(0, creditLimitVnd - exposure.totalExposureVnd),
          overdueAmountVnd,
          suspendedReason: acc.suspendedReason ?? null,
          activePolicyVersionId: acc.activePolicyVersionId ?? null,
          activePolicy: acc.activePolicyVersion ? mapPolicySummary(acc.activePolicyVersion) : null,
          latestPolicy: displayPolicy ? mapPolicySummary(displayPolicy) : null,
          version: acc.version,
          createdAt: acc.createdAt.toISOString(),
          updatedAt: acc.updatedAt.toISOString(),
        };
      }),
    );

    return {
      items,
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    };
  }

  private async getCreditAccountDetailInternal(accountId: string) {
    const account = await this.prisma.creditAccount.findUnique({
      where: { id: accountId },
      include: {
        vendor: { select: { id: true, displayName: true } },
        buyer: {
          select: {
            id: true,
            email: true,
            fullName: true,
            phone: true,
            accountStatus: true,
            buyerProfile: true,
          },
        },
        activePolicyVersion: true,
        policyVersions: {
          orderBy: { versionNo: 'desc' },
        },
      },
    });

    if (!account) {
      throw new AppException(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Không tìm thấy tài khoản tín dụng',
        HttpStatus.NOT_FOUND,
      );
    }

    const now = new Date();
    const graceMinutes =
      account.activePolicyVersion?.graceMinutes ?? account.policyVersions[0]?.graceMinutes ?? 0;

    const [exposure, overdueAmountVnd] = await Promise.all([
      this.reservationService.computeAccountExposure(this.prisma, account.id, account.buyerId),
      this.reservationService.computeOverdueAmountVnd(this.prisma, account.id, graceMinutes, now),
    ]);

    const creditLimitVnd = toSafeVndNumber(account.creditLimitVnd);

    return {
      id: account.id,
      buyerId: account.buyerId,
      vendorId: account.vendorId,
      vendor: account.vendor,
      buyer: account.buyer,
      status: account.status,
      creditLimitVnd,
      outstandingAmountVnd: exposure.outstandingAmountVnd,
      reservedAmountVnd: exposure.reservedAmountVnd,
      availableCreditVnd: Math.max(0, creditLimitVnd - exposure.totalExposureVnd),
      overdueAmountVnd,
      suspendedReason: account.suspendedReason ?? null,
      activePolicyVersionId: account.activePolicyVersionId ?? null,
      activePolicy: account.activePolicyVersion
        ? mapPolicySummary(account.activePolicyVersion)
        : null,
      policyVersions: account.policyVersions.map(mapPolicySummary),
      version: account.version,
      createdAt: account.createdAt.toISOString(),
      updatedAt: account.updatedAt.toISOString(),
    };
  }

  private validatePolicyFields(
    policy: CreditPolicyFieldsDto,
    requirePositiveLimit: boolean,
  ): { effectiveFromDate: Date; effectiveToDate: Date | null } {
    if (
      !Number.isSafeInteger(policy.creditLimitVnd) ||
      (requirePositiveLimit ? policy.creditLimitVnd <= 0 : policy.creditLimitVnd < 0)
    ) {
      throw new AppException(
        ErrorCode.INVALID_AMOUNT,
        'Hạn mức tín dụng trong chính sách không hợp lệ',
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }

    if (
      !policy.depositOnReceiptAllowed &&
      !policy.partialCreditAllowed &&
      !policy.fullCreditAllowed
    ) {
      throw new AppException(
        ErrorCode.INVALID_POLICY,
        'Chính sách tín dụng phải cho phép ít nhất một phương thức trả sau hoặc đặt cọc',
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }

    if (policy.partialCreditAllowed && policy.minUpfrontBps >= 10000) {
      throw new AppException(
        ErrorCode.INVALID_RATE,
        'Tỷ lệ trả trước tối thiểu cho PARTIAL_CREDIT phải nhỏ hơn 10000 bps',
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }

    if (policy.depositOnReceiptAllowed && policy.minReceiptDepositBps >= 10000) {
      throw new AppException(
        ErrorCode.INVALID_RATE,
        'Tỷ lệ đặt cọc tối thiểu cho DEPOSIT_ON_RECEIPT phải nhỏ hơn 10000 bps',
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }

    const effectiveFromDate = new Date(policy.effectiveFrom);
    if (Number.isNaN(effectiveFromDate.getTime())) {
      throw new AppException(
        ErrorCode.INVALID_POLICY,
        'Ngày bắt đầu hiệu lực chính sách không hợp lệ',
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }

    let effectiveToDate: Date | null = null;
    if (policy.effectiveTo) {
      effectiveToDate = new Date(policy.effectiveTo);
      if (Number.isNaN(effectiveToDate.getTime()) || effectiveToDate <= effectiveFromDate) {
        throw new AppException(
          ErrorCode.INVALID_POLICY,
          'Ngày hết hiệu lực phải lớn hơn ngày bắt đầu hiệu lực',
          HttpStatus.UNPROCESSABLE_ENTITY,
        );
      }
    }

    return { effectiveFromDate, effectiveToDate };
  }
}
