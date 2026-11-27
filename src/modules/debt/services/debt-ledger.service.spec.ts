import { describe, expect, it, vi } from 'vitest';
import { AppException } from '../../../common/errors/app.exception.js';
import { ErrorCode } from '../../../common/errors/error-code.js';
import {
  DebtBucket,
  DebtLedgerEntryType,
  DebtType,
} from '../../../generated/prisma/enums.js';
import { DebtLedgerService } from './debt-ledger.service.js';

describe('DebtLedgerService', () => {
  const service = new DebtLedgerService();

  const makeTx = () => ({
    debtLedgerEntry: {
      findUnique: vi.fn().mockResolvedValue(null),
      findMany: vi.fn().mockResolvedValue([]),
      create: vi.fn().mockImplementation(({ data }) =>
        Promise.resolve({ id: 'entry-1', createdAt: new Date(), ...data }),
      ),
      aggregate: vi.fn().mockResolvedValue({ _sum: { signedAmountVnd: 0n } }),
    },
    receivable: {
      findUnique: vi.fn(),
    },
    payable: {
      findUnique: vi.fn(),
    },
  });

  it('appends valid AR_RECOGNIZED entry and returns idempotently on duplicate key', async () => {
    const tx: any = makeTx();
    const now = new Date('2026-11-27T10:00:00.000Z');
    const created = await service.appendEntry(tx, {
      debtType: DebtType.AR,
      receivableId: 'ar-1',
      entryType: DebtLedgerEntryType.AR_RECOGNIZED,
      signedAmountVnd: 5_000_000n,
      referenceType: 'DELIVERY_ACCEPTANCE',
      referenceId: 'acc-1',
      idempotencyKey: 'ar_rec:vo-1:acc-1',
      effectiveAt: now,
    });
    expect(created.id).toBe('entry-1');
    expect(tx.debtLedgerEntry.create).toHaveBeenCalledTimes(1);

    tx.debtLedgerEntry.findUnique.mockResolvedValueOnce(created);
    const replay = await service.appendEntry(tx, {
      debtType: DebtType.AR,
      receivableId: 'ar-1',
      entryType: DebtLedgerEntryType.AR_RECOGNIZED,
      signedAmountVnd: 5_000_000n,
      referenceType: 'DELIVERY_ACCEPTANCE',
      referenceId: 'acc-1',
      idempotencyKey: 'ar_rec:vo-1:acc-1',
      effectiveAt: now,
    });
    expect(replay).toBe(created);
    expect(tx.debtLedgerEntry.create).toHaveBeenCalledTimes(1);
  });

  it('throws IDEMPOTENCY_KEY_CONFLICT when same key is reused with different amount', async () => {
    const tx: any = makeTx();
    tx.debtLedgerEntry.findUnique.mockResolvedValueOnce({
      id: 'entry-1',
      debtType: DebtType.AR,
      receivableId: 'ar-1',
      payableId: null,
      entryType: DebtLedgerEntryType.AR_RECOGNIZED,
      signedAmountVnd: 5_000_000n,
    });

    await expect(
      service.appendEntry(tx, {
        debtType: DebtType.AR,
        receivableId: 'ar-1',
        entryType: DebtLedgerEntryType.AR_RECOGNIZED,
        signedAmountVnd: 6_000_000n,
        referenceType: 'DELIVERY_ACCEPTANCE',
        referenceId: 'acc-1',
        idempotencyKey: 'ar_rec:vo-1:acc-1',
        effectiveAt: new Date(),
      }),
    ).rejects.toMatchObject({ code: ErrorCode.IDEMPOTENCY_KEY_CONFLICT });
  });

  it('enforces AP_BUCKET_TRANSFER has signedAmountVnd = 0 and movementAmountVnd > 0', async () => {
    const tx: any = makeTx();
    await expect(
      service.appendEntry(tx, {
        debtType: DebtType.AP,
        payableId: 'ap-1',
        entryType: DebtLedgerEntryType.AP_BUCKET_TRANSFER,
        signedAmountVnd: 1000n,
        fromBucket: DebtBucket.AVAILABLE,
        toBucket: DebtBucket.HELD,
        movementAmountVnd: 1000n,
        referenceType: 'DEBT_HOLD',
        referenceId: 'hold-1',
        idempotencyKey: 'hold:1',
        effectiveAt: new Date(),
      }),
    ).rejects.toMatchObject({ code: ErrorCode.LEDGER_MISMATCH });

    const valid = await service.appendEntry(tx, {
      debtType: DebtType.AP,
      payableId: 'ap-1',
      entryType: DebtLedgerEntryType.AP_BUCKET_TRANSFER,
      signedAmountVnd: 0n,
      fromBucket: DebtBucket.AVAILABLE,
      toBucket: DebtBucket.HELD,
      movementAmountVnd: 1000n,
      referenceType: 'DEBT_HOLD',
      referenceId: 'hold-1',
      idempotencyKey: 'hold:1',
      effectiveAt: new Date(),
    });
    expect(valid.signedAmountVnd).toBe(0n);
  });

  it('rejects reversal exceeding original entry magnitude', async () => {
    const tx: any = makeTx();
    tx.debtLedgerEntry.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        id: 'orig-1',
        debtType: DebtType.AR,
        receivableId: 'ar-1',
        payableId: null,
        signedAmountVnd: -1_000_000n,
      });
    tx.debtLedgerEntry.findMany.mockResolvedValueOnce([
      { signedAmountVnd: 600_000n },
    ]);

    await expect(
      service.appendEntry(tx, {
        debtType: DebtType.AR,
        receivableId: 'ar-1',
        entryType: DebtLedgerEntryType.AR_PAYMENT_REVERSED,
        signedAmountVnd: 500_000n,
        referenceType: 'DEBT_PAYMENT_REVERSAL',
        referenceId: 'pay-1',
        idempotencyKey: 'rev:1',
        effectiveAt: new Date(),
        reversalOfId: 'orig-1',
      }),
    ).rejects.toMatchObject({ code: ErrorCode.LEDGER_MISMATCH });
  });

  it('verifies AR and AP ledger consistency and throws LEDGER_MISMATCH when buckets diverge', async () => {
    const tx: any = makeTx();
    tx.receivable.findUnique.mockResolvedValueOnce({
      id: 'ar-1',
      outstandingAmountVnd: 3_000_000n,
    });
    tx.debtLedgerEntry.aggregate.mockResolvedValueOnce({
      _sum: { signedAmountVnd: 3_000_000n },
    });

    const arCheck = await service.verifyObligationLedgerConsistency(tx, DebtType.AR, 'ar-1');
    expect(arCheck.consistent).toBe(true);

    tx.payable.findUnique.mockResolvedValueOnce({
      id: 'ap-1',
      outstandingAmountVnd: 5_000_000n,
      pendingAmountVnd: 0n,
      heldAmountVnd: 1_000_000n,
      availableAmountVnd: 3_500_000n,
      finalizedUnpaidAmountVnd: 0n,
    });
    tx.debtLedgerEntry.aggregate.mockResolvedValueOnce({
      _sum: { signedAmountVnd: 5_000_000n },
    });

    await expect(
      service.verifyObligationLedgerConsistency(tx, DebtType.AP, 'ap-1'),
    ).rejects.toBeInstanceOf(AppException);
  });
});
