import { HttpStatus, Injectable } from '@nestjs/common';
import { AppException } from '../../common/errors/app.exception.js';
import { ErrorCode } from '../../common/errors/error-code.js';
import { PrismaService } from '../../database/prisma.service.js';
import {
  DemandForecastStatus,
  ForecastLevel,
  ForecastRunStatus,
  ForecastScope,
  UserRole,
} from '../../generated/prisma/enums.js';
import type {
  DemandDetailQueryDto,
  MarketDemandQueryDto,
  VendorDemandQueryDto,
} from './dto/demand-forecast.dto.js';

const MIN_PUBLIC_VENDORS_13W = 3;
const STALE_DAYS_THRESHOLD = 9;

export const REGION_LABELS: Record<string, string> = {
  ALL: 'Tất cả vùng',
  NORTH: 'Miền Bắc',
  CENTRAL: 'Miền Trung – Tây Nguyên',
  SOUTH: 'Miền Nam',
};

const toNum = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
const toIsoDate = (d: Date | null | undefined): string | null => (d ? d.toISOString().slice(0, 10) : null);

@Injectable()
export class DemandForecastService {
  constructor(private readonly prisma: PrismaService) {}

  private fail(code: ErrorCode, message: string, status: HttpStatus): never {
    throw new AppException(code, message, status);
  }

  private async resolveVendorProfile(userId: string) {
    const profile = await this.prisma.vendorProfile.findUnique({
      where: { userId },
      select: { id: true, displayName: true, approvalStatus: true },
    });
    if (!profile) {
      this.fail(ErrorCode.FORBIDDEN, 'Tài khoản chưa có hồ sơ nhà cung cấp hợp lệ.', HttpStatus.FORBIDDEN);
    }
    return profile;
  }

  private async getLatestPublishedRun() {
    return this.prisma.forecastRun.findFirst({
      where: { runType: 'AI01_DEMAND_V2', status: ForecastRunStatus.PUBLISHED },
      orderBy: [{ publishedAt: 'desc' }, { createdAt: 'desc' }],
    });
  }

  private buildRunMeta(run: Awaited<ReturnType<DemandForecastService['getLatestPublishedRun']>>) {
    if (!run) return null;
    const nowMs = Date.now();
    const pubMs = (run.publishedAt ?? run.createdAt).getTime();
    const ageDays = Math.max(0, Math.floor((nowMs - pubMs) / (86400 * 1000)));
    const originAgeDays = (nowMs - run.originWeekStart.getTime()) / 86400000;
    const isStale = originAgeDays > STALE_DAYS_THRESHOLD;
    return {
      runId: run.id,
      runKey: run.runKey,
      modelVersion: run.modelVersion,
      datasetVersion: run.datasetVersion,
      originWeekIndex: run.originWeekIndex,
      originWeekStart: toIsoDate(run.originWeekStart),
      historyWeek0: toIsoDate(run.historyWeek0),
      historyWeekLast: toIsoDate(run.historyWeekLast),
      timezone: run.timezone,
      publishedAt: (run.publishedAt ?? run.createdAt).toISOString(),
      ageDays,
      isStale,
      isDemoSnapshot: run.isDemoSnapshot,
      hasSimulatedData: run.hasSimulatedData,
      sourceBadge: run.hasSimulatedData ? 'Dữ liệu thực nghiệm' : 'Giao dịch thực tế Kaggri',
    };
  }

  private isMarketRestricted(
    row: { contributingVendors13wDemo: number; contributingVendors13wAll: number; status: DemandForecastStatus },
    role: UserRole,
    sourceMode: string,
  ): boolean {
    if (role === UserRole.ADMIN) return false;
    if (row.status === DemandForecastStatus.UNSUPPORTED_UNIT || row.status === DemandForecastStatus.NO_DATA) {
      return false;
    }
    const count = sourceMode === 'DEMO_ONLY' ? row.contributingVendors13wDemo : row.contributingVendors13wAll;
    return count < MIN_PUBLIC_VENDORS_13W;
  }

  private mapMarketRow(
    row: Parameters<DemandForecastService['mapForecastRow']>[0],
    role: UserRole,
    sourceMode: string,
    hasMixedModel: boolean,
  ) {
    const restricted = this.isMarketRestricted(row, role, sourceMode);
    const mapped = this.mapForecastRow(row, restricted);
    if (sourceMode !== 'DEMO_ONLY' || restricted || !hasMixedModel) return mapped;
    // The published quantiles share a model trained on simulated and demo data.
    // Observed demo quantities can be displayed independently, but those quantiles cannot.
    return {
      ...mapped,
      status: row.status === DemandForecastStatus.UNSUPPORTED_UNIT ? row.status : DemandForecastStatus.NO_DATA,
      statusReason: row.status === DemandForecastStatus.UNSUPPORTED_UNIT
        ? row.statusReason
        : 'Chưa có mô hình dự báo huấn luyện riêng trên giao dịch trực tiếp. Chỉ hiển thị lượng đặt ghi nhận đến mốc chốt.',
      validHistoryWeeks: 0,
      contributingVendors13wAll: row.contributingVendors13wDemo,
      committedQtyKg: mapped.committedDemoQtyKg,
      committedSimQtyKg: 0,
      p10: null,
      p50: null,
      p90: null,
      expectedAdditionalKg: null,
      recent4wAvgKg: null,
      trendDiffKg: null,
      trendPct: null,
      method: 'DIRECT_HISTORY_ONLY',
      simulatedSharePct: 0,
      hasSimulatedData: false,
    };
  }

