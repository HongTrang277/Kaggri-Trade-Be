import { describe, expect, it, vi } from 'vitest';
import { DemandForecastService } from './demand-forecast.service.js';
import {
  DemandForecastStatus,
  ForecastLevel,
  ForecastRunStatus,
  ForecastScope,
  UserRole,
} from '../../generated/prisma/enums.js';

function makeRun() {
  return {
    id: 'run-1',
    runKey: 'ai01:2.1.0:2026-12-21:demo',
    runType: 'AI01_DEMAND_V2',
    status: ForecastRunStatus.PUBLISHED,
    modelVersion: 'demand-v2-lgbm-quantile-1.0.0',
    datasetVersion: '2.1.0',
    datasetInputDigest: 'abc',
    originWeekIndex: 156,
    originWeekStart: new Date('2026-12-21'),
    historyWeek0: new Date('2023-12-25'),
    historyWeekLast: new Date('2026-12-14'),
    timezone: 'Asia/Ho_Chi_Minh',
    seed: 20261221,
    isDemoSnapshot: true,
    hasSimulatedData: true,
    selectedMethodsJson: {},
    metricsSummaryJson: {},
    countsJson: {},
    checksumsJson: {},
    errorMessage: null,
    startedAt: new Date('2026-12-21T06:00:00Z'),
    publishedAt: new Date('2026-12-21T06:05:00Z'),
    createdAt: new Date('2026-12-21T06:00:00Z'),
  };
}

function makeForecastRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'df-1',
    runId: 'run-1',
    scope: ForecastScope.MARKET,
    level: ForecastLevel.ITEM,
    vendorId: null,
    vendorName: 'Thị trường toàn sàn',
    seriesCode: 'KGC-RIC-001',
    seriesName: 'Gạo ST25',
    catalogItemCode: 'KGC-RIC-001',
    commodityCode: 'CMD-GAO',
    categorySlug: 'rice-grains',
    regionCode: 'CENTRAL',
    saleUnit: 'KG',
    skuList: null,
    originWeekIndex: 156,
    originWeekStart: new Date('2026-12-21'),
    horizonH: 1,
    targetWeekIndex: 156,
    targetWeekStart: new Date('2026-12-21'),
    validHistoryWeeks: 156,
    contributingVendors13wDemo: 2,
    contributingVendors13wAll: 2,
    status: DemandForecastStatus.OK,
    statusReason: 'Đủ lịch sử',
    committedQtyKg: 120,
    committedDemoQtyKg: 0,
    committedSimQtyKg: 120,
    p10: 150,
    p50: 200,
    p90: 260,
    lgbP50: 200,
    expectedAdditionalKg: 80,
    recent4wAvgKg: 180,
    trendDiffKg: 20,
    trendPct: 11.11,
    method: 'LightGBM_Quantile',
    simulatedSharePct: 95,
    hasSimulatedData: true,
    ...overrides,
  };
}

