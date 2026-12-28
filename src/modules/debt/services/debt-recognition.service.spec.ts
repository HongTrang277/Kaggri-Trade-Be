import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '../../../common/errors/error-code.js';
import {
  CreditReservationStatus,
  DebtPaymentMode,
  OrderActorType,
  OrderFinancialStatus,
  PaymentStatus,
} from '../../../generated/prisma/enums.js';
import type { DebtCollectionLotService } from './debt-collection-lot.service.js';
import { DebtLedgerService } from './debt-ledger.service.js';
import { DebtRecognitionService } from './debt-recognition.service.js';

vi.mock('../../debt-core/debt-lock.js', () => ({
  lockCreditBudget: vi.fn().mockResolvedValue(undefined),
  lockCreditAccounts: vi.fn().mockResolvedValue(undefined),
  lockVendorOrders: vi.fn().mockResolvedValue(undefined),
}));

describe('DebtRecognitionService', () => {
  let service: DebtRecognitionService;
  let ledger: DebtLedgerService;

  beforeEach(() => {
    ledger = new DebtLedgerService();
    const lots = {
      readVendorPayableTermDays: () => 7,
      recognizePendingLotsOnAcceptance: vi.fn(async (_tx, _id, accepted: bigint) => ({
        lots: [],
        payables: accepted === 10_000_000n ? [{ originalAmountVnd: 1_900_000n }] : [],
        overpaidRefundVnd: 0n,
      })),
    } as unknown as DebtCollectionLotService;
    service = new DebtRecognitionService(ledger, lots);
  });

  const makeTx = (overrides: Record<string, any> = {}) => {
    const ledgerEntries: any[] = [];
    const tx: any = {
      vendorOrder: {
        findUnique: vi
          .fn()
          .mockResolvedValueOnce({
            id: 'vo-1',
            paymentMode: overrides.paymentMode ?? DebtPaymentMode.PARTIAL_CREDIT,
            parentOrder: { buyerId: 'buyer-1' },
          })
          .mockResolvedValueOnce({
            id: 'vo-1',
            orderNumber: 'VO-001',
            parentOrderId: 'po-1',
            vendorId: 'vendor-1',
            paymentMode: overrides.paymentMode ?? DebtPaymentMode.PARTIAL_CREDIT,
            financialStatus: overrides.financialStatus ?? OrderFinancialStatus.FINANCIAL_AUTHORIZED,
            merchandiseSubtotalVnd: overrides.merchandiseSubtotalVnd ?? 10_000_000n,
            shippingFeeVnd: overrides.shippingFeeVnd ?? 0n,
            requiredUpfrontGoodsVnd: overrides.requiredUpfrontGoodsVnd ?? 2_000_000n,
            paymentTermsSnapshot: null,
            parentOrder: {
              buyerId: 'buyer-1',
              policyVersionId: 'pol-1',
              paymentStatus: overrides.paymentStatus ?? PaymentStatus.SUCCEEDED,
            },
            creditReservations: overrides.creditReservations ?? [
              {
                id: 'res-1',
                policyVersionId: 'pol-1',
                remainingAmountVnd: 8_000_000n,
                status: CreditReservationStatus.COMMITTED,
              },
            ],
          }),
      },
      creditAccount: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'ca-1',
          activePolicyVersionId: 'pol-1',
        }),
      },
      creditPolicyVersion: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'pol-1',
          termDays: 30,
        }),
      },
      creditReservation: {
        update: vi.fn().mockResolvedValue({}),
      },
      vendorAgreement: {
        findFirst: vi.fn().mockResolvedValue({
          agreementNumber: 'KAG-2026-001',
          template: { version: '1.0' },
        }),
      },
      receivable: {
        findUnique: vi.fn().mockResolvedValue(overrides.existingReceivable ?? null),
        create: vi.fn().mockImplementation(({ data }) =>
          Promise.resolve({ id: 'ar-1', version: 0, ...data }),
        ),
      },
      collectionLot: { count: vi.fn().mockResolvedValue(1) },
      payable: {
        findMany: vi.fn().mockResolvedValue(overrides.existingPayable ? [overrides.existingPayable] : []),
        findUnique: vi.fn().mockResolvedValue(overrides.existingPayable ?? null),
        create: vi.fn().mockImplementation(({ data }) =>
          Promise.resolve({ id: 'ap-1', version: 0, ...data }),
        ),
      },
      debtLedgerEntry: {
        findUnique: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockImplementation(({ data }) => {
          const entry = { id: `le-${ledgerEntries.length + 1}`, ...data };
          ledgerEntries.push(entry);
          return Promise.resolve(entry);
        }),
        aggregate: vi.fn().mockImplementation(({ where }) => {
          const sum = ledgerEntries
            .filter((e) =>
              where.debtType === 'AR'
                ? e.receivableId === where.receivableId
                : e.payableId === where.payableId,
            )
            .reduce((s, e) => s + e.signedAmountVnd, 0n);
          return Promise.resolve({ _sum: { signedAmountVnd: sum } });
        }),
      },
      debtOutboxEvent: {
        create: vi.fn().mockResolvedValue({ id: 'outbox-1' }),
      },
      debtAuditEvent: {
        create: vi.fn().mockResolvedValue({ id: 'audit-1' }),
      },
    };
    return tx;
  };

  it('recognizes PARTIAL_CREDIT AR and the payable provided by verified collection lots', async () => {
    const tx = makeTx();
    tx.receivable.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 'ar-1', outstandingAmountVnd: 8_000_000n });
    tx.payable.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        id: 'ap-1',
        outstandingAmountVnd: 9_500_000n,
        pendingAmountVnd: 0n,
        heldAmountVnd: 0n,
        availableAmountVnd: 9_500_000n,
        finalizedUnpaidAmountVnd: 0n,
      });

    const acceptedAt = new Date('2026-11-27T08:00:00.000Z');
    const result = await service.recognizeOnDeliveryAccepted(tx, {
      vendorOrderId: 'vo-1',
      acceptanceRef: 'acc-1',
      acceptedAt,
      acceptedGoodsAmountVnd: 10_000_000n,
      actorUserId: 'buyer-1',
      actorType: OrderActorType.BUYER,
    });

    expect(result.idempotent).toBe(false);
    expect(result.arAmountVnd).toBe(8_000_000n);
    expect(result.apAmountVnd).toBe(1_900_000n);
    expect(result.refundDueVnd).toBe(0n);
    expect(tx.creditReservation.update).toHaveBeenCalledWith({
      where: { id: 'res-1' },
      data: expect.objectContaining({
        remainingAmountVnd: 0n,
        status: CreditReservationStatus.CONSUMED,
      }),
    });
    expect(tx.debtOutboxEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ eventType: 'ReceivableCreated' }),
    });
  });

  it('sets dueAt = acceptedAt for DEPOSIT_ON_RECEIPT', async () => {
    const tx = makeTx({
      paymentMode: DebtPaymentMode.DEPOSIT_ON_RECEIPT,
      requiredUpfrontGoodsVnd: 3_000_000n,
      creditReservations: [
        {
          id: 'res-1',
          policyVersionId: 'pol-1',
          remainingAmountVnd: 7_000_000n,
          status: CreditReservationStatus.COMMITTED,
        },
      ],
    });
    tx.receivable.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 'ar-1', outstandingAmountVnd: 7_000_000n });
    tx.payable.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        id: 'ap-1',
        outstandingAmountVnd: 9_500_000n,
        pendingAmountVnd: 0n,
        heldAmountVnd: 0n,
        availableAmountVnd: 9_500_000n,
        finalizedUnpaidAmountVnd: 0n,
      });

    const acceptedAt = new Date('2026-11-27T08:00:00.000Z');
    const result = await service.recognizeOnDeliveryAccepted(tx, {
      vendorOrderId: 'vo-1',
      acceptanceRef: 'acc-dep',
      acceptedAt,
      acceptedGoodsAmountVnd: 10_000_000n,
    });

    expect(result.receivable?.dueAt).toEqual(acceptedAt);
    expect(result.arAmountVnd).toBe(7_000_000n);
  });

  it('creates AP without AR for FULL_PAYMENT and handles overpaid deposit without negative AR', async () => {
    // Case 1: FULL_PAYMENT
    const txFull = makeTx({
      paymentMode: DebtPaymentMode.FULL_PAYMENT,
      requiredUpfrontGoodsVnd: 10_000_000n,
      creditReservations: [],
    });
    txFull.payable.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        id: 'ap-1',
        outstandingAmountVnd: 9_500_000n,
        pendingAmountVnd: 0n,
        heldAmountVnd: 0n,
        availableAmountVnd: 9_500_000n,
        finalizedUnpaidAmountVnd: 0n,
      });

    const resFull = await service.recognizeOnDeliveryAccepted(txFull, {
      vendorOrderId: 'vo-1',
      acceptanceRef: 'acc-full',
      acceptedAt: new Date('2026-11-27T08:00:00.000Z'),
      acceptedGoodsAmountVnd: 10_000_000n,
    });
    expect(resFull.receivable).toBeNull();
    expect(resFull.arAmountVnd).toBe(0n);
    expect(resFull.apAmountVnd).toBe(1_900_000n);

    // Case 2: Overpaid upfront (upfront 5M, accepted 3M -> refundDue 2M, AR = 0)
    const txOver = makeTx({
      paymentMode: DebtPaymentMode.DEPOSIT_ON_RECEIPT,
      requiredUpfrontGoodsVnd: 5_000_000n,
      creditReservations: [
        {
          id: 'res-1',
          policyVersionId: 'pol-1',
          remainingAmountVnd: 5_000_000n,
          status: CreditReservationStatus.COMMITTED,
        },
      ],
    });
    txOver.payable.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        id: 'ap-1',
        outstandingAmountVnd: 2_850_000n,
        pendingAmountVnd: 0n,
        heldAmountVnd: 0n,
        availableAmountVnd: 2_850_000n,
        finalizedUnpaidAmountVnd: 0n,
      });

    const resOver = await service.recognizeOnDeliveryAccepted(txOver, {
      vendorOrderId: 'vo-1',
      acceptanceRef: 'acc-over',
      acceptedAt: new Date('2026-11-27T08:00:00.000Z'),
      acceptedGoodsAmountVnd: 3_000_000n,
    });
    expect(resOver.receivable).toBeNull();
    expect(resOver.refundDueVnd).toBe(2_000_000n);
    expect(txOver.debtOutboxEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ eventType: 'OverpaidRefundRequired' }),
    });
  });

  it('returns idempotently when (vendorOrderId, acceptanceRef) already recognized', async () => {
    const existingPayable = { id: 'ap-1', originalAmountVnd: 9_500_000n };
    const existingReceivable = { id: 'ar-1', originalAmountVnd: 8_000_000n };
    const tx = makeTx({ existingPayable, existingReceivable });

    const res = await service.recognizeOnDeliveryAccepted(tx, {
      vendorOrderId: 'vo-1',
      acceptanceRef: 'acc-1',
      acceptedAt: new Date(),
      acceptedGoodsAmountVnd: 10_000_000n,
    });
    expect(res.idempotent).toBe(true);
    expect(tx.payable.create).not.toHaveBeenCalled();
    expect(tx.debtLedgerEntry.create).not.toHaveBeenCalled();
  });

  it('includes shippingFeeVnd in AR for FULL_CREDIT orders', async () => {
    const tx = makeTx({
      paymentMode: DebtPaymentMode.FULL_CREDIT,
      merchandiseSubtotalVnd: 260_000n,
      shippingFeeVnd: 40_000n,
      requiredUpfrontGoodsVnd: 0n,
      creditReservations: [
        {
          id: 'res-1',
          policyVersionId: 'pol-1',
          remainingAmountVnd: 300_000n,
          status: CreditReservationStatus.COMMITTED,
        },
      ],
    });
    tx.receivable.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 'ar-1', outstandingAmountVnd: 300_000n });

    const acceptedAt = new Date('2026-12-28T08:00:00.000Z');
    const result = await service.recognizeOnDeliveryAccepted(tx, {
      vendorOrderId: 'vo-1',
      acceptanceRef: 'acc-full-credit-ship',
      acceptedAt,
      acceptedGoodsAmountVnd: 260_000n,
    });

    expect(result.idempotent).toBe(false);
    expect(result.arAmountVnd).toBe(300_000n);
    expect(result.refundDueVnd).toBe(0n);
    expect(tx.receivable.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        originalAmountVnd: 300_000n,
        outstandingAmountVnd: 300_000n,
      }),
    });
  });

  it('throws SNAPSHOT_CHANGED when acceptedGoods exceeds committed credit', async () => {
    const tx = makeTx({
      requiredUpfrontGoodsVnd: 0n,
      creditReservations: [
        {
          id: 'res-1',
          policyVersionId: 'pol-1',
          remainingAmountVnd: 5_000_000n,
          status: CreditReservationStatus.COMMITTED,
        },
      ],
    });

    await expect(
      service.recognizeOnDeliveryAccepted(tx, {
        vendorOrderId: 'vo-1',
        acceptanceRef: 'acc-exceed',
        acceptedAt: new Date(),
        acceptedGoodsAmountVnd: 8_000_000n,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.SNAPSHOT_CHANGED });
  });
});