  private mapForecastRow(
    row: {
      id: string;
      scope: ForecastScope;
      level: ForecastLevel;
      vendorId: string | null;
      vendorName: string | null;
      seriesCode: string;
      seriesName: string;
      catalogItemCode: string | null;
      commodityCode: string | null;
      categorySlug: string | null;
      regionCode: string;
      saleUnit: string;
      skuList: string | null;
      originWeekIndex: number;
      originWeekStart: Date;
      horizonH: number;
      targetWeekIndex: number;
      targetWeekStart: Date;
      validHistoryWeeks: number;
      contributingVendors13wDemo: number;
      contributingVendors13wAll: number;
      status: DemandForecastStatus;
      statusReason: string | null;
      committedQtyKg: unknown;
      committedDemoQtyKg: unknown;
      committedSimQtyKg: unknown;
      p10: unknown;
      p50: unknown;
      p90: unknown;
      lgbP50: unknown;
      expectedAdditionalKg: unknown;
      recent4wAvgKg: unknown;
      trendDiffKg: unknown;
      trendPct: unknown;
      method: string;
      simulatedSharePct: unknown;
      hasSimulatedData: boolean;
    },
    restricted: boolean,
  ) {
    if (restricted) {
      return {
        id: row.id,
        scope: row.scope,
        level: row.level,
        seriesCode: row.seriesCode,
        seriesName: row.seriesName,
        catalogItemCode: row.catalogItemCode,
        commodityCode: row.commodityCode,
        categorySlug: row.categorySlug,
        regionCode: row.regionCode,
        regionName: REGION_LABELS[row.regionCode] ?? row.regionCode,
        saleUnit: row.saleUnit,
        originWeekStart: toIsoDate(row.originWeekStart),
        horizonH: row.horizonH,
        targetWeekIndex: row.targetWeekIndex,
        targetWeekStart: toIsoDate(row.targetWeekStart),
        validHistoryWeeks: row.validHistoryWeeks,
        contributingVendors13wDemo: row.contributingVendors13wDemo,
        contributingVendors13wAll: row.contributingVendors13wAll,
        status: DemandForecastStatus.RESTRICTED,
        statusReason: 'Hạn chế công bố thị trường vì chưa đủ tối thiểu 3 nhà cung cấp có đơn hợp lệ trong 13 tuần trước mốc dự báo.',
        committedQtyKg: null,
        committedDemoQtyKg: null,
        committedSimQtyKg: null,
        p10: null,
        p50: null,
        p90: null,
        expectedAdditionalKg: null,
        recent4wAvgKg: null,
        trendDiffKg: null,
        trendPct: null,
        method: 'RESTRICTED',
        simulatedSharePct: null,
        hasSimulatedData: row.hasSimulatedData,
        restricted: true,
      };
    }

    return {
      id: row.id,
      scope: row.scope,
      level: row.level,
      ...(row.scope === ForecastScope.VENDOR ? { vendorId: row.vendorId, vendorName: row.vendorName, skus: row.skuList ? row.skuList.split('|').filter(Boolean) : [] } : {}),
      seriesCode: row.seriesCode,
      seriesName: row.seriesName,
      catalogItemCode: row.catalogItemCode,
      commodityCode: row.commodityCode,
      categorySlug: row.categorySlug,
      regionCode: row.regionCode,
      regionName: REGION_LABELS[row.regionCode] ?? row.regionCode,
      saleUnit: row.saleUnit,
      originWeekStart: toIsoDate(row.originWeekStart),
      horizonH: row.horizonH,
      targetWeekIndex: row.targetWeekIndex,
      targetWeekStart: toIsoDate(row.targetWeekStart),
      validHistoryWeeks: row.validHistoryWeeks,
      contributingVendors13wDemo: row.contributingVendors13wDemo,
      contributingVendors13wAll: row.contributingVendors13wAll,
      status: row.status,
      statusReason: row.statusReason,
      committedQtyKg: toNum(row.committedQtyKg) ?? 0,
      committedDemoQtyKg: toNum(row.committedDemoQtyKg) ?? 0,
      committedSimQtyKg: toNum(row.committedSimQtyKg) ?? 0,
      p10: toNum(row.p10),
      p50: toNum(row.p50),
      p90: toNum(row.p90),
      expectedAdditionalKg: toNum(row.expectedAdditionalKg),
      recent4wAvgKg: toNum(row.recent4wAvgKg),
      trendDiffKg: toNum(row.trendDiffKg),
      trendPct: toNum(row.trendPct),
      method: row.method,
      simulatedSharePct: toNum(row.simulatedSharePct) ?? 0,
      hasSimulatedData: row.hasSimulatedData,
      restricted: false,
    };
  }

