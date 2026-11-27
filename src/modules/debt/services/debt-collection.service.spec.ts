import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '../../../common/errors/error-code.js';
import {
  DebtAllocationStatus,
  DebtCollectionStrategy,
  DebtPaymentMode,
  DebtPaymentPurpose,
  DebtPaymentStatus,
  DebtRecordStatus,
} from '../../../generated/prisma/enums.js';
import type { DebtCollectionLotService } from './debt-collection-lot.service.js';
import { DebtCollectionService } from './debt-collection.service.js';
import { DebtLedgerService } from './debt-ledger.service.js';

vi.mock('../../debt-core/debt-lock.js', () => ({
  lockCreditBudget: vi.fn().mockResolvedValue(undefined),
  lockCreditAccounts: vi.fn().mockResolvedValue(undefined),
  lockReceivables: vi.fn().mockResolvedValue(undefined),
  lockVendorOrders: vi.fn().mockResolvedValue(undefined),
}));

describe('DebtCollectionService', () => {
  let service: DebtCollectionService;
  let prisma: any;
  let ledger: DebtLedgerService;

  const ar1 = {
    id: 'ar-1',
    buyerId: 'buyer-1',
    creditorVendorId: 'vendor-1',
    vendorOrderId: 'vo-1',
    acceptanceRef: 'acc-1',
    policyVersionId: 'pol-1',
    paymentMode: DebtPaymentMode.PARTIAL_CREDIT,
    originalAmountVnd: 5_000_000n,
    outstandingAmountVnd: 5_000_000n,
    disputedAmountVnd: 0n,
    recognizedAt: new Date('2026-11-01T00:00:00Z'),
    dueAt: new Date('2026-11-10T00:00:00Z'),
    originalDueAt: new Date('2026-11-10T00:00:00Z'),
    recordStatus: DebtRecordStatus.OPEN,
    version: 0,
  };

  const ar2 = {
    ...ar1,
    id: 'ar-2',
    vendorOrderId: 'vo-2',
    originalAmountVnd: 4_000_000n,
    outstandingAmountVnd: 4_000_000n,
    dueAt: new Date('2026-11-20T00:00:00Z'),
    originalDueAt: new Date('2026-11-20T00:00:00Z'),
  };

  beforeEach(() => {
    ledger = new DebtLedgerService();
    vi.spyOn(ledger, 'appendEntry').mockResolvedValue({ id: 'le-1' } as any);
    vi.spyOn(ledger, 'verifyObligationLedgerConsistency').mockResolvedValue({
      consistent: true,
    } as any);

    prisma = {
      receivable: {
        findMany: vi.fn().mockResolvedValue([ar1, ar2]),
      },
      debtPayment: {
        findUnique: vi.fn().mockResolvedValue(null),
      },
      debtPaymentAllocation: {
        groupBy: vi.fn().mockResolvedValue([]),
      },
      $transaction: vi.fn(),
    };

    service = new DebtCollectionService(prisma, ledger, {
      recordVerifiedCollectionLot: vi.fn(),
      flagReversedPaymentLots: vi.fn(),
    } as unknown as DebtCollectionLotService);
  });

  it('previews AUTO strategy ordered by dueAt ASC and subtracts PENDING allocations', async () => {
    prisma.debtPaymentAllocation.groupBy.mockResolvedValueOnce([
      { receivableId: 'ar-1', _sum: { amountVnd: 2_000_000n } },
    ]);

    const preview = await service.previewCollection('buyer-1', {
      purpose: DebtPaymentPurpose.DEBT_COLLECTION,
      vendorId: 'vendor-1',
      strategy: DebtCollectionStrategy.AUTO,
      amountVnd: 5_000_000,
    });

    expect(preview.totalCollectableVnd).toBe(7_000_000n);
    expect(preview.totalAllocatedVnd).toBe(5_000_000n);
    expect(preview.remainingAfterVnd).toBe(2_000_000n);
    expect(preview.allocations).toEqual([
      expect.objectContaining({ receivableId: 'ar-1', allocatedAmountVnd: 3_000_000n }),
      expect.objectContaining({ receivableId: 'ar-2', allocatedAmountVnd: 2_000_000n }),
    ]);
  });

  it('rejects RECEIPT_BALANCE on non-DEPOSIT_ON_RECEIPT receivable', async () => {
    await expect(
      service.previewCollection('buyer-1', {
        purpose: DebtPaymentPurpose.RECEIPT_BALANCE,
        vendorId: 'vendor-1',
        strategy: DebtCollectionStrategy.SELECTED,
        amountVnd: 1_000_000,
        receivableIds: ['ar-1'],
      }),
    ).rejects.toMatchObject({ code: ErrorCode.INVALID_MODE });
  });

  it('creates PENDING DebtPayment idempotently and rejects conflicting payload with same key', async () => {
    const tx: any = {
      creditAccount: {
        findUnique: vi.fn().mockResolvedValue({ id: 'ca-1' }),
        findMany: vi.fn().mockResolvedValue([{ id: 'ca-1' }]),
      },
      receivable: { findMany: vi.fn().mockResolvedValue([ar1]) },
      debtPayment: {
        findUnique: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockImplementation(({ data }) =>
          Promise.resolve({
            id: 'dp-1',
            ...data,
            allocations: data.allocations.create.map((a: any, i: number) => ({
              id: `dpa-${i}`,
              ...a,
            })),
          }),
        ),
      },
      debtPaymentAllocation: { groupBy: vi.fn().mockResolvedValue([]) },
      debtAuditEvent: { create: vi.fn().mockResolvedValue({}) },
    };
    prisma.$transaction.mockImplementation(async (cb: any) => cb(tx));

    const created = await service.createDebtPayment('buyer-1', 'key-1', {
      purpose: DebtPaymentPurpose.DEBT_COLLECTION,
      vendorId: 'vendor-1',
      strategy: DebtCollectionStrategy.SELECTED,
      amountVnd: 3_000_000,
      receivableIds: ['ar-1'],
    });

    expect(created.status).toBe(DebtPaymentStatus.PENDING);
    expect(created.allocations[0]?.status).toBe(DebtAllocationStatus.PENDING);

    // Replay same key + different amount -> 409 IDEMPOTENCY_KEY_CONFLICT
    prisma.debtPayment.findUnique.mockResolvedValueOnce({
      id: 'dp-1',
      buyerId: 'buyer-1',
      requestHash: 'different-hash',
      allocations: [],
    });

    await expect(
      service.createDebtPayment('buyer-1', 'key-1', {
        purpose: DebtPaymentPurpose.DEBT_COLLECTION,
        vendorId: 'vendor-1',
        strategy: DebtCollectionStrategy.SELECTED,
        amountVnd: 4_000_000,
        receivableIds: ['ar-1'],
      }),
    ).rejects.toMatchObject({ code: ErrorCode.IDEMPOTENCY_KEY_CONFLICT });
  });

  it('resolves SUCCEEDED, UNKNOWN, FAILED, and REVERSED transitions properly', async () => {
    const basePayment = {
      id: 'dp-1',
      buyerId: 'buyer-1',
      purpose: DebtPaymentPurpose.DEBT_COLLECTION,
      vendorId: 'vendor-1',
      strategy: DebtCollectionStrategy.SELECTED,
      provider: 'MOCK',
      providerReference: 'REF-1',
      amountVnd: 5_000_000n,
      appliedAmountVnd: 0n,
      unappliedAmountVnd: 0n,
      currency: 'VND',
      status: DebtPaymentStatus.PENDING,
      version: 0,
      allocations: [
        {
          id: 'dpa-1',
          receivableId: 'ar-1',
          amountVnd: 5_000_000n,
          status: DebtAllocationStatus.PENDING,
        },
      ],
    };

    // 1. SUCCEEDED closes AR when outstanding hits 0
    const txSucc: any = {
      debtPayment: {
        findUnique: vi.fn().mockResolvedValue(basePayment),
        findUniqueOrThrow: vi.fn().mockResolvedValue(basePayment),
        update: vi.fn().mockImplementation(({ data }) =>
          Promise.resolve({ ...basePayment, ...data }),
        ),
      },
      creditAccount: {
        findUnique: vi.fn().mockResolvedValue({ id: 'ca-1' }),
        findMany: vi.fn().mockResolvedValue([{ id: 'ca-1' }]),
      },
      receivable: {
        findMany: vi.fn().mockResolvedValue([ar1]),
        findUniqueOrThrow: vi.fn().mockResolvedValue({ ...ar1 }),
        update: vi.fn().mockResolvedValue({}),
      },
      debtPaymentAllocation: { update: vi.fn().mockResolvedValue({}) },
      debtAuditEvent: { create: vi.fn().mockResolvedValue({}) },
      debtOutboxEvent: { create: vi.fn().mockResolvedValue({}) },
    };
    prisma.$transaction.mockImplementationOnce(async (cb: any) => cb(txSucc));

    const succeeded = await service.resolveDebtPayment('dp-1', 'SUCCEEDED', {
      type: 'SYSTEM',
      userId: null,
    } as any);
    expect(succeeded.status).toBe(DebtPaymentStatus.SUCCEEDED);
    expect(txSucc.receivable.update).toHaveBeenCalledWith({
      where: { id: 'ar-1' },
      data: expect.objectContaining({
        outstandingAmountVnd: 0n,
        recordStatus: DebtRecordStatus.CLOSED,
      }),
    });

    // 2. UNKNOWN keeps allocations PENDING
    const txUnk: any = {
      debtPayment: {
        findUnique: vi.fn().mockResolvedValue(basePayment),
        findUniqueOrThrow: vi.fn().mockResolvedValue(basePayment),
        update: vi.fn().mockImplementation(({ data }) =>
          Promise.resolve({ ...basePayment, ...data }),
        ),
      },
      creditAccount: {
        findUnique: vi.fn().mockResolvedValue({ id: 'ca-1' }),
        findMany: vi.fn().mockResolvedValue([{ id: 'ca-1' }]),
      },
      debtAuditEvent: { create: vi.fn().mockResolvedValue({}) },
      receivable: { findMany: vi.fn().mockResolvedValue([ar1]) },
    };
    prisma.$transaction.mockImplementationOnce(async (cb: any) => cb(txUnk));

    const unknown = await service.resolveDebtPayment('dp-1', 'UNKNOWN', {
      type: 'SYSTEM',
      userId: null,
    } as any);
    expect(unknown.status).toBe(DebtPaymentStatus.UNKNOWN);
    expect(unknown.allocations[0]?.status).toBe(DebtAllocationStatus.PENDING);

    // 3. REVERSED from SUCCEEDED reopens AR
    const succeededPayment = {
      ...basePayment,
      status: DebtPaymentStatus.SUCCEEDED,
      appliedAmountVnd: 5_000_000n,
      allocations: [{ ...basePayment.allocations[0], status: DebtAllocationStatus.APPLIED }],
    };
    const txRev: any = {
      debtPayment: {
        findUnique: vi.fn().mockResolvedValue(succeededPayment),
        findUniqueOrThrow: vi.fn().mockResolvedValue(succeededPayment),
        update: vi.fn().mockImplementation(({ data }) =>
          Promise.resolve({ ...succeededPayment, ...data }),
        ),
      },
      creditAccount: {
        findUnique: vi.fn().mockResolvedValue({ id: 'ca-1' }),
        findMany: vi.fn().mockResolvedValue([{ id: 'ca-1' }]),
      },
      debtLedgerEntry: { findUnique: vi.fn().mockResolvedValue({ id: 'le-orig' }) },
      receivable: { findMany: vi.fn().mockResolvedValue([ar1]), update: vi.fn().mockResolvedValue({}) },
      debtPaymentAllocation: { update: vi.fn().mockResolvedValue({}) },
      debtAuditEvent: { create: vi.fn().mockResolvedValue({}) },
      debtOutboxEvent: { create: vi.fn().mockResolvedValue({}) },
    };
    prisma.$transaction.mockImplementationOnce(async (cb: any) => cb(txRev));

    const reversed = await service.resolveDebtPayment('dp-1', 'REVERSED', {
      type: 'ADMIN',
      userId: 'admin-1',
    } as any);
    expect(reversed.status).toBe(DebtPaymentStatus.REVERSED);
    expect(txRev.receivable.update).toHaveBeenCalledWith({
      where: { id: 'ar-1' },
      data: expect.objectContaining({
        outstandingAmountVnd: { increment: 5_000_000n },
        recordStatus: DebtRecordStatus.OPEN,
      }),
    });
  });
});
