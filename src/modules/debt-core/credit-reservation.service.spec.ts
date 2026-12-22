import { ConfigService } from '@nestjs/config';
import { describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '../../common/errors/error-code.js';
import {
  CreditAccountStatus,
  CreditDueAnchor,
  CreditReservationStatus,
  DebtPaymentMode,
  PaymentAttemptStatus,
  PaymentStatus,
  PaymentSummaryStatus,
} from '../../generated/prisma/enums.js';
import { CreditReservationService } from './credit-reservation.service.js';

describe('CreditReservationService', () => {
  const activePolicy = {
    id: 'pol-1',
    accountId: 'acc-1',
    versionNo: 1,
    creditLimitVnd: 50_000_000n,
    minUpfrontBps: 2000,
    depositOnReceiptAllowed: true,
    minReceiptDepositBps: 3000,
    partialCreditAllowed: true,
    fullCreditAllowed: true,
    termDays: 30,
    dueAnchor: CreditDueAnchor.ACCEPTED_AT,
    effectiveFrom: new Date('2026-01-01T00:00:00Z'),
    effectiveTo: null,
    acceptedAt: new Date('2026-01-02T00:00:00Z'),
    overdueBlock: true,
    graceMinutes: 30,
  };

  const makeContext = () => {
    const tx: any = {
      $executeRaw: vi.fn().mockResolvedValue(1),
      $queryRaw: vi.fn().mockResolvedValue([]),
      creditBudget: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'bud-1',
          singletonKey: 'GLOBAL',
          limitAmountVnd: 100_000_000n,
          enabled: true,
        }),
        findUniqueOrThrow: vi.fn().mockResolvedValue({
          id: 'bud-1',
          singletonKey: 'GLOBAL',
          limitAmountVnd: 100_000_000n,
          enabled: true,
        }),
        create: vi.fn(),
      },
      creditAccount: {
        findUnique: vi.fn(),
      },
      receivable: {
        aggregate: vi.fn().mockResolvedValue({ _sum: { outstandingAmountVnd: 0n } }),
      },
      creditReservation: {
        aggregate: vi.fn().mockResolvedValue({ _sum: { remainingAmountVnd: 0n } }),
        create: vi.fn().mockImplementation(({ data }) =>
          Promise.resolve({ id: `res-${data.vendorOrderId}`, ...data }),
        ),
        findMany: vi.fn(),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      parentOrder: {
        findUnique: vi.fn(),
      },
    };

    const prisma: any = {
      receivable: {
        aggregate: vi.fn().mockResolvedValue({ _sum: { outstandingAmountVnd: 0n } }),
      },
      creditReservation: {
        aggregate: vi.fn().mockResolvedValue({ _sum: { remainingAmountVnd: 0n } }),
        findMany: vi.fn(),
      },
      creditAccount: {
        findUnique: vi.fn(),
      },
      $transaction: vi.fn().mockImplementation(async (cb) => cb(tx)),
    };

    const config = new ConfigService({ DEFAULT_PLATFORM_CREDIT_BUDGET_VND: '100000000' });
    const service = new CreditReservationService(prisma, config);
    return { service, prisma, tx };
  };

  it('reserveForOrder reserves each vendor order amount using its own upfront ratio', async () => {
    const { service, tx } = makeContext();
    tx.creditAccount.findUnique
      .mockResolvedValueOnce({ id: 'acc-1' })
      .mockResolvedValueOnce({
        id: 'acc-1',
        buyerId: 'buyer-1',
        status: CreditAccountStatus.ACTIVE,
        creditLimitVnd: 50_000_000n,
        activePolicyVersion: activePolicy,
      });

    const result = await service.reserveForOrder(tx, {
      buyerId: 'buyer-1',
      checkoutAttemptId: 'att-1',
      paymentMode: DebtPaymentMode.DEPOSIT_ON_RECEIPT,
      upfrontBps: 3000,
      policyVersionId: 'pol-1',
      expiresAt: new Date('2026-12-01T00:00:00Z'),
      vendorOrders: [
        { vendorOrderId: 'vo-1', vendorId: 'vendor-1', goodsAmountVnd: 6_000_000 },
        { vendorOrderId: 'vo-2', vendorId: 'vendor-1', goodsAmountVnd: 4_000_000 },
      ],
    });

    expect(result.totalUpfrontGoodsVnd).toBe(3_000_000);
    expect(result.requiredCreditVnd).toBe(7_000_000);
    expect(result.upfrontGoodsByVendorOrder.get('vo-1')).toBe(1_800_000);
    expect(result.upfrontGoodsByVendorOrder.get('vo-2')).toBe(1_200_000);
    expect(result.reservations).toHaveLength(2);
    expect(tx.creditReservation.create).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        data: expect.objectContaining({
          vendorOrderId: 'vo-1',
          reservedAmountVnd: 4_200_000n,
          remainingAmountVnd: 4_200_000n,
          status: CreditReservationStatus.RESERVED,
          sourceKey: 'vo-1:att-1',
        }),
      }),
    );
    expect(tx.creditReservation.create).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        data: expect.objectContaining({
          vendorOrderId: 'vo-2',
          reservedAmountVnd: 2_800_000n,
          remainingAmountVnd: 2_800_000n,
          sourceKey: 'vo-2:att-1',
        }),
      }),
    );
  });

  it('reserveForOrder throws CREDIT_LIMIT_EXCEEDED when available credit is insufficient', async () => {
    const { service, tx } = makeContext();
    tx.creditAccount.findUnique
      .mockResolvedValueOnce({ id: 'acc-1' })
      .mockResolvedValueOnce({
        id: 'acc-1',
        buyerId: 'buyer-1',
        status: CreditAccountStatus.ACTIVE,
        creditLimitVnd: 50_000_000n,
        activePolicyVersion: activePolicy,
      });

    // overdue check -> 0, account open AR -> 35M, account active reservations -> 10M (5M left)
    tx.receivable.aggregate
      .mockResolvedValueOnce({ _sum: { outstandingAmountVnd: 0n } })
      .mockResolvedValueOnce({ _sum: { outstandingAmountVnd: 35_000_000n } });
    tx.creditReservation.aggregate.mockResolvedValueOnce({
      _sum: { remainingAmountVnd: 10_000_000n },
    });

    await expect(
      service.reserveForOrder(tx, {
        buyerId: 'buyer-1',
        checkoutAttemptId: 'att-1',
        paymentMode: DebtPaymentMode.DEPOSIT_ON_RECEIPT,
        upfrontBps: 3000,
        expiresAt: new Date('2026-12-01T00:00:00Z'),
        vendorOrders: [{ vendorOrderId: 'vo-1', vendorId: 'vendor-1', goodsAmountVnd: 10_000_000 }],
      }),
    ).rejects.toMatchObject({ code: ErrorCode.CREDIT_LIMIT_EXCEEDED });
  });

  it('reserveForOrder does not use the global budget to authorize vendor-funded credit', async () => {
    const { service, tx } = makeContext();
    tx.creditAccount.findUnique
      .mockResolvedValueOnce({ id: 'acc-1' })
      .mockResolvedValueOnce({
        id: 'acc-1',
        buyerId: 'buyer-1',
        status: CreditAccountStatus.ACTIVE,
        creditLimitVnd: 50_000_000n,
        activePolicyVersion: activePolicy,
      });

    // Account has 0 exposure (50M available), but platform exposure is 95M (only 5M budget left)
    tx.receivable.aggregate
      .mockResolvedValueOnce({ _sum: { outstandingAmountVnd: 0n } })
      .mockResolvedValueOnce({ _sum: { outstandingAmountVnd: 0n } })
      .mockResolvedValueOnce({ _sum: { outstandingAmountVnd: 80_000_000n } });
    tx.creditReservation.aggregate
      .mockResolvedValueOnce({ _sum: { remainingAmountVnd: 0n } })
      .mockResolvedValueOnce({ _sum: { remainingAmountVnd: 15_000_000n } });

    await expect(
      service.reserveForOrder(tx, {
        buyerId: 'buyer-1',
        checkoutAttemptId: 'att-1',
        paymentMode: DebtPaymentMode.DEPOSIT_ON_RECEIPT,
        upfrontBps: 3000,
        expiresAt: new Date('2026-12-01T00:00:00Z'),
        vendorOrders: [{ vendorOrderId: 'vo-1', vendorId: 'vendor-1', goodsAmountVnd: 10_000_000 }],
      }),
    ).resolves.toMatchObject({ requiredCreditVnd: 7_000_000 });
  });

  it('reserveForOrder throws OVERDUE_DEBT when overdueBlock is enabled and buyer has overdue AR', async () => {
    const { service, tx } = makeContext();
    tx.creditAccount.findUnique
      .mockResolvedValueOnce({ id: 'acc-1' })
      .mockResolvedValueOnce({
        id: 'acc-1',
        buyerId: 'buyer-1',
        status: CreditAccountStatus.ACTIVE,
        creditLimitVnd: 50_000_000n,
        activePolicyVersion: activePolicy,
      });

    tx.receivable.aggregate.mockResolvedValueOnce({
      _sum: { outstandingAmountVnd: 2_000_000n },
    });

    await expect(
      service.reserveForOrder(tx, {
        buyerId: 'buyer-1',
        checkoutAttemptId: 'att-1',
        paymentMode: DebtPaymentMode.FULL_CREDIT,
        expiresAt: new Date('2026-12-01T00:00:00Z'),
        vendorOrders: [{ vendorOrderId: 'vo-1', vendorId: 'vendor-1', goodsAmountVnd: 5_000_000 }],
      }),
    ).rejects.toMatchObject({ code: ErrorCode.OVERDUE_DEBT });
  });

  it('reserveForOrder rejects SUSPENDED and PENDING_ACCEPTANCE accounts with exact ErrorCode', async () => {
    const { service, tx } = makeContext();
    tx.creditAccount.findUnique
      .mockResolvedValueOnce({ id: 'acc-1' })
      .mockResolvedValueOnce({
        id: 'acc-1',
        buyerId: 'buyer-1',
        status: CreditAccountStatus.SUSPENDED,
        creditLimitVnd: 50_000_000n,
        activePolicyVersion: activePolicy,
      });

    await expect(
      service.reserveForOrder(tx, {
        buyerId: 'buyer-1',
        checkoutAttemptId: 'att-1',
        paymentMode: DebtPaymentMode.FULL_CREDIT,
        expiresAt: new Date(),
        vendorOrders: [{ vendorOrderId: 'vo-1', vendorId: 'vendor-1', goodsAmountVnd: 5_000_000 }],
      }),
    ).rejects.toMatchObject({ code: ErrorCode.CREDIT_SUSPENDED });

    tx.creditAccount.findUnique
      .mockResolvedValueOnce({ id: 'acc-1' })
      .mockResolvedValueOnce({
        id: 'acc-1',
        buyerId: 'buyer-1',
        status: CreditAccountStatus.PENDING_ACCEPTANCE,
        creditLimitVnd: 0n,
        activePolicyVersion: null,
      });

    await expect(
      service.reserveForOrder(tx, {
        buyerId: 'buyer-1',
        checkoutAttemptId: 'att-1',
        paymentMode: DebtPaymentMode.FULL_CREDIT,
        expiresAt: new Date(),
        vendorOrders: [{ vendorOrderId: 'vo-1', vendorId: 'vendor-1', goodsAmountVnd: 5_000_000 }],
      }),
    ).rejects.toMatchObject({ code: ErrorCode.POLICY_NOT_ACCEPTED });
  });

  it('commitReservationsForOrder and releaseReservationsForOrder transition states idempotently', async () => {
    const { service, tx } = makeContext();
    tx.creditReservation.findMany.mockResolvedValueOnce([
      { id: 'r-1', accountId: 'acc-1', vendorOrderId: 'vo-1' },
    ]);
    tx.creditReservation.updateMany.mockResolvedValueOnce({ count: 1 });

    const committed = await service.commitReservationsForOrder(tx, 'po-1');
    expect(committed).toBe(1);
    expect(tx.creditReservation.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: CreditReservationStatus.COMMITTED }),
      }),
    );

    tx.creditReservation.findMany.mockResolvedValueOnce([]);
    const idempotentRelease = await service.releaseReservationsForOrder(
      tx,
      'po-1',
      CreditReservationStatus.RELEASED,
    );
    expect(idempotentRelease).toBe(0);

    tx.creditReservation.findMany.mockResolvedValueOnce([
      { id: 'r-1', accountId: 'acc-1', vendorOrderId: 'vo-1' },
    ]);
    tx.creditReservation.updateMany.mockResolvedValueOnce({ count: 1 });
    const released = await service.releaseReservationsForOrder(
      tx,
      'po-1',
      CreditReservationStatus.RELEASED,
    );
    expect(released).toBe(1);
    expect(tx.creditReservation.updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: CreditReservationStatus.RELEASED,
          remainingAmountVnd: 0n,
        }),
      }),
    );
  });

  it('expireStaleReservations skips orders with PENDING payment/attempt and expires others', async () => {
    const { service, prisma, tx } = makeContext();
    const now = new Date('2026-11-27T12:00:00Z');
    prisma.creditReservation.findMany.mockResolvedValue([
      {
        id: 'res-pending',
        accountId: 'acc-1',
        vendorOrderId: 'vo-1',
        vendorOrder: { parentOrderId: 'po-pending' },
      },
      {
        id: 'res-expired',
        accountId: 'acc-2',
        vendorOrderId: 'vo-2',
        vendorOrder: { parentOrderId: 'po-expired' },
      },
    ]);

    tx.parentOrder.findUnique
      .mockResolvedValueOnce({
        id: 'po-pending',
        paymentStatus: PaymentStatus.PENDING,
        payment: {
          status: PaymentSummaryStatus.PENDING,
          attempts: [{ id: 'att-pending', status: PaymentAttemptStatus.PENDING }],
        },
      })
      .mockResolvedValueOnce({
        id: 'po-expired',
        paymentStatus: PaymentStatus.PENDING,
        payment: null,
      });

    tx.creditReservation.updateMany.mockResolvedValueOnce({ count: 1 });

    const count = await service.expireStaleReservations(now);

    expect(count).toBe(1);
    expect(tx.creditReservation.updateMany).toHaveBeenCalledTimes(1);
    expect(tx.creditReservation.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: { in: ['res-expired'] } }),
        data: expect.objectContaining({
          status: CreditReservationStatus.EXPIRED,
          remainingAmountVnd: 0n,
        }),
      }),
    );
  });
});