  // =========================================================================
  // 1. VENDOR SCOPE APIS (STRICT OWNER ISOLATION)
  // =========================================================================

  async getVendorFilters(userId: string) {
    const vendor = await this.resolveVendorProfile(userId);
    const run = await this.getLatestPublishedRun();
    if (!run) {
      return {
        scope: ForecastScope.VENDOR,
        vendorId: vendor.id,
        vendorName: vendor.displayName,
        run: null,
        hasData: false,
        emptyMessage: 'Chưa có phiên dự báo nhu cầu nào được công bố.',
        items: [],
        categories: [],
        commodities: [],
        regions: [],
        horizons: [1, 2, 3, 4],
        statuses: [],
      };
    }

    const rows = await this.prisma.demandForecast.findMany({
      where: { runId: run.id, scope: ForecastScope.VENDOR, vendorId: vendor.id, horizonH: 1 },
      select: {
        catalogItemCode: true,
        seriesName: true,
        categorySlug: true,
        commodityCode: true,
        regionCode: true,
        saleUnit: true,
        skuList: true,
        status: true,
      },
      orderBy: [{ seriesName: 'asc' }, { regionCode: 'asc' }],
    });

    const itemMap = new Map<string, { catalogItemCode: string; name: string; categorySlug: string | null; commodityCode: string | null; saleUnit: string; skus: string[]; regions: Set<string>; statuses: Set<string> }>();
    const regionsSet = new Set<string>();
    const statusesSet = new Set<string>();
    const catSlugs = new Set<string>();
    const cmdCodes = new Set<string>();

    for (const r of rows) {
      if (!r.catalogItemCode) continue;
      regionsSet.add(r.regionCode);
      statusesSet.add(r.status);
      if (r.categorySlug) catSlugs.add(r.categorySlug);
      if (r.commodityCode) cmdCodes.add(r.commodityCode);
      if (!itemMap.has(r.catalogItemCode)) {
        itemMap.set(r.catalogItemCode, {
          catalogItemCode: r.catalogItemCode,
          name: r.seriesName,
          categorySlug: r.categorySlug,
          commodityCode: r.commodityCode,
          saleUnit: r.saleUnit,
          skus: r.skuList ? r.skuList.split('|').filter(Boolean) : [],
          regions: new Set(),
          statuses: new Set(),
        });
      }
      itemMap.get(r.catalogItemCode)!.regions.add(r.regionCode);
      itemMap.get(r.catalogItemCode)!.statuses.add(r.status);
    }

    const [categories, commodities] = await Promise.all([
      this.prisma.category.findMany({
        where: { slug: { in: [...catSlugs] } },
        select: { slug: true, name: true },
        orderBy: { displayOrder: 'asc' },
      }),
      this.prisma.commodity.findMany({
        where: { code: { in: [...cmdCodes] } },
        select: { code: true, name: true, category: { select: { slug: true } } },
        orderBy: { displayOrder: 'asc' },
      }),
    ]);

    const orderedRegions = ['ALL', 'NORTH', 'CENTRAL', 'SOUTH']
      .filter((code) => regionsSet.has(code))
      .map((code) => ({ code, name: REGION_LABELS[code] ?? code }));

    return {
      scope: ForecastScope.VENDOR,
      vendorId: vendor.id,
      vendorName: vendor.displayName,
      run: this.buildRunMeta(run),
      hasData: rows.length > 0,
      items: [...itemMap.values()].map((i) => ({
        catalogItemCode: i.catalogItemCode,
        name: i.name,
        categorySlug: i.categorySlug,
        commodityCode: i.commodityCode,
        saleUnit: i.saleUnit,
        skus: i.skus,
        regions: [...i.regions],
        statuses: [...i.statuses],
      })),
      categories,
      commodities: commodities.map((c) => ({ code: c.code, name: c.name, categorySlug: c.category.slug })),
      regions: orderedRegions,
      horizons: [1, 2, 3, 4],
      statuses: [...statusesSet],
    };
  }

