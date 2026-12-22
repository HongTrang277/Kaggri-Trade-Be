import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  connectVerifiedDemoDb,
  loadValidatedDemoEnv,
  safeSummary,
  writeJsonReport,
} from './lib/pbl6-v2-env.mjs';

function parseArg(name, fallback) {
  const idx = process.argv.indexOf(name);
  if (idx !== -1 && process.argv[idx + 1]) return process.argv[idx + 1];
  return fallback;
}

const originT = parseArg('--origin-t', '2026-12-21');
const seedArg = parseArg('--seed', '20261221');
const outSubdir = parseArg('--out-dir', 'data/v2_1_156w');

const envInfo = loadValidatedDemoEnv();
// Strictly READ-ONLY connection to kaggri_pbl6_demo (zero writes to operational DB)
const db = await connectVerifiedDemoDb(envInfo, { readonly: true });

function sha256Text(str) {
  return createHash('sha256').update(str, 'utf8').digest('hex');
}

function writeStableJson(filePath, obj) {
  const text = JSON.stringify(obj, null, 2) + '\n';
  writeFileSync(filePath, text, 'utf8');
  return sha256Text(text);
}

try {
  const forecastDir = resolve(envInfo.baseDir, 'forecasting');
  const exportDir = resolve(forecastDir, 'data/v2_1_db_export');
  const outDir = resolve(forecastDir, outSubdir);
  mkdirSync(exportDir, { recursive: true });
  mkdirSync(outDir, { recursive: true });

  const fileHashes = {};

  // 1. 61-item canonical mapping
  const mapping = JSON.parse(
    readFileSync(resolve(envInfo.baseDir, 'seed-data/v2/commodity-mapping-61.json'), 'utf8'),
  );
  fileHashes['mapping_61.json'] = writeStableJson(resolve(exportDir, 'mapping_61.json'), mapping);

  // 2. Vendors (ordered stably by vendor_id; NO PII)
  const vendors = (
    await db.query(`
      SELECT
        vp.id AS vendor_id,
        vp."displayName" AS display_name,
        COALESCE((SELECT va."businessType"::text FROM vendor_applications va WHERE va."vendorId" = vp.id ORDER BY va."createdAt" DESC LIMIT 1), 'ENTERPRISE') AS business_type,
        vp."approvalStatus" AS approval_status,
        vp."createdAt" AS created_at_utc,
        (vp."createdAt" AT TIME ZONE 'Asia/Ho_Chi_Minh')::date::text AS created_date_vn,
        COALESCE(wh."provinceCode", 'HN') AS primary_province_code,
        COALESCE(prov.name, 'Hà Nội') AS primary_province_name,
        COALESCE(prov."regionCode", 'NORTH') AS primary_region_code
      FROM vendor_profiles vp
      LEFT JOIN vendor_warehouses wh ON wh."vendorId" = vp.id AND wh."isPrimary" = true
      LEFT JOIN provinces prov ON prov.code = wh."provinceCode"
      ORDER BY vp.id ASC
    `)
  ).rows;
  fileHashes['vendors.json'] = writeStableJson(resolve(exportDir, 'vendors.json'), vendors);

  // 3. Active VendorServiceAreas collapsed cleanly to unique (vendor_id, region_code)
  const serviceAreas = (
    await db.query(`
      SELECT
        vsa."vendorId" AS vendor_id,
        vsa."regionCode" AS region_code,
        MIN(vsa."leadTimeDays")::int AS min_lead_time_days,
        MIN(vsa."createdAt") AS created_at_utc,
        COUNT(*)::int AS raw_area_rows
      FROM vendor_service_areas vsa
      WHERE vsa."isActive" = true
      GROUP BY vsa."vendorId", vsa."regionCode"
      ORDER BY vsa."vendorId" ASC, vsa."regionCode" ASC
    `)
  ).rows;
  fileHashes['vendor_service_areas.json'] = writeStableJson(resolve(exportDir, 'vendor_service_areas.json'), serviceAreas);

  // 4. Products (all 197 products with real UUIDs, SKU, taxonomy, earliest approvedAt, preorder flags)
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
        cmd."forecastEligible" AS commodity_forecast_eligible,
        cv.code AS variety_code,
        pg.code AS grade_code,
        pr.name AS product_name,
        pr."saleUnit" AS sale_unit,
        pr."unitPriceVnd"::int AS unit_price_vnd,
        pr."minimumOrderQuantity"::float AS moq,
        pr."originProvinceCode" AS origin_province_code,
        p."preorderEnabled" AS preorder_enabled,
        p."preorderLeadDays" AS preorder_lead_days,
        p."createdAt" AS created_at_utc,
        (SELECT MIN(r3."approvedAt") FROM product_revisions r3 WHERE r3."productId" = p.id AND r3."approvedAt" IS NOT NULL) AS first_approved_at_utc
      FROM products p
      JOIN product_revisions pr ON pr.id = COALESCE(
        p."publishedRevisionId",
        (SELECT r2.id FROM product_revisions r2 WHERE r2."productId" = p.id ORDER BY r2."revisionNumber" DESC LIMIT 1)
      )
      JOIN categories c ON c.id = pr."categoryId"
      LEFT JOIN commodities cmd ON cmd.id = pr."commodityId"
      LEFT JOIN commodity_varieties cv ON cv.id = pr."varietyId"
      LEFT JOIN product_grades pg ON pg.id = pr."gradeId"
      ORDER BY p.id ASC
    `)
  ).rows;
  fileHashes['products.json'] = writeStableJson(resolve(exportDir, 'products.json'), products);

  // 5. Point-in-time inventory & active reservations snapshot per product (NEVER multiplied across regions/weeks)
  const inventorySnapshot = (
    await db.query(`
      SELECT
        p.id AS product_id,
        p.sku,
        p."vendorId" AS vendor_id,
        COALESCE(p."catalogItemCode", pr."catalogItemCode") AS catalog_item_code,
        pr."saleUnit" AS sale_unit,
        COALESCE(inv."onHandQuantity"::float, 0) AS on_hand_qty,
        COALESCE(inv."reservedQuantity"::float, 0) AS reserved_qty,
        COALESCE(inv."onHandQuantity"::float, 0) - COALESCE(inv."reservedQuantity"::float, 0) AS available_qty,
        COALESCE((
          SELECT SUM(ir.quantity)::float
          FROM inventory_reservations ir
          WHERE ir."productId" = p.id AND ir.status = 'ACTIVE'
        ), 0) AS active_reservation_qty
      FROM products p
      JOIN product_revisions pr ON pr.id = COALESCE(
        p."publishedRevisionId",
        (SELECT r2.id FROM product_revisions r2 WHERE r2."productId" = p.id ORDER BY r2."revisionNumber" DESC LIMIT 1)
      )
      LEFT JOIN product_inventories inv ON inv."productId" = p.id
      ORDER BY p.id ASC
    `)
  ).rows;
  fileHashes['inventory_snapshot.json'] = writeStableJson(resolve(exportDir, 'inventory_snapshot.json'), inventorySnapshot);

  // 6. ALL order_items (unfiltered by final status! Ownership checked, strict VN timezone, NO default CENTRAL!)
  const orderLines = (
    await db.query(`
      SELECT
        oi.id AS order_item_id,
        vo.id AS vendor_order_id,
        po.id AS parent_order_id,
        po."orderNumber" AS order_number,
        vo."orderNumber" AS vendor_order_number,
        vo."vendorId" AS vendor_id,
        p."vendorId" AS product_owner_vendor_id,
        oi."productId" AS product_id,
        p.sku,
        oi."publishedRevisionId" AS published_revision_id,
        pr."catalogItemCode" AS catalog_item_code,
        oi."saleUnitSnapshot" AS sale_unit,
        oi.quantity::float AS quantity,
        oi."minimumOrderQuantitySnapshot"::float AS moq_snapshot,
        oi."unitPriceVnd"::int AS unit_price_vnd,
        oi."lineSubtotalVnd"::bigint::text AS line_subtotal_vnd,
        po."checkoutType" AS checkout_type,
        oi."preorderLeadDaysSnapshot" AS preorder_lead_days_snapshot,
        po.status AS parent_status,
        vo.status AS vendor_order_status,
        vo."paymentMode" AS payment_mode,
        po."createdAt" AS order_created_at_utc,
        (po."createdAt" AT TIME ZONE 'Asia/Ho_Chi_Minh')::date::text AS order_created_date_vn,
        date_trunc('week', po."createdAt" AT TIME ZONE 'Asia/Ho_Chi_Minh')::date::text AS order_created_week_start_vn,
        vo."estimatedReadyAt" AS estimated_ready_at_utc,
        vo."deliveredAt" AS delivered_at_utc,
        vo."acceptedAt" AS accepted_at_utc,
        TRIM(COALESCE(po."deliveryAddressSnapshot"->>'province', '')) AS raw_province,
        COALESCE(prov."regionCode", 'UNMAPPED') AS region_code
      FROM order_items oi
      JOIN vendor_orders vo ON vo.id = oi."vendorOrderId"
      JOIN parent_orders po ON po.id = vo."parentOrderId"
      JOIN products p ON p.id = oi."productId"
      JOIN product_revisions pr ON pr.id = oi."publishedRevisionId"
      LEFT JOIN provinces prov ON LOWER(prov.name) = LOWER(
        CASE
          WHEN LOWER(TRIM(COALESCE(po."deliveryAddressSnapshot"->>'province', ''))) IN ('hồ chí minh', 'tp. hồ chí minh', 'tp hồ chí minh', 'thành phố hồ chí minh', 'tp.hcm', 'tphcm') THEN 'TP. Hồ Chí Minh'
          ELSE TRIM(COALESCE(po."deliveryAddressSnapshot"->>'province', ''))
        END
      )
      ORDER BY po."createdAt" ASC, oi.id ASC
    `)
  ).rows;
  fileHashes['demo_order_lines.json'] = writeStableJson(resolve(exportDir, 'demo_order_lines.json'), orderLines);

  // 7. Order status history events (for vendor-order-level cancellation/expiry/state timelines)
  const orderEvents = (
    await db.query(`
      SELECT
        id AS event_id,
        "parentOrderId" AS parent_order_id,
        "vendorOrderId" AS vendor_order_id,
        "actorType" AS actor_type,
        "previousStatus" AS previous_status,
        "newStatus" AS new_status,
        "createdAt" AS event_created_at_utc,
        ("createdAt" AT TIME ZONE 'Asia/Ho_Chi_Minh')::date::text AS event_date_vn,
        date_trunc('week', "createdAt" AT TIME ZONE 'Asia/Ho_Chi_Minh')::date::text AS event_week_start_vn
      FROM order_status_history
      ORDER BY "createdAt" ASC, id ASC
    `)
  ).rows;
  fileHashes['order_events.json'] = writeStableJson(resolve(exportDir, 'order_events.json'), orderEvents);

  // 8. Market price references (pure YYYY-MM-DD dates!)
  const priceRefs = (
    await db.query(`
      SELECT
        id, "catalogItemCode", "regionCode", "provinceCode", "saleUnit",
        "priceType", "priceVnd", "minPriceVnd", "maxPriceVnd", resolution,
        to_char("observedDate", 'YYYY-MM-DD') AS "observedDate",
        to_char("publishedDate", 'YYYY-MM-DD') AS "publishedDate",
        "sourceType", "sourceName", "sourceUrl", notes, "sourceKey"
      FROM market_price_references
      ORDER BY "observedDate" ASC, "sourceKey" ASC
    `)
  ).rows;
  fileHashes['price_references.json'] = writeStableJson(resolve(exportDir, 'price_references.json'), priceRefs);

  // 9. Export metadata with deterministic input digest
  const inputDigest = sha256Text(JSON.stringify(fileHashes));
  writeStableJson(resolve(exportDir, 'export_metadata.json'), {
    version: '2.1.0',
    originT,
    seed: Number(seedArg),
    timezone: 'Asia/Ho_Chi_Minh',
    inputDigest,
    fileHashes,
  });

  // 10. Invoke Python V2.1 dataset generator
  execFileSync(
    'python',
    [
      '-X', 'utf8',
      '-m',
      'kaggri_forecast.v21_dataset',
      '--export-dir',
      exportDir,
      '--out-dir',
      outDir,
      '--origin-t',
      originT,
      '--seed',
      String(seedArg),
    ],
    { cwd: forecastDir, stdio: 'inherit', windowsHide: true },
  );

  const manifest = JSON.parse(readFileSync(resolve(outDir, 'manifest_v21.json'), 'utf8'));
  const summary = {
    generatedAt: new Date().toISOString(),
    version: '2.1.0',
    environment: safeSummary(envInfo),
    exportDir,
    outDir,
    inputDigest,
    manifest,
  };
  const reportPath = writeJsonReport(envInfo, 'dataset-v21-latest.json', summary);
  console.info(
    JSON.stringify(
      {
        reportPath,
        allChecksPassed: manifest.allChecksPassed,
        counts: manifest.counts,
        readiness: manifest.readiness,
      },
      null,
      2,
    ),
  );
} finally {
  await db.end();
}
