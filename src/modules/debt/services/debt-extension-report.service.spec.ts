import { ConfigService } from '@nestjs/config';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '../../../common/errors/error-code.js';
import {
  DebtLedgerEntryType,
  DebtRecordStatus,
  DebtType,
  ExtensionRequestStatus,
} from '../../../generated/prisma/enums.js';
import { DebtExtensionReportService } from './debt-extension-report.service.js';

vi.mock('../../debt-core/debt-lock.js', () => ({
  lockReceivables: vi.fn().mockResolvedValue(undefined),
}));

describe('DebtExtensionReportService', () => {
  let service: DebtExtensionReportService;
  let prisma: any;

  beforeEach(() => {
    prisma = {
      debtLedgerEntry: { findMany: vi.fn() },
      receivable: { findMany: vi.fn() },
      payable: { findMany: vi.fn() },
      vendorProfile: { findUnique: vi.fn() },
      settlement: { findFirst: vi.fn() },
      $transaction: vi.fn(),
    };
    const config = {
      get: vi.fn((k: string) =>
        k === 'DEFAULT_PLATFORM_CREDIT_BUDGET_VND' ? '100000000' : undefined,
      ),
    } as unknown as ConfigService;

    service = new DebtExtensionReportService(prisma, config);
  });

  it('requests extension and approves it with DueDateHistory & version checks', async () => {
    const oldDue = new Date('2026-12-01T16:59:59.000Z');
    const requestedDue = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);

    const txReq: any = {
      receivable: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'ar-1',
          buyerId: 'buyer-1',
          recordStatus: DebtRecordStatus.OPEN,
          outstandingAmountVnd: 2_000_000n,
          dueAt: oldDue,
          version: 0,
        }),
      },
      extensionRequest: {
        findFirst: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockImplementation(({ data }) =>
          Promise.resolve({ id: 'ext-1', version: 0, ...data }),
        ),
      },
      debtAuditEvent: { create: vi.fn().mockResolvedValue({}) },
    };
    prisma.$transaction.mockImplementationOnce(async (cb: any) => cb(txReq));

    const ext = await service.requestExtension('buyer-1', 'ar-1', {
      requestedDueAt: requestedDue.toISOString(),
      reason: 'Chờ giải ngân từ hợp đồng đầu ra',
      version: 0,
    });
    expect(ext.status).toBe(ExtensionRequestStatus.SUBMITTED);

    const txApp: any = {
      extensionRequest: {
        findUnique: vi.fn().mockResolvedValue({ id: 'ext-1', receivableId: 'ar-1' }),
        findUniqueOrThrow: vi.fn().mockResolvedValue(ext),
        update: vi.fn().mockImplementation(({ data }) =>
          Promise.resolve({ ...ext, ...data }),
        ),
      },
      receivable: {
        findUniqueOrThrow: vi.fn().mockResolvedValue({
          id: 'ar-1',
          dueAt: oldDue,
          recordStatus: DebtRecordStatus.OPEN,
          outstandingAmountVnd: 2_000_000n,
        }),
        update: vi.fn().mockResolvedValue({}),
      },
      dueDateHistory: { create: vi.fn().mockResolvedValue({}) },
      debtAuditEvent: { create: vi.fn().mockResolvedValue({}) },
    };
    prisma.$transaction.mockImplementationOnce(async (cb: any) => cb(txApp));

    const approved = await service.reviewExtension('admin-1', 'ext-1', true, {
      version: 0,
      reason: 'Khách hàng có lịch sử thanh toán tốt',
    });

    expect(approved.status).toBe(ExtensionRequestStatus.APPROVED);
    expect(txApp.dueDateHistory.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        receivableId: 'ar-1',
        oldDueAt: oldDue,
        newDueAt: requestedDue,
      }),
    });
  });

  it('rejects duplicate SUBMITTED extension request', async () => {
    const tx: any = {
      receivable: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'ar-1',
          buyerId: 'buyer-1',
          recordStatus: DebtRecordStatus.OPEN,
          outstandingAmountVnd: 2_000_000n,
          dueAt: new Date('2026-12-01T00:00:00Z'),
          version: 0,
        }),
      },
      extensionRequest: {
        findFirst: vi.fn().mockResolvedValue({ id: 'ext-existing' }),
      },
    };
    prisma.$transaction.mockImplementationOnce(async (cb: any) => cb(tx));

    await expect(
      service.requestExtension('buyer-1', 'ar-1', {
        requestedDueAt: new Date(Date.now() + 20 * 24 * 60 * 60 * 1000).toISOString(),
        reason: 'Trùng yêu cầu',
        version: 0,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.DUPLICATE_APPLICATION });
  });

  it('computes buyer statement opening/closing balances and sanitizes CSV formula injection', async () => {
    prisma.debtLedgerEntry.findMany.mockResolvedValue([
      {
        id: 'e1',
        receivableId: 'ar-1',
        entryType: DebtLedgerEntryType.AR_RECOGNIZED,
        signedAmountVnd: 5_000_000n,
        referenceType: 'DELIVERY_ACCEPTANCE',
        referenceId: 'acc-1',
        effectiveAt: new Date('2026-10-15T00:00:00Z'),
        reason: 'Old debt',
        receivable: { vendorOrderId: 'vo-1' },
      },
      {
        id: 'e2',
        receivableId: 'ar-2',
        entryType: DebtLedgerEntryType.AR_RECOGNIZED,
        signedAmountVnd: 3_000_000n,
        referenceType: 'DELIVERY_ACCEPTANCE',
        referenceId: 'acc-2',
        effectiveAt: new Date('2026-11-05T00:00:00Z'),
        reason: '=CMD("calc")',
        receivable: { vendorOrderId: 'vo-2' },
      },
      {
        id: 'e3',
        receivableId: 'ar-1',
        entryType: DebtLedgerEntryType.AR_PAYMENT_APPLIED,
        signedAmountVnd: -2_000_000n,
        referenceType: 'DEBT_PAYMENT',
        referenceId: 'pay-1',
        effectiveAt: new Date('2026-11-10T00:00:00Z'),
        reason: 'Partial payment',
        receivable: { vendorOrderId: 'vo-1' },
      },
    ]);

    const json = await service.getBuyerStatement(
      'buyer-1',
      '2026-11-01',
      '2026-11-30',
      'json',
    );
    expect(json.format).toBe('json');
    if (json.format === 'json') {
      expect(json.opening).toBe(5_000_000n);
      expect(json.created).toBe(3_000_000n);
      expect(json.netPaid).toBe(2_000_000n);
      expect(json.closing).toBe(6_000_000n);
    }

    const csvRes = await service.getBuyerStatement(
      'buyer-1',
      '2026-11-01',
      '2026-11-30',
      'csv',
    );
    expect(csvRes.format).toBe('csv');
    if (csvRes.format === 'csv') {
      expect(csvRes.csv).toContain("'=CMD(\"\"calc\"\")");
    }
  });

  it('computes 6-bucket admin aging without double-counting overdue into total', async () => {
    const asOf = new Date('2026-11-27T10:00:00.000Z'); // 17:00 UTC+7 on 2026-11-27
    prisma.receivable.findMany.mockResolvedValueOnce([
      { dueAt: new Date('2026-11-30T16:59:59.000Z'), outstandingAmountVnd: 1_000_000n }, // NOT_DUE
      { dueAt: new Date('2026-11-27T16:59:59.000Z'), outstandingAmountVnd: 2_000_000n }, // DUE_TODAY
      { dueAt: new Date('2026-11-24T16:59:59.000Z'), outstandingAmountVnd: 3_000_000n }, // OVERDUE_1_7 (3 days)
      { dueAt: new Date('2026-11-15T16:59:59.000Z'), outstandingAmountVnd: 4_000_000n }, // OVERDUE_8_15 (12 days)
      { dueAt: new Date('2026-11-05T16:59:59.000Z'), outstandingAmountVnd: 5_000_000n }, // OVERDUE_16_30 (22 days)
      { dueAt: new Date('2026-10-15T16:59:59.000Z'), outstandingAmountVnd: 6_000_000n }, // OVERDUE_31_PLUS (43 days)
    ]);

    const aging = await service.getAdminAging(DebtType.AR, asOf.toISOString());
    expect(aging.buckets).toHaveLength(6);
    expect(aging.total).toBe(21_000_000n);
    expect(aging.overdue).toBe(18_000_000n);
    expect(aging.buckets.find((b) => b.key === 'NOT_DUE')?.amountVnd).toBe(1_000_000n);
    expect(aging.buckets.find((b) => b.key === 'DUE_TODAY')?.amountVnd).toBe(2_000_000n);
    expect(aging.buckets.find((b) => b.key === 'OVERDUE_31_PLUS')?.amountVnd).toBe(6_000_000n);
  });
});