  async listVendorDemand(userId: string, query: VendorDemandQueryDto) {
    const vendor = await this.resolveVendorProfile(userId);
    // Reject explicit owner override attempt!
    if (query.vendorId && query.vendorId !== vendor.id) {
      this.fail(ErrorCode.FORBIDDEN, 'Không được phép truy vấn dự báo của nhà cung cấp khác.', HttpStatus.FORBIDDEN);
    }

    const run = await this.getLatestPublishedRun();
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    if (!run) {
      return {
        scope: ForecastScope.VENDOR,
        vendorId: vendor.id,
        vendorName: vendor.displayName,
        run: null,
        hasData: false,
        emptyMessage: 'Chưa có phiên dự báo nhu cầu nào được công bố.',
        items: [],
        pagination: { page, limit, total: 0, totalPages: 0 },
      };
    }

    const regionCode = query.regionCode ?? 'ALL';
    const horizonH = query.horizonH ?? 1;

    let alertItemCodes: string[] | undefined;
    if (query.inventoryAlertOnly) {
      const alerts = await this.prisma.vendorDemandInventoryCheck.findMany({
        where: { runId: run.id, vendorId: vendor.id, inventoryStatus: 'LOW_STOCK_WARNING' },
        select: { catalogItemCode: true },
      });
      alertItemCodes = alerts.map((a) => a.catalogItemCode);
    }

    const where = {
      runId: run.id,
      scope: ForecastScope.VENDOR,
      level: ForecastLevel.ITEM,
      vendorId: vendor.id, // Always owner-scoped BEFORE pagination/count!
      regionCode,
      horizonH,
      ...(query.catalogItemCode ? { catalogItemCode: query.catalogItemCode } : {}),
      ...(query.categorySlug ? { categorySlug: query.categorySlug } : {}),
      ...(query.commodityCode ? { commodityCode: query.commodityCode } : {}),
      ...(query.status ? { status: query.status as DemandForecastStatus } : {}),
      ...(alertItemCodes ? { AND: [{ catalogItemCode: { in: alertItemCodes } }] } : {}),
      ...(query.search
        ? {
            OR: [
              { seriesName: { contains: query.search.trim(), mode: 'insensitive' as const } },
              { catalogItemCode: { contains: query.search.trim(), mode: 'insensitive' as const } },
              { skuList: { contains: query.search.trim(), mode: 'insensitive' as const } },
            ],
          }
        : {}),
    };

    const [total, rows, invChecks] = await Promise.all([
      this.prisma.demandForecast.count({ where }),
      this.prisma.demandForecast.findMany({
        where,
        orderBy: [{ p50: { sort: 'desc', nulls: 'last' } }, { seriesName: 'asc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.vendorDemandInventoryCheck.findMany({
        where: { runId: run.id, vendorId: vendor.id },
      }),
    ]);

    const invMap = new Map(invChecks.map((ic) => [ic.catalogItemCode, ic]));

    return {
      scope: ForecastScope.VENDOR,
      vendorId: vendor.id,
      vendorName: vendor.displayName,
      run: this.buildRunMeta(run),
      hasData: true,
      items: rows.map((r) => {
        const mapped = this.mapForecastRow(r, false);
        const ic = r.catalogItemCode ? invMap.get(r.catalogItemCode) : undefined;
        return {
          ...mapped,
          // Inventory reconciliation ONLY applies to h=1, ALL regions!
          inventoryCheck:
            horizonH === 1 && regionCode === 'ALL' && ic
              ? {
                  onHandKg: toNum(ic.onHandKg),
                  reservedKg: toNum(ic.reservedKg),
                  availableKg: toNum(ic.availableKg),
                  activeReservationKg: toNum(ic.activeReservationKg),
                  shortfallKg: toNum(ic.shortfallKg),
                  status: ic.inventoryStatus,
                  note: ic.inventoryNote,
                }
              : null,
        };
      }),
      pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
    };
  }

  async getVendorItemDetail(userId: string, catalogItemCode: string, query: DemandDetailQueryDto) {
    const vendor = await this.resolveVendorProfile(userId);
    if (query.vendorId && query.vendorId !== vendor.id) {
      this.fail(ErrorCode.FORBIDDEN, 'Không được phép truy cập chi tiết dự báo của nhà cung cấp khác.', HttpStatus.FORBIDDEN);
    }
    return this.buildVendorItemDetailInternal(vendor.id, vendor.displayName ?? '', catalogItemCode, query, UserRole.VENDOR);
  }

  private async buildVendorItemDetailInternal(
    vendorId: string,
    vendorName: string,
    catalogItemCode: string,
    query: DemandDetailQueryDto,
    viewerRole: UserRole,
  ) {
    const run = await this.getLatestPublishedRun();
    if (!run) {
      this.fail(ErrorCode.RESOURCE_NOT_FOUND, 'Chưa có phiên dự báo nhu cầu được công bố.', HttpStatus.NOT_FOUND);
    }

    const regionCode = query.regionCode ?? 'ALL';
    const sourceMode = query.sourceMode ?? 'PBL6_EXPERIMENT';

    // Check that this vendor actually owns/has forecasts for this item -> 404 if outside store!
    const allRegionsH1 = await this.prisma.demandForecast.findMany({
      where: {
        runId: run.id,
        scope: ForecastScope.VENDOR,
        level: ForecastLevel.ITEM,
        vendorId,
        catalogItemCode,
        horizonH: 1,
      },
      orderBy: { regionCode: 'asc' },
    });
    if (allRegionsH1.length === 0) {
      this.fail(
        ErrorCode.RESOURCE_NOT_FOUND,
        `Mặt hàng ${catalogItemCode} không thuộc danh mục đang bán của nhà cung cấp.`,
        HttpStatus.NOT_FOUND,
      );
    }

    const [forecasts4w, history12w, invCheck] = await Promise.all([
      this.prisma.demandForecast.findMany({
        where: {
          runId: run.id,
          scope: ForecastScope.VENDOR,
          level: ForecastLevel.ITEM,
          vendorId,
          catalogItemCode,
          regionCode,
        },
        orderBy: { horizonH: 'asc' },
      }),
      this.prisma.demandHistoryPoint.findMany({
        where: {
          runId: run.id,
          scope: ForecastScope.VENDOR,
          level: ForecastLevel.ITEM,
          vendorId,
          seriesCode: catalogItemCode,
          regionCode,
        },
        orderBy: { weekIndex: 'asc' },
      }),
      this.prisma.vendorDemandInventoryCheck.findFirst({
        where: { runId: run.id, vendorId, catalogItemCode },
      }),
    ]);

    const firstRow = forecasts4w[0] ?? allRegionsH1[0]!;
    // Separate marketReference lookup (ITEM -> COMMODITY -> CATEGORY fallback, enforcing 3-vendor rule!)
    const marketReference = await this.buildMarketReference(
      run.id,
      catalogItemCode,
      firstRow.commodityCode,
      firstRow.categorySlug,
      regionCode,
      viewerRole,
      sourceMode,
      run.hasSimulatedData,
    );

    return {
      scope: ForecastScope.VENDOR,
      vendorId,
      vendorName,
      catalogItemCode,
      seriesName: firstRow.seriesName,
      categorySlug: firstRow.categorySlug,
      commodityCode: firstRow.commodityCode,
      saleUnit: firstRow.saleUnit,
      skus: firstRow.skuList ? firstRow.skuList.split('|').filter(Boolean) : [],
      regionCode,
      regionName: REGION_LABELS[regionCode] ?? regionCode,
      run: this.buildRunMeta(run),
      forecasts4w: forecasts4w.map((r) => this.mapForecastRow(r, false)),
      history12w: history12w.map((h) => ({
        weekIndex: h.weekIndex,
        weekStart: toIsoDate(h.weekStart),
        orderedQtyKg: toNum(h.orderedQtyKg),
        demoQtyKg: toNum(h.demoQtyKg) ?? 0,
        simQtyKg: toNum(h.simQtyKg) ?? 0,
        unmetQtyKg: toNum(h.unmetQtyKg) ?? 0,
        stockoutFlag: h.stockoutFlag,
      })),
      regionComparison: allRegionsH1.map((r) => this.mapForecastRow(r, false)),
      inventoryCheck:
        regionCode === 'ALL' && invCheck
          ? {
              onHandKg: toNum(invCheck.onHandKg),
              reservedKg: toNum(invCheck.reservedKg),
              availableKg: toNum(invCheck.availableKg),
              activeReservationKg: toNum(invCheck.activeReservationKg),
              committedDemoKg: toNum(invCheck.committedDemoKg) ?? 0,
              committedSimKg: toNum(invCheck.committedSimKg) ?? 0,
              p50Kg: toNum(invCheck.p50Kg),
              expectedAdditionalKg: toNum(invCheck.expectedAdditionalKg),
              shortfallKg: toNum(invCheck.shortfallKg),
              status: invCheck.inventoryStatus,
              note: invCheck.inventoryNote,
            }
          : {
              status: 'REGION_NOT_APPLICABLE',
              note: 'Cảnh báo đối chiếu tồn kho chỉ áp dụng cho chuỗi "Tất cả vùng" (tuần đầu h=1) để tránh nhân tồn kho theo từng miền.',
            },
      marketReference,
    };
  }

  private async buildMarketReference(
    runId: string,
    catalogItemCode: string,
    commodityCode: string | null,
    categorySlug: string | null,
    regionCode: string,
    viewerRole: UserRole,
    sourceMode: string,
    hasMixedModel: boolean,
  ) {
    const candidates: Array<{ level: ForecastLevel; code: string }> = [
      { level: ForecastLevel.ITEM, code: catalogItemCode },
    ];
    if (commodityCode) candidates.push({ level: ForecastLevel.COMMODITY, code: commodityCode });
    if (categorySlug) candidates.push({ level: ForecastLevel.CATEGORY, code: categorySlug });

    for (const cand of candidates) {
      const rows = await this.prisma.demandForecast.findMany({
        where: {
          runId,
          scope: ForecastScope.MARKET,
          level: cand.level,
          seriesCode: cand.code,
          regionCode,
        },
        orderBy: { horizonH: 'asc' },
      });
      if (rows.length === 0) continue;
      const head = rows[0]!;
      const restricted = this.isMarketRestricted(head, viewerRole, sourceMode);
      if (restricted && cand.level === ForecastLevel.ITEM) {
        // Return restricted notice or fall back ONLY if parent level is not restricted
        continue;
      }
      return {
        scope: ForecastScope.MARKET,
        referenceLevel: cand.level,
        seriesCode: head.seriesCode,
        seriesName: head.seriesName,
        regionCode,
        regionName: REGION_LABELS[regionCode] ?? regionCode,
        restricted,
        label:
          cand.level === ForecastLevel.ITEM
            ? 'Tham khảo thị trường cùng mặt hàng'
            : cand.level === ForecastLevel.COMMODITY
              ? 'Tham khảo thị trường cùng loại nông sản'
              : 'Tham khảo thị trường cùng nhóm ngành hàng',
        forecasts4w: rows.map((r) => this.mapMarketRow(r, viewerRole, sourceMode, hasMixedModel)),
      };
    }

    return {
      scope: ForecastScope.MARKET,
      referenceLevel: ForecastLevel.ITEM,
      seriesCode: catalogItemCode,
      seriesName: catalogItemCode,
      regionCode,
      regionName: REGION_LABELS[regionCode] ?? regionCode,
      restricted: true,
      label: 'Tham khảo thị trường bị hạn chế công bố',
      reason: 'Chưa đủ tối thiểu 3 nhà cung cấp đóng góp đơn hợp lệ trong 13 tuần để công bố tham khảo thị trường.',
      forecasts4w: [],
    };
  }

  // =========================================================================
  // 2. MARKET SCOPE APIS (BUYER / VENDOR / ADMIN)
  // =========================================================================

  async getMarketFilters(userRole: UserRole) {
    const run = await this.getLatestPublishedRun();
    if (!run) {
      return {
        scope: ForecastScope.MARKET,
        run: null,
        hasData: false,
        emptyMessage: 'Chưa có phiên dự báo thị trường nào được công bố.',
        categories: [],
        commodities: [],
        items: [],
        regions: [],
        horizons: [1, 2, 3, 4],
        statuses: [],
        supportsMyItemsOnly: userRole === UserRole.VENDOR,
      };
    }

    const [categories, commodities, itemRows] = await Promise.all([
      this.prisma.category.findMany({
        where: { isActive: true },
        select: { slug: true, name: true },
        orderBy: { displayOrder: 'asc' },
      }),
      this.prisma.commodity.findMany({
        where: { isActive: true },
        select: { code: true, name: true, category: { select: { slug: true } } },
        orderBy: { displayOrder: 'asc' },
      }),
      this.prisma.demandForecast.findMany({
        where: { runId: run.id, scope: ForecastScope.MARKET, level: ForecastLevel.ITEM, regionCode: 'ALL', horizonH: 1 },
        select: {
          catalogItemCode: true,
          seriesName: true,
          categorySlug: true,
          commodityCode: true,
          saleUnit: true,
          status: true,
        },
        orderBy: { seriesName: 'asc' },
      }),
    ]);

    return {
      scope: ForecastScope.MARKET,
      run: this.buildRunMeta(run),
      hasData: itemRows.length > 0,
      categories,
      commodities: commodities.map((c) => ({ code: c.code, name: c.name, categorySlug: c.category.slug })),
      items: itemRows.map((i) => ({
        catalogItemCode: i.catalogItemCode,
        name: i.seriesName,
        categorySlug: i.categorySlug,
        commodityCode: i.commodityCode,
        saleUnit: i.saleUnit,
        status: i.status,
      })),
      regions: ['ALL', 'NORTH', 'CENTRAL', 'SOUTH'].map((code) => ({ code, name: REGION_LABELS[code] })),
      horizons: [1, 2, 3, 4],
      statuses: ['OK', 'LOW_HISTORY', 'INSUFFICIENT_HISTORY', 'RESTRICTED', 'UNSUPPORTED_UNIT', 'NO_DATA'],
      supportsMyItemsOnly: userRole === UserRole.VENDOR,
    };
  }

  async listMarketDemand(userId: string, userRole: UserRole, query: MarketDemandQueryDto) {
    const run = await this.getLatestPublishedRun();
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const level = (query.level ?? 'ITEM') as ForecastLevel;
    const regionCode = query.regionCode ?? 'ALL';
    const horizonH = query.horizonH ?? 1;
    const sourceMode = query.sourceMode ?? 'PBL6_EXPERIMENT';

    if (!run) {
      return {
        scope: ForecastScope.MARKET,
        run: null,
        hasData: false,
        emptyMessage: 'Chưa có phiên dự báo thị trường nào được công bố.',
        items: [],
        pagination: { page, limit, total: 0, totalPages: 0 },
      };
    }

    // "Hàng tôi bán" filter: ONLY for Vendor, narrows catalogItemCode list while STILL returning MARKET numbers!
    let vendorItemCodes: string[] | undefined;
    if (query.myItemsOnly) {
      if (userRole !== UserRole.VENDOR) {
        this.fail(ErrorCode.FORBIDDEN, 'Bộ lọc "Hàng tôi bán" chỉ dành cho nhà cung cấp.', HttpStatus.FORBIDDEN);
      }
      const vendor = await this.resolveVendorProfile(userId);
      const owned = await this.prisma.product.findMany({
        where: { vendorId: vendor.id, publishedRevisionId: { not: null }, visibility: 'ACTIVE', catalogItemCode: { not: null } },
        select: { catalogItemCode: true },
        distinct: ['catalogItemCode'],
      });
      vendorItemCodes = owned.map((o) => o.catalogItemCode!).filter(Boolean);
    }

    const where = {
      runId: run.id,
      scope: ForecastScope.MARKET,
      level,
      regionCode,
      horizonH,
      ...(query.catalogItemCode ? { catalogItemCode: query.catalogItemCode } : {}),
      ...(query.categorySlug ? { categorySlug: query.categorySlug } : {}),
      ...(query.commodityCode ? { commodityCode: query.commodityCode } : {}),
      ...(vendorItemCodes ? { AND: [{ catalogItemCode: { in: vendorItemCodes } }] } : {}),
      ...(query.search
        ? {
            OR: [
              { seriesName: { contains: query.search.trim(), mode: 'insensitive' as const } },
              { seriesCode: { contains: query.search.trim(), mode: 'insensitive' as const } },
            ],
          }
        : {}),
    };

    const allRows = await this.prisma.demandForecast.findMany({
      where,
      orderBy: [{ p50: { sort: 'desc', nulls: 'last' } }, { seriesName: 'asc' }],
    });

    // Apply server-side 3-vendor restriction BEFORE trend/status filtering and pagination!
    let mapped = allRows.map((r) => this.mapMarketRow(r, userRole, sourceMode, run.hasSimulatedData));
    // Sort published values only, so hidden predictions cannot be inferred from rank.
    mapped.sort((a, b) => (b.p50 ?? -1) - (a.p50 ?? -1) || a.seriesName.localeCompare(b.seriesName, 'vi'));

    if (query.status) {
      mapped = mapped.filter((r) => r.status === query.status);
    }
    if (query.trend) {
      mapped = mapped.filter((r) => {
        if (r.restricted || r.trendPct === null) return false;
        if (query.trend === 'UP') return r.trendPct >= 5;
        if (query.trend === 'DOWN') return r.trendPct <= -5;
        return r.trendPct > -5 && r.trendPct < 5;
      });
    }

    const total = mapped.length;
    const paged = mapped.slice((page - 1) * limit, page * limit);

    return {
      scope: ForecastScope.MARKET,
      level,
      regionCode,
      regionName: REGION_LABELS[regionCode] ?? regionCode,
      sourceMode,
      run: this.buildRunMeta(run),
      hasData: true,
      items: paged,
      pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
    };
  }

  async getMarketItemDetail(
    userRole: UserRole,
    catalogItemCode: string,
    query: DemandDetailQueryDto,
  ) {
    const run = await this.getLatestPublishedRun();
    if (!run) {
      this.fail(ErrorCode.RESOURCE_NOT_FOUND, 'Chưa có phiên dự báo thị trường được công bố.', HttpStatus.NOT_FOUND);
    }
    const regionCode = query.regionCode ?? 'ALL';
    const sourceMode = query.sourceMode ?? 'PBL6_EXPERIMENT';

    const [forecasts4w, regionRowsH1, history12w] = await Promise.all([
      this.prisma.demandForecast.findMany({
        where: {
          runId: run.id,
          scope: ForecastScope.MARKET,
          level: ForecastLevel.ITEM,
          seriesCode: catalogItemCode,
          regionCode,
        },
        orderBy: { horizonH: 'asc' },
      }),
      this.prisma.demandForecast.findMany({
        where: {
          runId: run.id,
          scope: ForecastScope.MARKET,
          level: ForecastLevel.ITEM,
          seriesCode: catalogItemCode,
          horizonH: 1,
        },
        orderBy: { regionCode: 'asc' },
      }),
      this.prisma.demandHistoryPoint.findMany({
        where: {
          runId: run.id,
          scope: ForecastScope.MARKET,
          level: ForecastLevel.ITEM,
          seriesCode: catalogItemCode,
          regionCode,
        },
        orderBy: { weekIndex: 'asc' },
      }),
    ]);

    if (forecasts4w.length === 0) {
      this.fail(ErrorCode.RESOURCE_NOT_FOUND, `Không tìm thấy dữ liệu dự báo thị trường cho mã ${catalogItemCode}.`, HttpStatus.NOT_FOUND);
    }

    const firstRow = forecasts4w[0]!;
    const restricted = this.isMarketRestricted(firstRow, userRole, sourceMode);

    return {
      scope: ForecastScope.MARKET,
      level: ForecastLevel.ITEM,
      catalogItemCode,
      seriesName: firstRow.seriesName,
      categorySlug: firstRow.categorySlug,
      commodityCode: firstRow.commodityCode,
      saleUnit: firstRow.saleUnit,
      regionCode,
      regionName: REGION_LABELS[regionCode] ?? regionCode,
      sourceMode,
      restricted,
      run: this.buildRunMeta(run),
      forecasts4w: forecasts4w.map((r) => this.mapMarketRow(r, userRole, sourceMode, run.hasSimulatedData)),
      // Server-side strip history completely when RESTRICTED so competitor series cannot be inferred!
      history12w: restricted
        ? []
        : history12w.map((h) => ({
            weekIndex: h.weekIndex,
            weekStart: toIsoDate(h.weekStart),
            orderedQtyKg: sourceMode === 'DEMO_ONLY'
              ? (Number(h.demoQtyKg) > 0 ? Number(h.demoQtyKg) : null)
              : toNum(h.orderedQtyKg),
            demoQtyKg: toNum(h.demoQtyKg) ?? 0,
            simQtyKg: sourceMode === 'DEMO_ONLY' ? 0 : toNum(h.simQtyKg) ?? 0,
            unmetQtyKg: sourceMode === 'DEMO_ONLY' ? 0 : toNum(h.unmetQtyKg) ?? 0,
            stockoutFlag: sourceMode === 'DEMO_ONLY' ? false : h.stockoutFlag,
          })),
      regionComparison: regionRowsH1.map((r) =>
        this.mapMarketRow(r, userRole, sourceMode, run.hasSimulatedData),
      ),
    };
  }

  // =========================================================================
  // 3. ADMIN DIAGNOSTICS & GOVERNANCE APIS
  // =========================================================================

  async adminListRuns() {
    const runs = await this.prisma.forecastRun.findMany({
      where: { runType: 'AI01_DEMAND_V2' },
      orderBy: [{ createdAt: 'desc' }],
      take: 30,
    });
    return {
      runs: runs.map((r) => ({
        id: r.id,
        runKey: r.runKey,
        status: r.status,
        modelVersion: r.modelVersion,
        datasetVersion: r.datasetVersion,
        datasetInputDigest: r.datasetInputDigest,
        originWeekIndex: r.originWeekIndex,
        originWeekStart: toIsoDate(r.originWeekStart),
        historyWeek0: toIsoDate(r.historyWeek0),
        historyWeekLast: toIsoDate(r.historyWeekLast),
        timezone: r.timezone,
        seed: r.seed,
        isDemoSnapshot: r.isDemoSnapshot,
        hasSimulatedData: r.hasSimulatedData,
        counts: r.countsJson,
        errorMessage: r.errorMessage,
        startedAt: r.startedAt.toISOString(),
        publishedAt: r.publishedAt?.toISOString() ?? null,
      })),
    };
  }

  async adminGetRunMetrics(runId: string) {
    const run = await this.prisma.forecastRun.findUnique({ where: { id: runId } });
    if (!run) {
      this.fail(ErrorCode.RESOURCE_NOT_FOUND, 'Không tìm thấy phiên dự báo yêu cầu.', HttpStatus.NOT_FOUND);
    }

    const [statusCounts, restrictedDemoCount, restrictedAllCount, vendorsList] = await Promise.all([
      this.prisma.demandForecast.groupBy({
        by: ['scope', 'status'],
        where: { runId: run.id, level: ForecastLevel.ITEM, horizonH: 1, regionCode: { not: 'ALL' } },
        _count: { _all: true },
      }),
      this.prisma.demandForecast.count({
        where: {
          runId: run.id,
          scope: ForecastScope.MARKET,
          level: ForecastLevel.ITEM,
          horizonH: 1,
          regionCode: { not: 'ALL' },
          saleUnit: 'KG',
          contributingVendors13wDemo: { lt: MIN_PUBLIC_VENDORS_13W },
        },
      }),
      this.prisma.demandForecast.count({
        where: {
          runId: run.id,
          scope: ForecastScope.MARKET,
          level: ForecastLevel.ITEM,
          horizonH: 1,
          regionCode: { not: 'ALL' },
          saleUnit: 'KG',
          contributingVendors13wAll: { lt: MIN_PUBLIC_VENDORS_13W },
        },
      }),
      this.prisma.vendorProfile.findMany({
        where: { approvalStatus: 'APPROVED' },
        select: { id: true, displayName: true },
        orderBy: { displayName: 'asc' },
      }),
    ]);

    return {
      run: this.buildRunMeta(run),
      selectedMethods: run.selectedMethodsJson,
      metricsSummary: run.metricsSummaryJson,
      counts: run.countsJson,
      coverageBreakdown: {
        byScopeAndStatus: statusCounts.map((s) => ({ scope: s.scope, status: s.status, seriesCount: s._count._all })),
        marketItemRegionRestrictedDemoOnly: restrictedDemoCount,
        marketItemRegionRestrictedWithSim: restrictedAllCount,
      },
      vendors: vendorsList,
    };
  }

  async adminGetVendorItemDiagnostic(
    adminUserId: string,
    vendorId: string,
    catalogItemCode: string,
    query: DemandDetailQueryDto,
  ) {
    const vendor = await this.prisma.vendorProfile.findUnique({
      where: { id: vendorId },
      select: { id: true, displayName: true },
    });
    if (!vendor) {
      this.fail(ErrorCode.RESOURCE_NOT_FOUND, 'Không tìm thấy nhà cung cấp yêu cầu.', HttpStatus.NOT_FOUND);
    }

    // Mandatory audit log for Admin inspecting private Vendor demand diagnostics!
    await this.prisma.demandAccessAuditLog.create({
      data: {
        adminUserId,
        vendorId: vendor.id,
        catalogItemCode,
        action: 'ADMIN_VIEW_VENDOR_DEMAND_DIAGNOSTIC',
      },
    });

    return this.buildVendorItemDetailInternal(
      vendor.id,
      vendor.displayName ?? '',
      catalogItemCode,
      query,
      UserRole.ADMIN,
    );
  }
}
