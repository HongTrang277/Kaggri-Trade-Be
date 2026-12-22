import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  acquireV2Lock,
  connectVerifiedDemoDb,
  loadValidatedDemoEnv,
  releaseV2Lock,
  safeSummary,
  writeJsonReport,
} from './lib/pbl6-v2-env.mjs';

const envInfo = loadValidatedDemoEnv();
const db = await connectVerifiedDemoDb(envInfo);
await acquireV2Lock(db);

const runId = randomUUID();
await db.query(
  `INSERT INTO data_import_runs (id, "runType", status, "targetDb") VALUES ($1, 'V2_PRICES', 'RUNNING', $2)`,
  [runId, envInfo.database],
);

try {
  const mapping = JSON.parse(
    readFileSync(resolve(envInfo.baseDir, 'seed-data/v2/commodity-mapping-61.json'), 'utf8'),
  );
  const extData = JSON.parse(
    readFileSync(resolve(envInfo.baseDir, 'seed-data/v2/vietnam-reference-prices.json'), 'utf8'),
  );

  // Build lookup tables for FK resolution
  const cmdRows = (await db.query(`SELECT id, code FROM commodities`)).rows;
  const varRows = (await db.query(`SELECT id, code FROM commodity_varieties`)).rows;
  const gradeRows = (await db.query(`SELECT id, code FROM product_grades`)).rows;
  const cmdByCode = new Map(cmdRows.map((r) => [r.code, r.id]));
  const varByCode = new Map(varRows.map((r) => [r.code, r.id]));
  const gradeByCode = new Map(gradeRows.map((r) => [r.code, r.id]));

  // 1. Upsert verified EXTERNAL_REFERENCE prices (never fabricating prices/URLs)
  let externalInserted = 0;
  let externalUpdated = 0;
  for (const obs of extData.observations) {
    const cmdId = obs.commodityCode ? cmdByCode.get(obs.commodityCode) ?? null : null;
    const varId = obs.varietyCode ? varByCode.get(obs.varietyCode) ?? null : null;
    const gradeId = obs.gradeCode ? gradeByCode.get(obs.gradeCode) ?? null : null;

    const existing = await db.query(
      `SELECT id FROM market_price_references WHERE "sourceKey" = $1`,
      [obs.sourceKey],
    );
    if (existing.rows.length === 0) {
      await db.query(
        `INSERT INTO market_price_references (
           id, "catalogItemCode", "commodityId", "varietyId", "gradeId",
           "regionCode", "provinceCode", "saleUnit", "priceType",
           "priceVnd", "minPriceVnd", "maxPriceVnd", resolution,
           "observedDate", "publishedDate", "sourceType", "sourceName", "sourceUrl", notes, "sourceKey"
         ) VALUES (
           $1, $2, $3, $4, $5,
           $6, $7, $8::"SaleUnit", $9,
           $10, $11, $12, $13,
           $14::date, $15::date, 'EXTERNAL_REFERENCE'::"PriceSourceType", $16, $17, $18, $19
         )`,
        [
          randomUUID(),
          obs.catalogItemCode,
          cmdId,
          varId,
          gradeId,
          obs.regionCode ?? null,
          obs.provinceCode ?? null,
          obs.saleUnit ?? 'KG',
          obs.priceType,
          obs.priceVnd,
          obs.minPriceVnd ?? null,
          obs.maxPriceVnd ?? null,
          obs.resolution,
          obs.observedDate,
          obs.publishedDate ?? null,
          obs.sourceName,
          obs.sourceUrl ?? null,
          obs.notes ?? null,
          obs.sourceKey,
        ],
      );
      externalInserted++;
    } else {
      await db.query(
        `UPDATE market_price_references
         SET "priceVnd" = $2, "minPriceVnd" = $3, "maxPriceVnd" = $4, notes = $5, "sourceUrl" = $6
         WHERE "sourceKey" = $1`,
        [obs.sourceKey, obs.priceVnd, obs.minPriceVnd ?? null, obs.maxPriceVnd ?? null, obs.notes ?? null, obs.sourceUrl ?? null],
      );
      externalUpdated++;
    }
  }

  // 2. Summarize live DB DEMO_TRANSACTION prices into market_price_references (strictly VN timezone + verified region mapping, excluding UNMAPPED)
  await db.query(`DELETE FROM market_price_references WHERE "sourceType" = 'DEMO_TRANSACTION'`);
  const demoWeeklyRows = (
    await db.query(`
      SELECT
        pr."catalogItemCode" AS catalog_item_code,
        pr."commodityId" AS commodity_id,
        prov."regionCode" AS region_code,
        oi."saleUnitSnapshot" AS sale_unit,
        date_trunc('week', po."createdAt" AT TIME ZONE 'Asia/Ho_Chi_Minh')::date::text AS week_start,
        ROUND(AVG(oi."unitPriceVnd"))::int AS avg_price_vnd,
        MIN(oi."unitPriceVnd")::int AS min_price_vnd,
        MAX(oi."unitPriceVnd")::int AS max_price_vnd,
        COUNT(DISTINCT po.id)::int AS order_count
      FROM order_items oi
      JOIN vendor_orders vo ON vo.id = oi."vendorOrderId"
      JOIN parent_orders po ON po.id = vo."parentOrderId"
      JOIN product_revisions pr ON pr.id = oi."publishedRevisionId"
      JOIN provinces prov ON LOWER(prov.name) = LOWER(
        CASE
          WHEN LOWER(TRIM(COALESCE(po."deliveryAddressSnapshot"->>'province', ''))) IN ('hồ chí minh', 'tp. hồ chí minh', 'tp hồ chí minh', 'thành phố hồ chí minh', 'tp.hcm', 'tphcm') THEN 'TP. Hồ Chí Minh'
          ELSE TRIM(COALESCE(po."deliveryAddressSnapshot"->>'province', ''))
        END
      )
      WHERE pr."catalogItemCode" IS NOT NULL
        AND po.status NOT IN ('CANCELLED', 'PAYMENT_EXPIRED', 'CONFIRMATION_EXPIRED')
        AND vo.status <> 'CANCELLED'
      GROUP BY pr."catalogItemCode", pr."commodityId", prov."regionCode", oi."saleUnitSnapshot", date_trunc('week', po."createdAt" AT TIME ZONE 'Asia/Ho_Chi_Minh')::date
    `)
  ).rows;

  // Also recompute derived weekly_market_statistics cleanly using VN timezone and strict province->region mapping
  await db.query(`DELETE FROM weekly_market_statistics WHERE "sourceType" = 'DEMO_TRANSACTION'`);
  await db.query(`
    INSERT INTO weekly_market_statistics (
      id, "catalogItemCode", "commodityId", "regionCode", "weekStart", "saleUnit",
      "orderCount", "totalQuantity", "grossMerchandiseVnd", "avgUnitPriceVnd", "minUnitPriceVnd", "maxUnitPriceVnd",
      "activeVendorCount", "sourceType", "computedAt"
    )
    SELECT
      gen_random_uuid(),
      pr."catalogItemCode",
      pr."commodityId",
      prov."regionCode" AS region_code,
      date_trunc('week', po."createdAt" AT TIME ZONE 'Asia/Ho_Chi_Minh')::date AS week_start,
      oi."saleUnitSnapshot",
      COUNT(DISTINCT po.id)::int,
      SUM(oi.quantity),
      SUM(oi."lineSubtotalVnd"),
      ROUND(AVG(oi."unitPriceVnd"))::int,
      MIN(oi."unitPriceVnd")::int,
      MAX(oi."unitPriceVnd")::int,
      COUNT(DISTINCT vo."vendorId")::int,
      'DEMO_TRANSACTION'::"PriceSourceType",
      NOW()
    FROM order_items oi
    JOIN vendor_orders vo ON vo.id = oi."vendorOrderId"
    JOIN parent_orders po ON po.id = vo."parentOrderId"
    JOIN product_revisions pr ON pr.id = oi."publishedRevisionId"
    JOIN provinces prov ON LOWER(prov.name) = LOWER(
      CASE
        WHEN LOWER(TRIM(COALESCE(po."deliveryAddressSnapshot"->>'province', ''))) IN ('hồ chí minh', 'tp. hồ chí minh', 'tp hồ chí minh', 'thành phố hồ chí minh', 'tp.hcm', 'tphcm') THEN 'TP. Hồ Chí Minh'
        ELSE TRIM(COALESCE(po."deliveryAddressSnapshot"->>'province', ''))
      END
    )
    WHERE pr."catalogItemCode" IS NOT NULL
      AND po.status NOT IN ('CANCELLED', 'PAYMENT_EXPIRED', 'CONFIRMATION_EXPIRED')
      AND vo.status <> 'CANCELLED'
    GROUP BY pr."catalogItemCode", pr."commodityId", prov."regionCode", date_trunc('week', po."createdAt" AT TIME ZONE 'Asia/Ho_Chi_Minh')::date, oi."saleUnitSnapshot"
  `);

  let demoTxInserted = 0;
  for (const row of demoWeeklyRows) {
    const wkStr = String(row.week_start).slice(0, 10);
    const sourceKey = `demo-tx:${row.catalog_item_code}:${row.region_code}:${wkStr}`;
    const res = await db.query(
      `INSERT INTO market_price_references (
         id, "catalogItemCode", "commodityId", "regionCode", "saleUnit",
         "priceType", "priceVnd", "minPriceVnd", "maxPriceVnd", resolution,
         "observedDate", "publishedDate", "sourceType", "sourceName", notes, "sourceKey"
       ) VALUES (
         $1, $2, $3, $4, $5::"SaleUnit",
         'DEMO_ORDER_WEEKLY_AVG', $6, $7, $8, 'WEEKLY',
         $9::date, $9::date, 'DEMO_TRANSACTION'::"PriceSourceType",
         'Kaggri Trade Demo DB (kaggri_pbl6_demo)',
         $10, $11
       )
       ON CONFLICT ("sourceKey") DO UPDATE
       SET "priceVnd" = EXCLUDED."priceVnd",
           "minPriceVnd" = EXCLUDED."minPriceVnd",
           "maxPriceVnd" = EXCLUDED."maxPriceVnd",
           notes = EXCLUDED.notes`,
      [
        randomUUID(),
        row.catalog_item_code,
        row.commodity_id,
        row.region_code,
        row.sale_unit,
        row.avg_price_vnd,
        row.min_price_vnd,
        row.max_price_vnd,
        wkStr,
        `Tổng hợp từ ${row.order_count} đơn giao dịch demo trong tuần ${wkStr}.`,
        sourceKey,
      ],
    );
    demoTxInserted += res.rowCount;
  }

  // 3. Build transparent coverage summary across the 54 kg forecast-eligible items
  const kgItems = mapping.items.filter((i) => i.forecastEligible && i.saleUnit === 'KG');
  const extCoveredCodes = new Set(extData.observations.map((o) => o.catalogItemCode));
  const demoCoveredCodes = new Set(demoWeeklyRows.map((r) => r.catalog_item_code));

  const totalsBySource = (
    await db.query(`
      SELECT "sourceType" AS source_type,
             COUNT(*)::int AS row_count,
             COUNT(DISTINCT "catalogItemCode")::int AS distinct_items
      FROM market_price_references
      GROUP BY "sourceType"
      ORDER BY "sourceType"
    `)
  ).rows;

  const priceHistoryBySource = (
    await db.query(`
      SELECT "sourceType" AS source_type, COUNT(*)::int AS row_count
      FROM product_price_history
      GROUP BY "sourceType"
      ORDER BY "sourceType"
    `)
  ).rows;

  const summary = {
    ingestedAt: new Date().toISOString(),
    environment: safeSummary(envInfo),
    externalObservationsInFile: extData.observations.length,
    externalInserted,
    externalUpdated,
    demoWeeklySummaryRowsUpserted: demoTxInserted,
    marketPriceReferencesBySource: totalsBySource,
    productPriceHistoryBySource: priceHistoryBySource,
    kgScopeCoverage: {
      totalKgItems: kgItems.length,
      externalReferenceCoveredCount: kgItems.filter((i) => extCoveredCodes.has(i.catalogItemCode)).length,
      externalReferenceCoveredItems: kgItems
        .filter((i) => extCoveredCodes.has(i.catalogItemCode))
        .map((i) => ({ code: i.catalogItemCode, name: i.productName })),
      demoTransactionCoveredCount: kgItems.filter((i) => demoCoveredCodes.has(i.catalogItemCode)).length,
      simulatedFallbackRequiredCount: kgItems.filter((i) => !extCoveredCodes.has(i.catalogItemCode)).length,
      simulatedFallbackItems: kgItems
        .filter((i) => !extCoveredCodes.has(i.catalogItemCode))
        .map((i) => i.catalogItemCode),
    },
  };

  await db.query(
    `UPDATE data_import_runs SET status = 'SUCCEEDED', "finishedAt" = NOW(), summary = $1::jsonb WHERE id = $2`,
    [JSON.stringify(summary), runId],
  );
  const reportPath = writeJsonReport(envInfo, 'prices-latest.json', summary);
  console.info(JSON.stringify({ reportPath, ...summary }, null, 2));
} catch (err) {
  await db
    .query(
      `UPDATE data_import_runs SET status = 'FAILED', "finishedAt" = NOW(), "errorMessage" = $1 WHERE id = $2`,
      [err instanceof Error ? err.message : String(err), runId],
    )
    .catch(() => {});
  throw err;
} finally {
  await releaseV2Lock(db);
  await db.end();
}
