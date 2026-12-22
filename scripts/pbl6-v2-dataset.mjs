import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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
  `INSERT INTO data_import_runs (id, "runType", status, "targetDb") VALUES ($1, 'V2_DATASET', 'RUNNING', $2)`,
  [runId, envInfo.database],
);

try {
  const forecastDir = resolve(envInfo.baseDir, 'forecasting');
  const exportDir = resolve(forecastDir, 'data/v2_db_export');
  const outDir = resolve(forecastDir, 'data/v2_156w');
  mkdirSync(exportDir, { recursive: true });
  mkdirSync(outDir, { recursive: true });

  // 1. Copy 61-item mapping
  const mapping = JSON.parse(
    readFileSync(resolve(envInfo.baseDir, 'seed-data/v2/commodity-mapping-61.json'), 'utf8'),
  );
  writeFileSync(resolve(exportDir, 'mapping_61.json'), JSON.stringify(mapping, null, 2));

  // 2. Export real DB vendors
  const vendors = (
    await db.query(`
      SELECT
        vp.id AS vendor_id,
        u.email AS vendor_email,
        vp."displayName" AS display_name,
        COALESCE((SELECT va."businessType"::text FROM vendor_applications va WHERE va."vendorId" = vp.id ORDER BY va."createdAt" DESC LIMIT 1), 'ENTERPRISE') AS business_type,
        vp."approvalStatus" AS approval_status,
        COALESCE(wh."provinceCode", 'HN') AS primary_province_code,
        COALESCE(prov.name, 'Hà Nội') AS primary_province_name,
        COALESCE(prov."regionCode", 'NORTH') AS primary_region_code
      FROM vendor_profiles vp
      JOIN users u ON u.id = vp."userId"
      LEFT JOIN vendor_warehouses wh ON wh."vendorId" = vp.id AND wh."isPrimary" = true
      LEFT JOIN provinces prov ON prov.code = wh."provinceCode"
      ORDER BY u.email ASC
    `)
  ).rows;
  writeFileSync(resolve(exportDir, 'vendors.json'), JSON.stringify(vendors, null, 2));

  // 3. Export real DB products (with real UUIDs, SKU, catalogItemCode, taxonomy)
  const products = (
    await db.query(`
      SELECT
        p.id AS product_id,
        p.sku,
        p.slug,
        p."vendorId" AS vendor_id,
        p.visibility,
        (p."publishedRevisionId" IS NOT NULL AND p.visibility = 'ACTIVE') AS is_public,
        COALESCE(p."catalogItemCode", pr."catalogItemCode") AS catalog_item_code,
        c.slug AS category_slug,
        cmd.code AS commodity_code,
        cv.code AS variety_code,
        pg.code AS grade_code,
        pr.name AS product_name,
        pr."saleUnit" AS sale_unit,
        pr."unitPriceVnd"::int AS unit_price_vnd,
        pr."minimumOrderQuantity"::float AS moq,
        pr."originProvinceCode" AS origin_province_code,
        COALESCE(inv."onHandQuantity"::float, 0) AS on_hand_qty,
        COALESCE(inv."reservedQuantity"::float, 0) AS reserved_qty
      FROM products p
      JOIN product_revisions pr ON pr.id = COALESCE(
        p."publishedRevisionId",
        (SELECT r2.id FROM product_revisions r2 WHERE r2."productId" = p.id ORDER BY r2."revisionNumber" DESC LIMIT 1)
      )
      JOIN categories c ON c.id = pr."categoryId"
      LEFT JOIN commodities cmd ON cmd.id = pr."commodityId"
      LEFT JOIN commodity_varieties cv ON cv.id = pr."varietyId"
      LEFT JOIN product_grades pg ON pg.id = pr."gradeId"
      LEFT JOIN product_inventories inv ON inv."productId" = p.id
      ORDER BY p.sku ASC
    `)
  ).rows;
  writeFileSync(resolve(exportDir, 'products.json'), JSON.stringify(products, null, 2));

  // 4. Export real DB DEMO_TRANSACTION order lines
  const demoOrders = (
    await db.query(`
      SELECT
        oi.id AS order_item_id,
        po.id AS parent_order_id,
        po."orderNumber" AS order_number,
        vo."vendorId" AS vendor_id,
        oi."productId" AS product_id,
        p.sku,
        pr."catalogItemCode" AS catalog_item_code,
        oi."saleUnitSnapshot" AS sale_unit,
        oi.quantity::float AS quantity,
        oi."minimumOrderQuantitySnapshot"::float AS moq_snapshot,
        oi."unitPriceVnd"::int AS unit_price_vnd,
        COALESCE(prov."regionCode", 'CENTRAL') AS region_code,
        po."createdAt" AS order_created_at,
        vo."deliveredAt" AS delivered_at,
        po.status AS order_status
      FROM order_items oi
      JOIN vendor_orders vo ON vo.id = oi."vendorOrderId"
      JOIN parent_orders po ON po.id = vo."parentOrderId"
      JOIN products p ON p.id = oi."productId"
      JOIN product_revisions pr ON pr.id = oi."publishedRevisionId"
      LEFT JOIN provinces prov ON LOWER(prov.name) = LOWER(COALESCE(po."deliveryAddressSnapshot"->>'province', ''))
      WHERE po.status NOT IN ('CANCELLED', 'PAYMENT_EXPIRED', 'CONFIRMATION_EXPIRED')
      ORDER BY po."createdAt" ASC, oi.id ASC
    `)
  ).rows;
  writeFileSync(resolve(exportDir, 'demo_orders.json'), JSON.stringify(demoOrders, null, 2));

  // 5. Export market_price_references
  const priceRefs = (
    await db.query(`
      SELECT
        id, "catalogItemCode", "regionCode", "provinceCode", "saleUnit",
        "priceType", "priceVnd", "minPriceVnd", "maxPriceVnd", resolution,
        "observedDate"::text AS "observedDate",
        "publishedDate"::text AS "publishedDate",
        "sourceType", "sourceName", "sourceUrl", notes, "sourceKey"
      FROM market_price_references
      ORDER BY "observedDate" ASC, "sourceKey" ASC
    `)
  ).rows;
  writeFileSync(resolve(exportDir, 'price_references.json'), JSON.stringify(priceRefs, null, 2));

  // 6. Run Python V2 dataset generator
  execFileSync('python', ['-m', 'kaggri_forecast.v2_dataset'], {
    cwd: forecastDir,
    stdio: 'inherit',
  });

  const manifest = JSON.parse(readFileSync(resolve(outDir, 'manifest_v2.json'), 'utf8'));
  const summary = {
    generatedAt: new Date().toISOString(),
    environment: safeSummary(envInfo),
    exportDir,
    outDir,
    manifest,
  };

  await db.query(
    `UPDATE data_import_runs SET status = 'SUCCEEDED', "finishedAt" = NOW(), summary = $1::jsonb WHERE id = $2`,
    [JSON.stringify(summary), runId],
  );
  const reportPath = writeJsonReport(envInfo, 'dataset-latest.json', summary);
  console.info(JSON.stringify({ reportPath, allChecksPassed: manifest.allChecksPassed, counts: manifest.counts }, null, 2));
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
