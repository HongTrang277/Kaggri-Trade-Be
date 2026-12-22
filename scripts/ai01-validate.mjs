import {
  connectVerifiedDemoDb,
  loadValidatedDemoEnv,
  safeSummary,
  writeJsonReport,
} from './lib/pbl6-v2-env.mjs';

const envInfo = loadValidatedDemoEnv();
const db = await connectVerifiedDemoDb(envInfo, { readonly: true });

try {
  const qOne = async (sql, params = []) => (await db.query(sql, params)).rows[0];
  const publishedRun = await qOne(`
    SELECT id, "runKey", status, "modelVersion", "datasetVersion", "datasetInputDigest", "countsJson", "checksumsJson",
           "originWeekIndex", "originWeekStart"::text AS origin_week_start, "publishedAt"
    FROM forecast_runs
    WHERE "runType" = 'AI01_DEMAND_V2' AND status = 'PUBLISHED'
    ORDER BY "publishedAt" DESC LIMIT 1
  `);
  if (!publishedRun) {
    throw new Error('No PUBLISHED AI01_DEMAND_V2 forecast_run found in DB');
  }

  const dbStats = await qOne(
    `
    SELECT
      (SELECT COUNT(*)::int FROM demand_forecasts WHERE "runId" = $1) AS total_forecast_rows,
      (SELECT COUNT(*)::int FROM demand_forecasts WHERE "runId" = $1 AND scope = 'VENDOR' AND level = 'ITEM' AND "regionCode" <> 'ALL' AND "saleUnit" = 'KG') AS vendor_item_region_kg_rows,
      (SELECT COUNT(*)::int FROM demand_forecasts WHERE "runId" = $1 AND scope = 'MARKET' AND level = 'ITEM' AND "regionCode" <> 'ALL' AND "saleUnit" = 'KG') AS market_item_region_kg_rows,
      (SELECT COUNT(*)::int FROM demand_forecasts WHERE "runId" = $1 AND status = 'UNSUPPORTED_UNIT') AS unsupported_rows,
      (SELECT COUNT(*)::int FROM demand_forecasts WHERE "runId" = $1 AND status = 'INSUFFICIENT_HISTORY') AS insufficient_rows,
      (SELECT COUNT(*)::int FROM demand_forecasts WHERE "runId" = $1 AND status = 'LOW_HISTORY') AS low_history_rows,
      (SELECT COUNT(*)::int FROM demand_forecasts WHERE "runId" = $1 AND status IN ('OK', 'LOW_HISTORY') AND (p10 IS NULL OR p50 IS NULL OR p90 IS NULL OR p10 < 0 OR p10 > p50 OR p50 > p90)) AS quantile_violations,
      (SELECT COUNT(*)::int FROM (SELECT scope, level, "vendorId", "seriesCode", "regionCode" FROM demand_forecasts WHERE "runId" = $1 GROUP BY 1,2,3,4,5 HAVING COUNT(*) <> 4 OR COUNT(DISTINCT "horizonH") <> 4 OR MIN("horizonH") <> 1 OR MAX("horizonH") <> 4) bad) AS incomplete_series,
      (SELECT COUNT(*)::int FROM demand_forecasts WHERE "runId" = $1 AND status IN ('INSUFFICIENT_HISTORY', 'UNSUPPORTED_UNIT') AND (p10 IS NOT NULL OR p50 IS NOT NULL OR p90 IS NOT NULL)) AS non_null_invalid_status,
      (SELECT COUNT(*)::int FROM demand_history_points WHERE "runId" = $1) AS history_12w_rows,
      (SELECT COUNT(*)::int FROM vendor_demand_inventory_checks WHERE "runId" = $1) AS inv_check_rows,
      (SELECT COUNT(*)::int FROM parent_orders) AS demo_parent_orders,
      (SELECT COALESCE(SUM("totalVnd"), 0)::text FROM parent_orders) AS demo_orders_total_vnd
    `,
    [publishedRun.id],
  );

  const expected = publishedRun.countsJson;
  const checks = {
    published_run_exists: Boolean(publishedRun?.id),
    total_forecast_rows_match: dbStats.total_forecast_rows === expected.totalForecastRows,
    vendor_item_regions_match: dbStats.vendor_item_region_kg_rows === expected.vendorItemRegionKgRows,
    market_item_regions_match: dbStats.market_item_region_kg_rows === expected.marketItemRegionKgRows,
    history_12w_rows_match: dbStats.history_12w_rows === expected.history12wRows,
    inv_checks_match: dbStats.inv_check_rows === expected.inventoryReconRows,
    zero_quantile_violations: dbStats.quantile_violations === 0,
    zero_non_null_on_invalid_status: dbStats.non_null_invalid_status === 0,
    complete_four_week_series: dbStats.incomplete_series === 0,
  };

  const report = {
    validatedAt: new Date().toISOString(),
    environment: safeSummary(envInfo),
    publishedRun,
    dbStats,
    checks,
    allChecksPassed: Object.values(checks).every(Boolean),
  };
  const reportPath = writeJsonReport(envInfo, 'ai01-validate-latest.json', report);
  console.info(JSON.stringify({ reportPath, ...report }, null, 2));
  if (!report.allChecksPassed) {
    process.exitCode = 1;
  }
} finally {
  await db.end();
}
