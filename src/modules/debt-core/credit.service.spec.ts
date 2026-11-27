import { ConfigService } from '@nestjs/config';
import { describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '../../common/errors/error-code.js';
import {
  AccountStatus,
  BuyerType,
  CreditAccountStatus,
  CreditApplicationStatus,
  CreditDueAnchor,
  UserRole,
} from '../../generated/prisma/enums.js';
import { CreditReservationService } from './credit-reservation.service.js';
import { CreditService } from './credit.service.js';

describe('CreditService', () => {
  const makeContext = () => {
    const tx: any = {
      $executeRaw: vi.fn().mockResolvedValue(1),
      creditBudget: {
        findUnique: vi.fn(),
        findUniqueOrThrow: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
      },
      creditApplication: {
        findFirst: vi.fn(),
        findUnique: vi.fn(),
        findUniqueOrThrow: vi.fn(),
        create: vi.fn(),
        updateMany: vi.fn(),
      },
      creditAccount: {
        findUnique: vi.fn(),
        findUniqueOrThrow: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
      },
      creditPolicyVersion: {
        findFirst: vi.fn(),
        findUnique: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
      },
      debtAuditEvent: {
        create: vi.fn().mockResolvedValue({ id: 'audit-1' }),
      },
    };

    const prisma: any = {
      user: {
        findUnique: vi.fn(),
      },
      creditBudget: {
        findUnique: vi.fn(),
        findUniqueOrThrow: vi.fn(),
        create: vi.fn(),
      },
      creditApplication: {
        findFirst: vi.fn(),
        findUnique: vi.fn(),
        findMany: vi.fn(),
        count: vi.fn(),
      },
      creditAccount: {
        findUnique: vi.fn(),
        findMany: vi.fn(),
        count: vi.fn(),
      },
      receivable: {
        aggregate: vi.fn().mockResolvedValue({ _sum: { outstandingAmountVnd: 0n } }),
      },
      creditReservation: {
        aggregate: vi.fn().mockResolvedValue({ _sum: { remainingAmountVnd: 0n } }),
      },
      $transaction: vi.fn().mockImplementation(async (cb) => cb(tx)),
    };

    const config = new ConfigService({ DEFAULT_PLATFORM_CREDIT_BUDGET_VND: '100000000' });
    const reservationService = new CreditReservationService(prisma, config);
    const service = new CreditService(prisma, reservationService);

    return { service, reservationService, prisma, tx };
  };

  it('ensureBudget creates singleton GLOBAL row with default budget if missing', async () => {
    const { service, prisma } = makeContext();
    prisma.creditBudget.findUnique.mockResolvedValue(null);
    prisma.creditBudget.create.mockResolvedValue({
      id: 'b-1',
      singletonKey: 'GLOBAL',
      limitAmountVnd: 100_000_000n,
      enabled: true,
      version: 0,
    });

    const budget = await service.ensureBudget();

    expect(prisma.creditBudget.create).toHaveBeenCalledWith({
      data: {
        singletonKey: 'GLOBAL',
        limitAmountVnd: 100_000_000n,
        enabled: true,
      },
    });
    expect(budget.limitAmountVnd).toBe(100_000_000n);
  });

  it('getBuyerCreditAccount returns NOT_APPLIED without throwing 404 when buyer has no account', async () => {
    const { service, prisma } = makeContext();
    prisma.creditAccount.findUnique.mockResolvedValue(null);
    prisma.creditApplication.findFirst.mockResolvedValue(null);

    const res = await service.getBuyerCreditAccount('buyer-1');

    expect(res.id).toBeNull();
    expect(res.status).toBe('NOT_APPLIED');
    expect(res.creditLimitVnd).toBe(0);
    expect(res.availableCreditVnd).toBe(0);
    expect(res.blockedReasons).toContain('CREDIT_NOT_APPROVED');
    expect(res.allowedActions).toContain('APPLY_CREDIT');
  });

  it('getBuyerCreditAccount computes availableCreditVnd and overdueAmountVnd respecting graceMinutes', async () => {
    const { service, prisma } = makeContext();
    const policy = {
      id: 'pol-1',
      versionNo: 1,
      creditLimitVnd: 50_000_000n,
      minUpfrontBps: 2000,
      depositOnReceiptAllowed: true,
      minReceiptDepositBps: 3000,
      partialCreditAllowed: true,
      fullCreditAllowed: false,
      termDays: 30,
      dueAnchor: CreditDueAnchor.ACCEPTED_AT,
      effectiveFrom: new Date('2026-01-01T00:00:00Z'),
      effectiveTo: null,
      acceptedAt: new Date('2026-01-02T00:00:00Z'),
      overdueBlock: true,
      graceMinutes: 60,
    };

    prisma.creditAccount.findUnique.mockResolvedValue({
      id: 'acc-1',
      buyerId: 'buyer-1',
      status: CreditAccountStatus.ACTIVE,
      creditLimitVnd: 50_000_000n,
      activePolicyVersionId: 'pol-1',
      activePolicyVersion: policy,
      policyVersions: [policy],
      version: 2,
    });
    prisma.creditApplication.findFirst.mockResolvedValue({ status: CreditApplicationStatus.APPROVED });
    prisma.receivable.aggregate
      .mockResolvedValueOnce({ _sum: { outstandingAmountVnd: 20_000_000n } })
      .mockResolvedValueOnce({ _sum: { outstandingAmountVnd: 5_000_000n } });
    prisma.creditReservation.aggregate.mockResolvedValueOnce({
      _sum: { remainingAmountVnd: 10_000_000n },
    });

    const res = await service.getBuyerCreditAccount('buyer-1');

    expect(res.status).toBe(CreditAccountStatus.ACTIVE);
    expect(res.creditLimitVnd).toBe(50_000_000);
    expect(res.outstandingAmountVnd).toBe(20_000_000);
    expect(res.reservedAmountVnd).toBe(10_000_000);
    expect(res.availableCreditVnd).toBe(20_000_000);
    expect(res.overdueAmountVnd).toBe(5_000_000);
    expect(res.blockedReasons).toContain('OVERDUE_DEBT');
    expect(res.allowedActions).toContain('PAY_DEBT');
    expect(res.allowedActions).not.toContain('CHECKOUT');
  });

  it('applyForCredit rejects duplicate SUBMITTED/UNDER_REVIEW application with 409 DUPLICATE_APPLICATION', async () => {
    const { service, prisma, tx } = makeContext();
    prisma.user.findUnique.mockResolvedValue({
      id: 'buyer-1',
      role: UserRole.BUYER,
      accountStatus: AccountStatus.ACTIVE,
      buyerProfile: { id: 'bp-1', buyerType: BuyerType.BUSINESS },
    });
    tx.creditApplication.findFirst.mockResolvedValue({ id: 'app-existing' });

    await expect(
      service.applyForCredit('buyer-1', {
        requestedLimitVnd: 50_000_000,
        purpose: 'Mua nông sản sỉ',
        verificationRef: 'KYC-001',
      }),
    ).rejects.toMatchObject({ code: ErrorCode.DUPLICATE_APPLICATION });
  });

  it('applyForCredit creates SUBMITTED application and writes DebtAuditEvent', async () => {
    const { service, prisma, tx } = makeContext();
    prisma.user.findUnique.mockResolvedValue({
      id: 'buyer-1',
      role: UserRole.BUYER,
      accountStatus: AccountStatus.ACTIVE,
      buyerProfile: { id: 'bp-1', buyerType: BuyerType.INDIVIDUAL },
    });
    tx.creditApplication.findFirst.mockResolvedValue(null);
    const now = new Date();
    tx.creditApplication.create.mockResolvedValue({
      id: 'app-1',
      buyerId: 'buyer-1',
      requestedLimitVnd: 30_000_000n,
      purpose: 'Nhập hàng hàng tuần',
      verificationRef: 'CCCD-123456',
      status: CreditApplicationStatus.SUBMITTED,
      approvedPolicy: null,
      version: 0,
      createdAt: now,
      updatedAt: now,
    });

    const res = await service.applyForCredit('buyer-1', {
      requestedLimitVnd: 30_000_000,
      purpose: 'Nhập hàng hàng tuần',
      verificationRef: 'CCCD-123456',
    });

    expect(res.id).toBe('app-1');
    expect(res.status).toBe(CreditApplicationStatus.SUBMITTED);
    expect(res.requestedLimitVnd).toBe(30_000_000);
    expect(tx.debtAuditEvent.create).toHaveBeenCalledTimes(1);
  });

  it('approveApplication creates PENDING_ACCEPTANCE account and policy v1 without activating account', async () => {
    const { service, tx } = makeContext();
    const now = new Date();
    tx.creditApplication.findUnique.mockResolvedValue({
      id: 'app-1',
      buyerId: 'buyer-1',
      status: CreditApplicationStatus.SUBMITTED,
      version: 0,
    });
    tx.creditAccount.findUnique.mockResolvedValue(null);
    tx.creditAccount.create.mockResolvedValue({
      id: 'acc-1',
      buyerId: 'buyer-1',
      status: CreditAccountStatus.PENDING_ACCEPTANCE,
      creditLimitVnd: 0n,
      activePolicyVersionId: null,
      version: 0,
    });
    tx.creditPolicyVersion.findFirst.mockResolvedValue(null);
    const policy = {
      id: 'pol-1',
      accountId: 'acc-1',
      versionNo: 1,
      creditLimitVnd: 50_000_000n,
      minUpfrontBps: 2000,
      depositOnReceiptAllowed: true,
      minReceiptDepositBps: 3000,
      partialCreditAllowed: true,
      fullCreditAllowed: false,
      termDays: 30,
      dueAnchor: CreditDueAnchor.ACCEPTED_AT,
      effectiveFrom: now,
      effectiveTo: null,
      acceptedAt: null,
      overdueBlock: true,
      graceMinutes: 0,
    };
    tx.creditPolicyVersion.create.mockResolvedValue(policy);
    tx.creditApplication.updateMany.mockResolvedValue({ count: 1 });
    tx.creditApplication.findUniqueOrThrow.mockResolvedValue({
      id: 'app-1',
      buyerId: 'buyer-1',
      requestedLimitVnd: 50_000_000n,
      purpose: 'B2B',
      verificationRef: 'REF-1',
      status: CreditApplicationStatus.APPROVED,
      reviewedByUserId: 'admin-1',
      reviewedAt: now,
      reviewReason: 'Đạt điều kiện',
      approvedPolicyId: 'pol-1',
      approvedPolicy: policy,
      version: 1,
      createdAt: now,
      updatedAt: now,
    });

    const res = await service.approveApplication('admin-1', 'app-1', {
      version: 0,
      creditLimitVnd: 50_000_000,
      minUpfrontBps: 2000,
      depositOnReceiptAllowed: true,
      minReceiptDepositBps: 3000,
      partialCreditAllowed: true,
      fullCreditAllowed: false,
      termDays: 30,
      effectiveFrom: now.toISOString(),
      overdueBlock: true,
      graceMinutes: 0,
      reason: 'Đạt điều kiện',
    });

    expect(res.account.status).toBe(CreditAccountStatus.PENDING_ACCEPTANCE);
    expect(res.account.creditLimitVnd).toBe(0);
    expect(res.policy.versionNo).toBe(1);
    expect(res.application.status).toBe(CreditApplicationStatus.APPROVED);
    expect(tx.debtAuditEvent.create).toHaveBeenCalledTimes(1);
  });

  it('approveApplication throws STALE_VERSION on version mismatch', async () => {
    const { service, tx } = makeContext();
    tx.creditApplication.findUnique.mockResolvedValue({
      id: 'app-1',
      buyerId: 'buyer-1',
      status: CreditApplicationStatus.SUBMITTED,
      version: 2,
    });

    await expect(
      service.approveApplication('admin-1', 'app-1', {
        version: 1,
        creditLimitVnd: 50_000_000,
        minUpfrontBps: 2000,
        depositOnReceiptAllowed: true,
        minReceiptDepositBps: 3000,
        partialCreditAllowed: true,
        fullCreditAllowed: false,
        termDays: 30,
        effectiveFrom: new Date().toISOString(),
        overdueBlock: true,
        graceMinutes: 0,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.STALE_VERSION });
  });

  it('rejectApplication updates status to REJECTED with reason and checks version', async () => {
    const { service, tx } = makeContext();
    const now = new Date();
    tx.creditApplication.findUnique.mockResolvedValue({
      id: 'app-1',
      buyerId: 'buyer-1',
      status: CreditApplicationStatus.UNDER_REVIEW,
      version: 1,
    });
    tx.creditApplication.updateMany.mockResolvedValue({ count: 1 });
    tx.creditApplication.findUniqueOrThrow.mockResolvedValue({
      id: 'app-1',
      buyerId: 'buyer-1',
      requestedLimitVnd: 50_000_000n,
      purpose: 'B2B',
      verificationRef: 'REF-1',
      status: CreditApplicationStatus.REJECTED,
      reviewedByUserId: 'admin-1',
      reviewedAt: now,
      reviewReason: 'Thiếu báo cáo tài chính',
      approvedPolicyId: null,
      approvedPolicy: null,
      version: 2,
      createdAt: now,
      updatedAt: now,
    });

    const res = await service.rejectApplication('admin-1', 'app-1', {
      version: 1,
      reason: 'Thiếu báo cáo tài chính',
    });

    expect(res.status).toBe(CreditApplicationStatus.REJECTED);
    expect(res.reviewReason).toBe('Thiếu báo cáo tài chính');
  });

  it('acceptPolicy activates account and sets creditLimitVnd & activePolicyVersionId', async () => {
    const { service, prisma, tx } = makeContext();
    const policy = {
      id: 'pol-1',
      accountId: 'acc-1',
      versionNo: 1,
      creditLimitVnd: 50_000_000n,
      minUpfrontBps: 2000,
      depositOnReceiptAllowed: true,
      minReceiptDepositBps: 3000,
      partialCreditAllowed: true,
      fullCreditAllowed: false,
      termDays: 30,
      dueAnchor: CreditDueAnchor.ACCEPTED_AT,
      effectiveFrom: new Date('2026-01-01T00:00:00Z'),
      effectiveTo: null,
      acceptedAt: null,
      overdueBlock: true,
      graceMinutes: 0,
    };

    tx.creditAccount.findUnique.mockResolvedValue({ id: 'acc-1' });
    tx.creditAccount.findUniqueOrThrow.mockResolvedValue({
      id: 'acc-1',
      buyerId: 'buyer-1',
      status: CreditAccountStatus.PENDING_ACCEPTANCE,
      activePolicyVersionId: null,
      creditLimitVnd: 0n,
      version: 0,
    });
    tx.creditPolicyVersion.findUnique.mockResolvedValue(policy);
    tx.creditPolicyVersion.update.mockResolvedValue({ ...policy, acceptedAt: new Date() });
    tx.creditAccount.update.mockResolvedValue({
      id: 'acc-1',
      status: CreditAccountStatus.ACTIVE,
      activePolicyVersionId: 'pol-1',
      creditLimitVnd: 50_000_000n,
      version: 1,
    });

    // For final getBuyerCreditAccount call
    prisma.creditAccount.findUnique.mockResolvedValue({
      id: 'acc-1',
      buyerId: 'buyer-1',
      status: CreditAccountStatus.ACTIVE,
      creditLimitVnd: 50_000_000n,
      activePolicyVersionId: 'pol-1',
      activePolicyVersion: { ...policy, acceptedAt: new Date() },
      policyVersions: [{ ...policy, acceptedAt: new Date() }],
      version: 1,
    });
    prisma.creditApplication.findFirst.mockResolvedValue({ status: CreditApplicationStatus.APPROVED });

    const res = await service.acceptPolicy('buyer-1', {
      policyVersionId: 'pol-1',
      version: 0,
      accepted: true,
    });

    expect(tx.creditPolicyVersion.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'pol-1' },
        data: expect.objectContaining({ acceptedByUserId: 'buyer-1' }),
      }),
    );
    expect(tx.creditAccount.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'acc-1' },
        data: expect.objectContaining({
          status: CreditAccountStatus.ACTIVE,
          activePolicyVersionId: 'pol-1',
          creditLimitVnd: 50_000_000n,
        }),
      }),
    );
    expect(res.status).toBe(CreditAccountStatus.ACTIVE);
    expect(res.creditLimitVnd).toBe(50_000_000);
  });

  it('updateAdminCreditAccount NEW_POLICY creates new version without mutating old accepted policy', async () => {
    const { service, prisma, tx } = makeContext();
    const oldPolicy = {
      id: 'pol-1',
      accountId: 'acc-1',
      versionNo: 1,
      creditLimitVnd: 50_000_000n,
      minUpfrontBps: 2000,
      depositOnReceiptAllowed: true,
      minReceiptDepositBps: 3000,
      partialCreditAllowed: true,
      fullCreditAllowed: false,
      termDays: 30,
      dueAnchor: CreditDueAnchor.ACCEPTED_AT,
      effectiveFrom: new Date('2026-01-01T00:00:00Z'),
      effectiveTo: null,
      acceptedAt: new Date('2026-01-02T00:00:00Z'),
      overdueBlock: true,
      graceMinutes: 0,
    };

    tx.creditAccount.findUnique.mockResolvedValue({ id: 'acc-1' });
    tx.creditAccount.findUniqueOrThrow.mockResolvedValue({
      id: 'acc-1',
      buyerId: 'buyer-1',
      status: CreditAccountStatus.ACTIVE,
      activePolicyVersionId: 'pol-1',
      activePolicyVersion: oldPolicy,
      creditLimitVnd: 50_000_000n,
      suspendedReason: null,
      version: 1,
    });
    tx.creditPolicyVersion.findFirst.mockResolvedValue({ versionNo: 1 });
    const newPolicy = {
      ...oldPolicy,
      id: 'pol-2',
      versionNo: 2,
      creditLimitVnd: 80_000_000n,
      acceptedAt: null,
    };
    tx.creditPolicyVersion.create.mockResolvedValue(newPolicy);
    tx.creditAccount.update.mockResolvedValue({
      id: 'acc-1',
      status: CreditAccountStatus.PENDING_ACCEPTANCE,
      version: 2,
    });

    const now = new Date();
    prisma.creditAccount.findUnique.mockResolvedValue({
      id: 'acc-1',
      buyerId: 'buyer-1',
      buyer: { id: 'buyer-1', email: 'b@k.vn', fullName: 'Buyer', phone: null, accountStatus: AccountStatus.ACTIVE, buyerProfile: null },
      status: CreditAccountStatus.PENDING_ACCEPTANCE,
      creditLimitVnd: 50_000_000n,
      activePolicyVersionId: 'pol-1',
      activePolicyVersion: oldPolicy,
      policyVersions: [newPolicy, oldPolicy],
      version: 2,
      createdAt: now,
      updatedAt: now,
    });

    const res = await service.updateAdminCreditAccount('admin-1', 'acc-1', {
      version: 1,
      action: 'NEW_POLICY',
      reason: 'Nâng hạn mức định kỳ',
      policy: {
        creditLimitVnd: 80_000_000,
        minUpfrontBps: 2000,
        depositOnReceiptAllowed: true,
        minReceiptDepositBps: 3000,
        partialCreditAllowed: true,
        fullCreditAllowed: false,
        termDays: 30,
        effectiveFrom: now.toISOString(),
        overdueBlock: true,
        graceMinutes: 0,
      },
    });

    expect(tx.creditPolicyVersion.update).not.toHaveBeenCalled();
    expect(tx.creditPolicyVersion.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ versionNo: 2, creditLimitVnd: 80_000_000n }),
      }),
    );
    expect(res.policyVersions).toHaveLength(2);
    expect(res.status).toBe(CreditAccountStatus.PENDING_ACCEPTANCE);
  });

  it('getCreditBudget & updateCreditBudget calculate exposure and enforce optimistic version', async () => {
    const { service, prisma, tx } = makeContext();
    const budget = {
      id: 'bud-1',
      singletonKey: 'GLOBAL',
      limitAmountVnd: 100_000_000n,
      enabled: true,
      version: 1,
      reason: 'Init',
      changedByUserId: null,
      updatedAt: new Date(),
    };
    prisma.creditBudget.findUnique.mockResolvedValue(budget);
    prisma.receivable.aggregate.mockResolvedValue({ _sum: { outstandingAmountVnd: 20_000_000n } });
    prisma.creditReservation.aggregate.mockResolvedValue({ _sum: { remainingAmountVnd: 10_000_000n } });

    const current = await service.getCreditBudget();
    expect(current.platformExposureVnd).toBe(30_000_000);
    expect(current.availableBudgetVnd).toBe(70_000_000);

    tx.creditBudget.findUnique.mockResolvedValue(budget);
    tx.creditBudget.findUniqueOrThrow.mockResolvedValue(budget);
    await expect(
      service.updateCreditBudget('admin-1', {
        version: 0,
        limitAmountVnd: 200_000_000,
        enabled: true,
        reason: 'Increase',
      }),
    ).rejects.toMatchObject({ code: ErrorCode.STALE_VERSION });

    tx.creditBudget.update.mockResolvedValue({
      ...budget,
      limitAmountVnd: 200_000_000n,
      version: 2,
      reason: 'Increase',
    });

    const updated = await service.updateCreditBudget('admin-1', {
      version: 1,
      limitAmountVnd: 200_000_000,
      enabled: true,
      reason: 'Increase',
    });
    expect(updated.limitAmountVnd).toBe(200_000_000);
    expect(updated.availableBudgetVnd).toBe(170_000_000);
    expect(updated.version).toBe(2);
  });
});
