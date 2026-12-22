import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '../../../common/errors/error-code.js';
import {
  DebtAdjustmentReasonCode,
  DebtBucket,
  DebtHoldStatus,
  DebtRecordStatus,
  DebtResponsibility,
  DebtType,
  VendorRecoveryStatus,
} from '../../../generated/prisma/enums.js';
import { DebtHoldAdjustmentService } from './debt-hold-adjustment.service.js';
import { DebtLedgerService } from './debt-ledger.service.js';

vi.mock('../../debt-core/debt-lock.js', () => ({
  lockCreditBudget: vi.fn().mockResolvedValue(undefined),
  lockCreditAccounts: vi.fn().mockResolvedValue(undefined),
  lockReceivables: vi.fn().mockResolvedValue(undefined),
  lockPayables: vi.fn().mockResolvedValue(undefined),
}));

describe('DebtHoldAdjustmentService', () => {
  let service: DebtHoldAdjustmentService;
  let prisma: any;
  let ledger: DebtLedgerService;

  beforeEach(() => {
    ledger = new DebtLedgerService();
    vi.spyOn(ledger, 'appendEntry').mockResolvedValue({ id: 'le-1' } as any);
    vi.spyOn(ledger, 'verifyObligationLedgerConsistency').mockResolvedValue({
      consistent: true,
    } as any);

    prisma = {
      $transaction: vi.fn(),
    };
    service = new DebtHoldAdjustmentService(prisma, ledger);
  });

  it('creates hold moving AVAILABLE -> HELD without changing outstandingAmountVnd', async () => {
    const payable = {
      id: 'ap-1',
      vendorId: 'vendor-1',
      outstandingAmountVnd: 5_000_000n,
      pendingAmountVnd: 0n,
      heldAmountVnd: 0n,
      availableAmountVnd: 5_000_000n,
      finalizedUnpaidAmountVnd: 0n,
      version: 0,
    };

    const tx: any = {
      debtHold: {
        findUnique: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockImplementation(({ data }) =>
          Promise.resolve({ id: 'hold-1', ...data }),
        ),
      },
      payable: {
        findUnique: vi.fn().mockResolvedValue(payable),
        update: vi.fn().mockResolvedValue({}),
      },
      debtAuditEvent: { create: vi.fn().mockResolvedValue({}) },
    };
    prisma.$transaction.mockImplementationOnce(async (cb: any) => cb(tx));

    const hold = await service.createHold('admin-1', {
      payableId: 'ap-1',
      disputeId: 'disp-1',
      heldAmountVnd: 1_500_000,
      reason: 'Tranh chấp chất lượng lô hàng',
    });

    if (!('sourceBucket' in hold)) throw new Error('Expected a payable hold');
    expect(hold.sourceBucket).toBe(DebtBucket.AVAILABLE);
    expect(tx.payable.update).toHaveBeenCalledWith({
      where: { id: 'ap-1' },
      data: expect.objectContaining({
        availableAmountVnd: 3_500_000n,
        heldAmountVnd: 1_500_000n,
      }),
    });
    expect(ledger.appendEntry).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        signedAmountVnd: 0n,
        fromBucket: DebtBucket.AVAILABLE,
        toBucket: DebtBucket.HELD,
        movementAmountVnd: 1_500_000n,
      }),
    );
  });

  it('reduces AR first before creating OverpaidRefundRequired outbox (BR-DEBT-011)', async () => {
    const tx: any = {
      debtAdjustment: {
        findUnique: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockImplementation(({ data }) =>
          Promise.resolve({ id: 'adj-1', ...data }),
        ),
      },
      receivable: {
        findUnique: vi.fn().mockResolvedValue({ id: 'ar-1', buyerId: 'buyer-1' }),
        findUniqueOrThrow: vi.fn().mockResolvedValue({
          id: 'ar-1',
          buyerId: 'buyer-1',
          vendorOrderId: 'vo-1',
          outstandingAmountVnd: 1_200_000n,
          recordStatus: DebtRecordStatus.OPEN,
          version: 0,
        }),
        update: vi.fn().mockResolvedValue({}),
      },
      creditAccount: { findUnique: vi.fn().mockResolvedValue({ id: 'ca-1' }) },
      debtOutboxEvent: { create: vi.fn().mockResolvedValue({}) },
      debtAuditEvent: { create: vi.fn().mockResolvedValue({}) },
    };
    prisma.$transaction.mockImplementationOnce(async (cb: any) => cb(tx));

    const result = await service.applyAdjustment('admin-1', {
      obligationType: DebtType.AR,
      obligationId: 'ar-1',
      decisionRef: 'DEC-011',
      reasonCode: DebtAdjustmentReasonCode.DISPUTE_GOODS_REDUCTION,
      responsibility: DebtResponsibility.VENDOR,
      signedAmountVnd: -2_000_000,
      reason: 'Giảm 2tr, AR còn 1.2tr -> xóa AR 1.2tr và hoàn dư 0.8tr',
      version: 0,
    });

    expect(result.arReductionVnd).toBe(1_200_000n);
    expect(result.refundDueVnd).toBe(800_000n);
    expect(tx.receivable.update).toHaveBeenCalledWith({
      where: { id: 'ar-1' },
      data: expect.objectContaining({
        outstandingAmountVnd: 0n,
        recordStatus: DebtRecordStatus.CLOSED,
      }),
    });
    expect(tx.debtOutboxEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        eventType: 'OverpaidRefundRequired',
      }),
    });
  });

  it('releases hold without reducing AP when responsibility is CARRIER', async () => {
    const tx: any = {
      debtAdjustment: {
        findUnique: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockImplementation(({ data }) =>
          Promise.resolve({ id: 'adj-2', ...data }),
        ),
      },
      payable: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'ap-1',
          vendorId: 'vendor-1',
          outstandingAmountVnd: 5_000_000n,
          heldAmountVnd: 1_500_000n,
          availableAmountVnd: 3_500_000n,
          finalizedUnpaidAmountVnd: 0n,
          version: 1,
        }),
        update: vi.fn().mockResolvedValue({}),
      },
      debtHold: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'hold-1',
          payableId: 'ap-1',
          remainingAmountVnd: 1_500_000n,
          sourceBucket: DebtBucket.AVAILABLE,
          status: DebtHoldStatus.ACTIVE,
        }),
        update: vi.fn().mockResolvedValue({}),
      },
      debtAuditEvent: { create: vi.fn().mockResolvedValue({}) },
    };
    prisma.$transaction.mockImplementationOnce(async (cb: any) => cb(tx));

    const res = await service.applyAdjustment('admin-1', {
      obligationType: DebtType.AP,
      obligationId: 'ap-1',
      decisionRef: 'DEC-CARRIER',
      reasonCode: DebtAdjustmentReasonCode.CARRIER_FAULT,
      responsibility: DebtResponsibility.CARRIER,
      signedAmountVnd: -1_500_000,
      reason: 'Lỗi vận chuyển, giải tỏa hold cho Vendor',
      version: 1,
      holdId: 'hold-1',
    });

    expect(res.apReductionVnd).toBe(0n);
    expect(tx.payable.update).toHaveBeenCalledWith({
      where: { id: 'ap-1' },
      data: expect.objectContaining({
        heldAmountVnd: 0n,
        availableAmountVnd: 5_000_000n,
      }),
    });
    expect(tx.debtHold.update).toHaveBeenCalledWith({
      where: { id: 'hold-1' },
      data: expect.objectContaining({ status: DebtHoldStatus.RELEASED }),
    });
  });

  it('creates OPEN VendorRecovery without negative AP when VENDOR reduction exceeds available/held', async () => {
    const tx: any = {
      debtAdjustment: {
        findUnique: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockImplementation(({ data }) =>
          Promise.resolve({ id: 'adj-3', ...data }),
        ),
      },
      payable: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'ap-1',
          vendorId: 'vendor-1',
          outstandingAmountVnd: 500_000n,
          heldAmountVnd: 0n,
          availableAmountVnd: 500_000n,
          finalizedUnpaidAmountVnd: 0n,
          version: 0,
        }),
        update: vi.fn().mockResolvedValue({}),
      },
      vendorRecovery: {
        create: vi.fn().mockImplementation(({ data }) =>
          Promise.resolve({ id: 'rec-1', ...data }),
        ),
      },
      debtAuditEvent: { create: vi.fn().mockResolvedValue({}) },
    };
    prisma.$transaction.mockImplementationOnce(async (cb: any) => cb(tx));

    const res = await service.applyAdjustment('admin-1', {
      obligationType: DebtType.AP,
      obligationId: 'ap-1',
      decisionRef: 'DEC-REC',
      reasonCode: DebtAdjustmentReasonCode.VENDOR_FAULT,
      responsibility: DebtResponsibility.VENDOR,
      signedAmountVnd: -1_200_000,
      reason: 'Vendor phải bồi thường vượt phần AP chưa chi',
      version: 0,
    });

    expect(res.apReductionVnd).toBe(500_000n);
    expect(res.recovery?.status).toBe(VendorRecoveryStatus.OPEN);
    expect(res.recovery?.originalAmountVnd).toBe(700_000n);
    expect(tx.payable.update).toHaveBeenCalledWith({
      where: { id: 'ap-1' },
      data: expect.objectContaining({
        outstandingAmountVnd: 0n,
        availableAmountVnd: 0n,
      }),
    });
  });

  it('throws STALE_VERSION on outdated version', async () => {
    const tx: any = {
      debtAdjustment: { findUnique: vi.fn().mockResolvedValue(null) },
      payable: {
        findUnique: vi.fn().mockResolvedValue({ id: 'ap-1', version: 3 }),
      },
    };
    prisma.$transaction.mockImplementationOnce(async (cb: any) => cb(tx));

    await expect(
      service.applyAdjustment('admin-1', {
        obligationType: DebtType.AP,
        obligationId: 'ap-1',
        decisionRef: 'DEC-STALE',
        reasonCode: DebtAdjustmentReasonCode.MANUAL_CORRECTION,
        responsibility: DebtResponsibility.VENDOR,
        signedAmountVnd: -100_000,
        reason: 'Test stale',
        version: 2,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.STALE_VERSION });
  });
});
