import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '../../../common/errors/error-code.js';
import {
  DebtAgreementStatus,
  DebtAgreementType,
  DebtAllocationStatus,
  DebtBucket,
  DebtHoldStatus,
  DebtLedgerEntryType,
  PayoutStatus,
  SettlementStatus,
} from '../../../generated/prisma/enums.js';
import { DebtLedgerService } from './debt-ledger.service.js';
import { DebtSettlementService } from './debt-settlement.service.js';

vi.mock('../../debt-core/debt-lock.js', () => ({
  lockPayables: vi.fn().mockResolvedValue(undefined),
  lockSettlement: vi.fn().mockResolvedValue(undefined),
}));

describe('DebtSettlementService', () => {
  let service: DebtSettlementService;
  let prisma: any;
  let ledger: DebtLedgerService;

  beforeEach(() => {
    ledger = new DebtLedgerService();
    vi.spyOn(ledger, 'appendEntry').mockResolvedValue({ id: 'le-1' } as any);
    vi.spyOn(ledger, 'verifyObligationLedgerConsistency').mockResolvedValue({
      consistent: true,
    } as any);

    prisma = {
      vendorProfile: {
        findUnique: vi.fn().mockResolvedValue({ id: 'vendor-1', displayName: 'Vendor A' }),
      },
      vendorPayout: {
        findUnique: vi.fn().mockResolvedValue(null),
      },
      $transaction: vi.fn(),
    };

    service = new DebtSettlementService(prisma, ledger);
  });

  it('masks vendor bank account number and never stores or returns full number', async () => {
    const tx: any = {
      vendorBankAccount: {
        count: vi.fn().mockResolvedValue(0),
        updateMany: vi.fn().mockResolvedValue({}),
        create: vi.fn().mockImplementation(({ data }) =>
          Promise.resolve({
            id: 'ba-1',
            createdAt: new Date(),
            updatedAt: new Date(),
            ...data,
          }),
        ),
      },
      debtAuditEvent: { create: vi.fn().mockResolvedValue({}) },
    };
    prisma.$transaction.mockImplementationOnce(async (cb: any) => cb(tx));

    const res = await service.createVendorBankAccount('user-v1', {
      bankName: 'Vietcombank',
      accountHolder: 'CONG TY A',
      accountNumber: '0123456789',
    });

    expect(res.maskedAccountNumber).toBe('******6789');
    expect(res.accountLast4).toBe('6789');
    expect((res as any).accountNumber).toBeUndefined();
  });

  it('blocks finalizeSettlement with SETTLEMENT_HOLD_CHANGED if AP available dropped after calculate', async () => {
    const tx: any = {
      settlement: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'set-1',
          items: [{ id: 'si-1', payableId: 'ap-1' }],
        }),
        findUniqueOrThrow: vi.fn().mockResolvedValue({
          id: 'set-1',
          vendorId: 'vendor-1',
          periodStart: new Date('2026-11-01'),
          periodEnd: new Date('2026-11-30'),
          status: SettlementStatus.UNDER_REVIEW,
          netPayableVnd: 5_000_000n,
          revision: 2,
          items: [{ id: 'si-1', payableId: 'ap-1', amountVnd: 5_000_000n }],
        }),
      },
      payable: {
        findUniqueOrThrow: vi.fn().mockResolvedValue({
          id: 'ap-1',
          availableAmountVnd: 3_000_000n,
        }),
      },
    };
    prisma.$transaction.mockImplementationOnce(async (cb: any) => cb(tx));

    await expect(
      service.finalizeSettlement('admin-1', 'set-1', 2),
    ).rejects.toMatchObject({ code: ErrorCode.SETTLEMENT_HOLD_CHANGED });
  });

  it('finalizes settlement, moves AVAILABLE -> FINALIZED_UNPAID, and computes SHA-256 snapshotHash', async () => {
    const tx: any = {
      settlement: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'set-1',
          items: [{ id: 'si-1', payableId: 'ap-1' }],
        }),
        findUniqueOrThrow: vi.fn().mockResolvedValue({
          id: 'set-1',
          vendorId: 'vendor-1',
          periodStart: new Date('2026-11-01'),
          periodEnd: new Date('2026-11-30'),
          status: SettlementStatus.UNDER_REVIEW,
          netPayableVnd: 5_000_000n,
          revision: 2,
          items: [{ id: 'si-1', payableId: 'ap-1', amountVnd: 5_000_000n }],
        }),
        update: vi.fn().mockImplementation(({ data }) =>
          Promise.resolve({
            id: 'set-1',
            vendorId: 'vendor-1',
            periodStart: new Date('2026-11-01'),
            periodEnd: new Date('2026-11-30'),
            netPayableVnd: 5_000_000n,
            revision: 2,
            ...data,
            items: [
              {
                id: 'si-1',
                payableId: 'ap-1',
                sourceEntryId: 'le-1',
                amountVnd: 5_000_000n,
                reservedAmountVnd: 5_000_000n,
                snapshotData: {},
                holds: [],
                payoutAllocations: [],
              },
            ],
            payouts: [],
            debtAgreements: [],
          }),
        ),
      },
      payable: {
        findUniqueOrThrow: vi.fn().mockResolvedValue({
          id: 'ap-1',
          availableAmountVnd: 5_000_000n,
          finalizedUnpaidAmountVnd: 0n,
        }),
        update: vi.fn().mockResolvedValue({}),
      },
      settlementItem: { update: vi.fn().mockResolvedValue({}) },
      debtAuditEvent: { create: vi.fn().mockResolvedValue({}) },
      debtOutboxEvent: { create: vi.fn().mockResolvedValue({}) },
    };
    prisma.$transaction.mockImplementationOnce(async (cb: any) => cb(tx));

    const res = await service.finalizeSettlement('admin-1', 'set-1', 2);

    expect(res.status).toBe(SettlementStatus.FINALIZED);
    expect(res.snapshotHash).toMatch(/^[a-f0-9]{64}$/);
    expect(tx.payable.update).toHaveBeenCalledWith({
      where: { id: 'ap-1' },
      data: expect.objectContaining({
        availableAmountVnd: 0n,
        finalizedUnpaidAmountVnd: 5_000_000n,
      }),
    });
    expect(ledger.appendEntry).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        entryType: DebtLedgerEntryType.AP_BUCKET_TRANSFER,
        fromBucket: DebtBucket.AVAILABLE,
        toBucket: DebtBucket.FINALIZED_UNPAID,
        movementAmountVnd: 5_000_000n,
      }),
    );
  });

  it('caps initiatePayout by post-finalize holds and rejects concurrent PROCESSING/UNKNOWN payout', async () => {
    const tx: any = {
      vendorPayout: { findUnique: vi.fn().mockResolvedValue(null) },
      settlement: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'set-1',
          items: [{ id: 'si-1', payableId: 'ap-1' }],
        }),
        findUniqueOrThrow: vi.fn().mockResolvedValue({
          id: 'set-1',
          vendorId: 'vendor-1',
          status: SettlementStatus.FINALIZED,
          revision: 2,
          payouts: [{ id: 'po-old', status: PayoutStatus.UNKNOWN }],
          items: [],
        }),
      },
    };
    prisma.$transaction.mockImplementationOnce(async (cb: any) => cb(tx));

    await expect(
      service.initiatePayout('admin-1', 'set-1', 'payout-key-1', { revision: 2 }),
    ).rejects.toMatchObject({ code: ErrorCode.PAYOUT_IN_PROGRESS });

    // Now test hold cap: item 5M, hold 1.5M -> max payout 3.5M; requesting 4M -> 409 INSUFFICIENT_COLLECTABLE
    const txCap: any = {
      vendorPayout: { findUnique: vi.fn().mockResolvedValue(null) },
      settlement: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'set-1',
          items: [{ id: 'si-1', payableId: 'ap-1' }],
        }),
        findUniqueOrThrow: vi.fn().mockResolvedValue({
          id: 'set-1',
          vendorId: 'vendor-1',
          status: SettlementStatus.FINALIZED,
          revision: 2,
          payouts: [],
          items: [
            {
              id: 'si-1',
              payableId: 'ap-1',
              amountVnd: 5_000_000n,
              payable: { finalizedUnpaidAmountVnd: 3_500_000n },
              holds: [{ remainingAmountVnd: 1_500_000n }],
              payoutAllocations: [],
            },
          ],
        }),
      },
      vendorBankAccount: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'ba-1',
          vendorId: 'vendor-1',
          maskedAccountNumber: '******6789',
          accountLast4: '6789',
        }),
      },
    };
    prisma.$transaction.mockImplementationOnce(async (cb: any) => cb(txCap));

    await expect(
      service.initiatePayout('admin-1', 'set-1', 'payout-key-2', {
        revision: 2,
        amountVnd: 4_000_000,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.INSUFFICIENT_COLLECTABLE });
  });

  it('handles payout UNKNOWN, SUCCEEDED, and REVERSED restoring AP and settlement status', async () => {
    const basePayout = {
      id: 'po-1',
      settlementId: 'set-1',
      vendorId: 'vendor-1',
      amountVnd: 5_000_000n,
      status: PayoutStatus.PROCESSING,
      externalReference: 'MOCK-1',
      version: 0,
      bankAccountSnapshot: {
        id: 'ba-1',
        bankName: 'VCB',
        accountHolder: 'A',
        maskedAccountNumber: '******6789',
      },
      allocations: [
        {
          id: 'pa-1',
          settlementItemId: 'si-1',
          amountVnd: 5_000_000n,
          status: DebtAllocationStatus.PENDING,
          settlementItem: { payableId: 'ap-1', payable: { id: 'ap-1' } },
        },
      ],
      settlement: { id: 'set-1', status: SettlementStatus.FINALIZED },
    };

    // 1. UNKNOWN keeps allocation PENDING
    const txUnk: any = {
      vendorPayout: {
        findUnique: vi.fn().mockResolvedValue(basePayout),
        findUniqueOrThrow: vi.fn().mockResolvedValue(basePayout),
        update: vi.fn().mockImplementation(({ data }) =>
          Promise.resolve({ ...basePayout, ...data }),
        ),
      },
      debtAuditEvent: { create: vi.fn().mockResolvedValue({}) },
    };
    prisma.$transaction.mockImplementationOnce(async (cb: any) => cb(txUnk));

    const unk = await service.reconcileOrResolvePayout(
      'admin-1',
      'po-1',
      'UNKNOWN',
      'Bank timeout',
    );
    expect(unk.status).toBe(PayoutStatus.UNKNOWN);

    // 2. SUCCEEDED from UNKNOWN reduces AP & marks settlement PAID
    const unkPayout = { ...basePayout, status: PayoutStatus.UNKNOWN };
    const txSucc: any = {
      vendorPayout: {
        findUnique: vi.fn().mockResolvedValue(unkPayout),
        findUniqueOrThrow: vi.fn().mockResolvedValue(unkPayout),
        update: vi.fn().mockImplementation(({ data }) =>
          Promise.resolve({ ...unkPayout, ...data }),
        ),
      },
      payable: {
        findUniqueOrThrow: vi.fn().mockResolvedValue({
          id: 'ap-1',
          finalizedUnpaidAmountVnd: 5_000_000n,
          outstandingAmountVnd: 5_000_000n,
        }),
        update: vi.fn().mockResolvedValue({}),
      },
      payoutAllocation: { update: vi.fn().mockResolvedValue({}) },
      settlementItem: {
        findMany: vi.fn().mockResolvedValue([
          {
            amountVnd: 5_000_000n,
            payoutAllocations: [{ amountVnd: 5_000_000n }],
            holds: [],
          },
        ]),
      },
      settlement: { update: vi.fn().mockResolvedValue({}) },
      debtAuditEvent: { create: vi.fn().mockResolvedValue({}) },
      debtOutboxEvent: { create: vi.fn().mockResolvedValue({}) },
    };
    prisma.$transaction.mockImplementationOnce(async (cb: any) => cb(txSucc));

    const succ = await service.reconcileOrResolvePayout(
      'admin-1',
      'po-1',
      'SUCCEEDED',
      'Confirmed by bank statement',
    );
    expect(succ.status).toBe(PayoutStatus.SUCCEEDED);
    expect(txSucc.settlement.update).toHaveBeenCalledWith({
      where: { id: 'set-1' },
      data: { status: SettlementStatus.PAID },
    });

    // 3. REVERSED restores AP and reverts settlement to FINALIZED
    const succPayout = {
      ...basePayout,
      status: PayoutStatus.SUCCEEDED,
      allocations: [
        { ...basePayout.allocations[0], status: DebtAllocationStatus.APPLIED },
      ],
      settlement: { id: 'set-1', status: SettlementStatus.PAID },
    };
    const txRev: any = {
      vendorPayout: {
        findUnique: vi.fn().mockResolvedValue(succPayout),
        findUniqueOrThrow: vi.fn().mockResolvedValue(succPayout),
        update: vi.fn().mockImplementation(({ data }) =>
          Promise.resolve({ ...succPayout, ...data }),
        ),
      },
      debtLedgerEntry: { findUnique: vi.fn().mockResolvedValue({ id: 'le-orig' }) },
      payable: { update: vi.fn().mockResolvedValue({}) },
      payoutAllocation: { update: vi.fn().mockResolvedValue({}) },
      settlement: { update: vi.fn().mockResolvedValue({}) },
      debtAuditEvent: { create: vi.fn().mockResolvedValue({}) },
      debtOutboxEvent: { create: vi.fn().mockResolvedValue({}) },
    };
    prisma.$transaction.mockImplementationOnce(async (cb: any) => cb(txRev));

    const rev = await service.reconcileOrResolvePayout(
      'admin-1',
      'po-1',
      'REVERSED',
      'Bank bounced transfer',
    );
    expect(rev.status).toBe(PayoutStatus.REVERSED);
    expect(txRev.payable.update).toHaveBeenCalledWith({
      where: { id: 'ap-1' },
      data: expect.objectContaining({
        finalizedUnpaidAmountVnd: { increment: 5_000_000n },
        outstandingAmountVnd: { increment: 5_000_000n },
      }),
    });
    expect(txRev.settlement.update).toHaveBeenCalledWith({
      where: { id: 'set-1' },
      data: { status: SettlementStatus.FINALIZED },
    });
  });

  it('creates G3 DebtAgreement and transitions to EFFECTIVE via hook', async () => {
    const txCreate: any = {
      settlement: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'set-1',
          vendorId: 'vendor-1',
          revision: 2,
        }),
      },
      debtAgreement: {
        create: vi.fn().mockImplementation(({ data }) =>
          Promise.resolve({ id: 'agr-1', ...data }),
        ),
      },
      debtAuditEvent: { create: vi.fn().mockResolvedValue({}) },
      debtOutboxEvent: { create: vi.fn().mockResolvedValue({}) },
    };
    prisma.$transaction.mockImplementationOnce(async (cb: any) => cb(txCreate));

    const agreement = await service.createDebtAgreement('admin-1', 'set-1', {
      revision: 2,
      type: DebtAgreementType.G3_A,
      reason: 'Xác nhận chênh lệch kỳ đối soát',
    });
    expect(agreement.status).toBe(DebtAgreementStatus.PENDING_SIGNATURE);

    const txEff: any = {
      debtAgreement: {
        findUnique: vi.fn().mockResolvedValue(agreement),
        update: vi.fn().mockImplementation(({ data }) =>
          Promise.resolve({ ...agreement, ...data }),
        ),
      },
      debtAuditEvent: { create: vi.fn().mockResolvedValue({}) },
    };
    prisma.$transaction.mockImplementationOnce(async (cb: any) => cb(txEff));

    const eff = await service.applyAgreementEffective(agreement.documentId);
    expect(eff.status).toBe(DebtAgreementStatus.EFFECTIVE);
  });
});