describe('DemandForecastService (AI-01 RBAC & Privacy Rules)', () => {
  it('blocks vendor from overriding vendorId to read another vendor forecast', async () => {
    const prisma = {
      vendorProfile: { findUnique: vi.fn().mockResolvedValue({ id: 'vendor-a', displayName: 'Vendor A', approvalStatus: 'APPROVED' }) },
    };
    const svc = new DemandForecastService(prisma as never);
    await expect(svc.listVendorDemand('user-a', { vendorId: 'vendor-b' })).rejects.toMatchObject({ status: 403 });
  });

  it('returns 404 when vendor requests detail for an item outside their store', async () => {
    const prisma = {
      vendorProfile: { findUnique: vi.fn().mockResolvedValue({ id: 'vendor-a', displayName: 'Vendor A', approvalStatus: 'APPROVED' }) },
      forecastRun: { findFirst: vi.fn().mockResolvedValue(makeRun()) },
      demandForecast: { findMany: vi.fn().mockResolvedValue([]) },
    };
    const svc = new DemandForecastService(prisma as never);
    await expect(svc.getVendorItemDetail('user-a', 'KGC-OTHER-999', {})).rejects.toMatchObject({ status: 404 });
  });

  it('blocks buyer from using myItemsOnly filter on market demand', async () => {
    const prisma = {
      forecastRun: { findFirst: vi.fn().mockResolvedValue(makeRun()) },
    };
    const svc = new DemandForecastService(prisma as never);
    await expect(svc.listMarketDemand('buyer-1', UserRole.BUYER, { myItemsOnly: true })).rejects.toMatchObject({ status: 403 });
  });

  it('enforces server-side RESTRICTED stripping for Buyer/Vendor when < 3 vendors in 13w, but allows Admin', async () => {
    const restrictedRow = makeForecastRow({ contributingVendors13wDemo: 2, contributingVendors13wAll: 2 });
    const historyRow = {
      weekIndex: 155,
      weekStart: new Date('2026-12-14'),
      orderedQtyKg: 190,
      demoQtyKg: 50,
      simQtyKg: 140,
      unmetQtyKg: 0,
      stockoutFlag: false,
    };
    const prisma = {
      forecastRun: { findFirst: vi.fn().mockResolvedValue(makeRun()) },
      demandForecast: { findMany: vi.fn().mockResolvedValue([restrictedRow]) },
      demandHistoryPoint: { findMany: vi.fn().mockResolvedValue([historyRow]) },
    };
    const svc = new DemandForecastService(prisma as never);

    // Buyer sees RESTRICTED with ALL numbers & history stripped server-side
    const buyerRes = await svc.getMarketItemDetail(UserRole.BUYER, 'KGC-RIC-001', { regionCode: 'CENTRAL' });
    expect(buyerRes.restricted).toBe(true);
    expect(buyerRes.history12w).toEqual([]);
    expect(buyerRes.forecasts4w[0]?.status).toBe(DemandForecastStatus.RESTRICTED);
    expect(buyerRes.forecasts4w[0]?.p50).toBeNull();
    expect(buyerRes.forecasts4w[0]?.committedQtyKg).toBeNull();

    // Admin sees full diagnostic numbers & history
    const adminRes = await svc.getMarketItemDetail(UserRole.ADMIN, 'KGC-RIC-001', { regionCode: 'CENTRAL' });
    expect(adminRes.restricted).toBe(false);
    expect(adminRes.history12w.length).toBe(1);
    expect(adminRes.forecasts4w[0]?.p50).toBe(200);
  });

  it('records audit log when Admin views private vendor demand diagnostics', async () => {
    const createAudit = vi.fn().mockResolvedValue({ id: 'audit-1' });
    const vendorRow = makeForecastRow({
      scope: ForecastScope.VENDOR,
      vendorId: 'vendor-a',
      vendorName: 'Vendor A',
      skuList: 'SKU-1|SKU-2',
    });
    const prisma = {
      vendorProfile: { findUnique: vi.fn().mockResolvedValue({ id: 'vendor-a', displayName: 'Vendor A' }) },
      demandAccessAuditLog: { create: createAudit },
      forecastRun: { findFirst: vi.fn().mockResolvedValue(makeRun()) },
      demandForecast: { findMany: vi.fn().mockResolvedValue([vendorRow]) },
      demandHistoryPoint: { findMany: vi.fn().mockResolvedValue([]) },
      vendorDemandInventoryCheck: { findFirst: vi.fn().mockResolvedValue(null) },
    };
    const svc = new DemandForecastService(prisma as never);
    const res = await svc.adminGetVendorItemDiagnostic('admin-1', 'vendor-a', 'KGC-RIC-001', { regionCode: 'CENTRAL' });
    expect(createAudit).toHaveBeenCalledTimes(1);
    expect(res.scope).toBe(ForecastScope.VENDOR);
    expect(res.skus).toEqual(['SKU-1', 'SKU-2']);
  });

  it('returns only direct history and confirmed demo commitments in DEMO_ONLY mode', async () => {
    const row = makeForecastRow({
      contributingVendors13wDemo: 3, contributingVendors13wAll: 5,
      committedDemoQtyKg: 15, committedSimQtyKg: 105,
    });
    const prisma = {
      forecastRun: { findFirst: vi.fn().mockResolvedValue(makeRun()) },
      demandForecast: { findMany: vi.fn().mockResolvedValue([row]) },
      demandHistoryPoint: { findMany: vi.fn().mockResolvedValue([
        { weekIndex: 155, weekStart: new Date('2026-12-14'), orderedQtyKg: 190, demoQtyKg: 50, simQtyKg: 140, unmetQtyKg: 20, stockoutFlag: true },
      ]) },
    };
    const svc = new DemandForecastService(prisma as never);
    const res = await svc.getMarketItemDetail(UserRole.BUYER, 'KGC-RIC-001', { regionCode: 'CENTRAL', sourceMode: 'DEMO_ONLY' });
    expect(res.forecasts4w[0]).toMatchObject({
      status: DemandForecastStatus.NO_DATA, p10: null, p50: null, p90: null,
      committedQtyKg: 15, committedSimQtyKg: 0, expectedAdditionalKg: null, hasSimulatedData: false,
    });
    expect(res.history12w[0]).toMatchObject({ orderedQtyKg: 50, simQtyKg: 0, unmetQtyKg: 0, stockoutFlag: false });
    expect(res.regionComparison[0]?.p50).toBeNull();
    const experiment = await svc.getMarketItemDetail(UserRole.BUYER, 'KGC-RIC-001', { regionCode: 'CENTRAL' });
    expect(experiment.forecasts4w[0]?.p50).toBe(200);
  });

  it('intersects the specific item and vendor-owned item filters', async () => {
    const findMany = vi.fn().mockResolvedValue([]);
    const prisma = {
      forecastRun: { findFirst: vi.fn().mockResolvedValue(makeRun()) },
      vendorProfile: { findUnique: vi.fn().mockResolvedValue({ id: 'vendor-a' }) },
      product: { findMany: vi.fn().mockResolvedValue([{ catalogItemCode: 'KGC-RIC-001' }, { catalogItemCode: 'KGC-RIC-002' }]) },
      demandForecast: { findMany },
    };
    const svc = new DemandForecastService(prisma as never);
    await svc.listMarketDemand('vendor-user', UserRole.VENDOR, { myItemsOnly: true, catalogItemCode: 'KGC-RIC-001' });
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        catalogItemCode: 'KGC-RIC-001',
        AND: [{ catalogItemCode: { in: ['KGC-RIC-001', 'KGC-RIC-002'] } }],
      }),
    }));
  });
});
