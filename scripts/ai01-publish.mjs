import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  connectVerifiedDemoDb,
  loadValidatedDemoEnv,
  safeSummary,
  writeJsonReport,
} from './lib/pbl6-v2-env.mjs';

const AI01_LOCK_KEY = 5543603;
const isDemoSnapshot = !process.argv.includes('--weekly');
const forceRepublish = process.argv.includes('--force');

const envInfo = loadValidatedDemoEnv();
const outDir = resolve(envInfo.baseDir, 'forecasting/outputs/ai01_demand_v2');

function sha256File(p) {
  return createHash('sha256').update(readFileSync(p)).digest('hex');
}

// 1. Pre-flight verification BEFORE opening any DB transaction
const manifestPath = resolve(outDir, 'run_manifest.json');
if (!existsSync(manifestPath)) {
  throw new Error(`Missing AI-01 output manifest: ${manifestPath}. Run npm run ai01:forecast first.`);
}
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
if (!manifest.allChecksPassed) {
  throw new Error(`Refusing to publish AI-01 run: manifest.allChecksPassed is false (${JSON.stringify(manifest.checks)})`);
}
for (const [relFile, expectedHash] of Object.entries(manifest.outputChecksums || {})) {
  const fullPath = resolve(outDir, relFile);
  if (!existsSync(fullPath)) throw new Error(`Missing AI-01 artifact file: ${relFile}`);
  if (sha256File(fullPath) !== expectedHash) throw new Error(`Checksum mismatch on AI-01 artifact: ${relFile}`);
}

const forecasts = JSON.parse(readFileSync(resolve(outDir, 'forecast_4w.json'), 'utf8'));
const historyPoints = JSON.parse(readFileSync(resolve(outDir, 'history_12w.json'), 'utf8'));
const invChecks = JSON.parse(readFileSync(resolve(outDir, 'vendor_inventory_reconciliation.json'), 'utf8'));
const metricsSummary = JSON.parse(readFileSync(resolve(outDir, 'eval_metrics_summary.json'), 'utf8'));

const expected = manifest.counts;
const regionalKgRows = (scope) => forecasts.filter((f) =>
  f.scope === scope && f.level === 'ITEM' && f.region_code !== 'ALL' && f.sale_unit === 'KG'
).length;
if (forecasts.length !== expected.totalForecastRows ||
    historyPoints.length !== expected.history12wRows ||
    invChecks.length !== expected.inventoryReconRows ||
    regionalKgRows('VENDOR') !== expected.vendorItemRegionKgRows ||
    regionalKgRows('MARKET') !== expected.marketItemRegionKgRows) {
  throw new Error('AI-01 artifact row counts differ from the manifest');
}

// Hard gate: verify quantile monotonicity & scope-vendor integrity on every row BEFORE DB write!
const seriesHorizons = new Map();
for (const f of forecasts) {
  if (f.scope === 'VENDOR' && !f.vendor_id) throw new Error(`Invalid VENDOR row missing vendor_id: ${f.series_code}`);
  if (f.scope === 'MARKET' && f.vendor_id) throw new Error(`Invalid MARKET row with non-null vendor_id: ${f.series_code}`);
  if (['OK', 'LOW_HISTORY'].includes(f.status)) {
    if (![f.p10, f.p50, f.p90].every(Number.isFinite) ||
        f.p10 < -1e-9 || f.p10 > f.p50 + 1e-9 || f.p50 > f.p90 + 1e-9) {
      throw new Error(`Quantile order violation on ${f.scope}/${f.series_code}/${f.region_code}/h=${f.h}`);
    }
  } else if ([f.p10, f.p50, f.p90].some((value) => value != null)) {
    throw new Error('Unavailable series contains forecast quantiles');
  }
  const key = JSON.stringify([f.scope, f.level, f.vendor_id ?? null, f.series_code, f.region_code]);
  const horizons = seriesHorizons.get(key) ?? new Set();
  if (![1, 2, 3, 4].includes(f.h) || horizons.has(f.h)) throw new Error(`Invalid horizon for ${key}`);
  horizons.add(f.h);
  seriesHorizons.set(key, horizons);
}
if ([...seriesHorizons.values()].some((h) => h.size !== 4)) throw new Error('A forecast series is missing one or more weeks');

const runKey = `ai01:${manifest.modelVersion}:${manifest.datasetVersion}:${manifest.originWeekStart}:${manifest.datasetInputDigest.slice(0, 12)}:${isDemoSnapshot ? 'demo' : 'weekly'}`;

const db = await connectVerifiedDemoDb(envInfo);
const lockRes = await db.query('SELECT pg_try_advisory_lock($1) AS locked', [AI01_LOCK_KEY]);
if (!lockRes.rows[0]?.locked) {
  await db.end();
  throw new Error('Another AI-01 publish/run job is already running (advisory lock busy).');
}

try {
  // Check idempotency: if this exact runKey is already PUBLISHED and not --force, no-op cleanly!
  const existing = await db.query(`SELECT id, status, "publishedAt" FROM forecast_runs WHERE "runKey" = $1`, [runKey]);
  if (existing.rows.length > 0 && existing.rows[0].status === 'PUBLISHED' && !forceRepublish) {
    const out = {
      publishedAt: existing.rows[0].publishedAt,
      idempotentSkip: true,
      runId: existing.rows[0].id,
      runKey,
      environment: safeSummary(envInfo),
      counts: manifest.counts,
    };
    const reportPath = writeJsonReport(envInfo, 'ai01-publish-latest.json', out);
    console.info(JSON.stringify({ reportPath, ...out }, null, 2));
    process.exit(0);
  }

  const runId = randomUUID();
  await db.query('BEGIN');
  try {
    if (existing.rows.length > 0) {
      await db.query(`DELETE FROM forecast_runs WHERE id = $1`, [existing.rows[0].id]);
    }

    await db.query(
      `INSERT INTO forecast_runs (
        id, "runKey", "runType", status, "modelVersion", "datasetVersion", "datasetInputDigest",
        "originWeekIndex", "originWeekStart", "historyWeek0", "historyWeekLast", timezone, seed,
        "isDemoSnapshot", "hasSimulatedData", "selectedMethodsJson", "metricsSummaryJson", "countsJson", "checksumsJson"
      ) VALUES (
        $1, $2, 'AI01_DEMAND_V2', 'RUNNING', $3, $4, $5,
        $6, $7::date, $8::date, $9::date, $10, $11,
        $12, true, $13::jsonb, $14::jsonb, $15::jsonb, $16::jsonb
      )`,
      [
        runId,
        runKey,
        manifest.modelVersion,
        manifest.datasetVersion,
        manifest.datasetInputDigest,
        manifest.originWeekIndex,
        manifest.originWeekStart,
        manifest.historyWeek0,
        manifest.historyWeekLast,
        manifest.timezone,
        manifest.seed,
        isDemoSnapshot,
        JSON.stringify(metricsSummary.selectedMethodsByScopeLevelH ?? {}),
        JSON.stringify(metricsSummary),
        JSON.stringify(manifest.counts),
        JSON.stringify(manifest.outputChecksums),
      ],
    );

    // Batch insert demand_forecasts (chunks of 300 rows for high speed inside single transaction)
    const BATCH = 300;
    for (let i = 0; i < forecasts.length; i += BATCH) {
      const slice = forecasts.slice(i, i + BATCH);
      const values = [];
      const placeholders = [];
      let p = 1;
      for (const f of slice) {
        const cols = [
          randomUUID(),
          runId,
          f.scope,
          f.level,
          f.vendor_id ?? null,
          f.vendor_name ?? null,
          f.series_code,
          f.series_name,
          f.catalog_item_code ?? null,
          f.commodity_code ?? null,
          f.category_slug ?? null,
          f.region_code,
          f.sale_unit ?? 'KG',
          f.sku_list ?? null,
          f.origin_week,
          f.origin_week_start,
          f.h,
          f.target_week,
          f.target_week_start,
          f.valid_history_weeks ?? 0,
          f.contributing_vendors_13w_demo ?? 0,
          f.contributing_vendors_13w_all ?? 0,
          f.status,
          f.status_reason ?? null,
          f.committed_qty_kg ?? 0,
          f.committed_demo_qty_kg ?? 0,
          f.committed_sim_qty_kg ?? 0,
          f.p10 ?? null,
          f.p50 ?? null,
          f.p90 ?? null,
          f.lgb_p50 ?? null,
          f.expected_additional_kg ?? null,
          f.recent_4w_avg_kg ?? null,
          f.trend_diff_kg ?? null,
          f.trend_pct ?? null,
          f.method,
          f.simulated_share_pct ?? 0,
          Boolean(f.has_simulated_data),
        ];
        const ph = cols.map((_, idx) => {
          const n = p + idx;
          if (idx === 2) return `$${n}::"ForecastScope"`;
          if (idx === 3) return `$${n}::"ForecastLevel"`;
          if (idx === 15 || idx === 18) return `$${n}::date`;
          if (idx === 22) return `$${n}::"DemandForecastStatus"`;
          return `$${n}`;
        });
        p += cols.length;
        values.push(...cols);
        placeholders.push(`(${ph.join(',')})`);
      }
      await db.query(
        `INSERT INTO demand_forecasts (
          id, "runId", scope, level, "vendorId", "vendorName", "seriesCode", "seriesName",
          "catalogItemCode", "commodityCode", "categorySlug", "regionCode", "saleUnit", "skuList",
          "originWeekIndex", "originWeekStart", "horizonH", "targetWeekIndex", "targetWeekStart",
          "validHistoryWeeks", "contributingVendors13wDemo", "contributingVendors13wAll",
          status, "statusReason", "committedQtyKg", "committedDemoQtyKg", "committedSimQtyKg",
          p10, p50, p90, "lgbP50", "expectedAdditionalKg", "recent4wAvgKg", "trendDiffKg", "trendPct",
          method, "simulatedSharePct", "hasSimulatedData"
        ) VALUES ${placeholders.join(',')}`,
        values,
      );
    }

    // Batch insert demand_history_points (chunks of 500)
    const HBATCH = 500;
    for (let i = 0; i < historyPoints.length; i += HBATCH) {
      const slice = historyPoints.slice(i, i + HBATCH);
      const values = [];
      const placeholders = [];
      let p = 1;
      for (const h of slice) {
        const cols = [
          randomUUID(),
          runId,
          h.scope,
          h.level,
          h.vendor_id ?? null,
          h.series_code,
          h.region_code,
          h.week_index,
          h.week_start,
          h.ordered_qty_kg ?? null,
          h.demo_qty_kg ?? 0,
          h.sim_qty_kg ?? 0,
          h.unmet_qty_kg ?? 0,
          Boolean(h.stockout_flag),
        ];
        const ph = cols.map((_, idx) => {
          const n = p + idx;
          if (idx === 2) return `$${n}::"ForecastScope"`;
          if (idx === 3) return `$${n}::"ForecastLevel"`;
          if (idx === 8) return `$${n}::date`;
          return `$${n}`;
        });
        p += cols.length;
        values.push(...cols);
        placeholders.push(`(${ph.join(',')})`);
      }
      await db.query(
        `INSERT INTO demand_history_points (
          id, "runId", scope, level, "vendorId", "seriesCode", "regionCode",
          "weekIndex", "weekStart", "orderedQtyKg", "demoQtyKg", "simQtyKg", "unmetQtyKg", "stockoutFlag"
        ) VALUES ${placeholders.join(',')}`,
        values,
      );
    }

    // Insert vendor_demand_inventory_checks
    for (const ic of invChecks) {
      await db.query(
        `INSERT INTO vendor_demand_inventory_checks (
          id, "runId", "vendorId", "catalogItemCode", "originWeekIndex", "targetWeekIndex", "targetWeekStart",
          "onHandKg", "reservedKg", "availableKg", "activeReservationKg",
          "committedDemoKg", "committedSimKg", "p50Kg", "expectedAdditionalKg", "shortfallKg",
          "inventoryStatus", "inventoryNote"
        ) VALUES ($1,$2,$3,$4,$5,$6,$7::date,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)`,
        [
          randomUUID(),
          runId,
          ic.vendor_id,
          ic.catalog_item_code,
          ic.origin_week,
          ic.target_week,
          ic.target_week_start,
          ic.on_hand_kg ?? null,
          ic.reserved_kg ?? null,
          ic.available_kg ?? null,
          ic.active_reservation_kg ?? null,
          ic.committed_demo_kg ?? 0,
          ic.committed_sim_kg ?? 0,
          ic.p50_kg ?? null,
          ic.expected_additional_kg ?? null,
          ic.shortfall_kg ?? null,
          ic.inventory_status,
          ic.inventory_note ?? null,
        ],
      );
    }

    // Atomically supersede prior published runs ONLY after all rows succeeded, then publish new run!
    await db.query(
      `UPDATE forecast_runs SET status = 'SUPERSEDED' WHERE "runType" = 'AI01_DEMAND_V2' AND status = 'PUBLISHED' AND id <> $1`,
      [runId],
    );
    await db.query(
      `UPDATE forecast_runs SET status = 'PUBLISHED', "publishedAt" = NOW() WHERE id = $1`,
      [runId],
    );

    await db.query('COMMIT');
  } catch (err) {
    await db.query('ROLLBACK').catch(() => {});
    throw err;
  }

  const summary = {
    publishedAt: new Date().toISOString(),
    idempotentSkip: false,
    runId,
    runKey,
    environment: safeSummary(envInfo),
    insertedForecastRows: forecasts.length,
    insertedHistoryRows: historyPoints.length,
    insertedInventoryCheckRows: invChecks.length,
    originWeekStart: manifest.originWeekStart,
    forecastTargetWeeks: manifest.forecastTargetWeeks,
  };
  const reportPath = writeJsonReport(envInfo, 'ai01-publish-latest.json', summary);
  console.info(JSON.stringify({ reportPath, ...summary }, null, 2));
} finally {
  await db.query('SELECT pg_advisory_unlock($1)', [AI01_LOCK_KEY]).catch(() => {});
  await db.end();
}
