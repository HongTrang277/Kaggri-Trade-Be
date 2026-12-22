import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  connectVerifiedDemoDb,
  loadValidatedDemoEnv,
  safeSummary,
  writeJsonReport,
} from './lib/pbl6-v2-env.mjs';

const args = process.argv.slice(2);
const versionIdx = args.indexOf('--version');
const targetVersion = versionIdx !== -1 && args[versionIdx + 1] ? args[versionIdx + 1] : 'v2.1';
const isV21 = targetVersion === 'v2.1';
const aiInputOnly = args.includes('--ai-input');

const envInfo = loadValidatedDemoEnv();
const db = await connectVerifiedDemoDb(envInfo, { readonly: true });

function sha256File(p) {
  return createHash('sha256').update(readFileSync(p)).digest('hex');
}

try {
  const q = async (sql, params = []) => (await db.query(sql, params)).rows;
  const qOne = async (sql, params = []) => (await db.query(sql, params)).rows[0];

  const mapping = JSON.parse(
    readFileSync(resolve(envInfo.baseDir, 'seed-data/v2/commodity-mapping-61.json'), 'utf8'),
  );
  const baselinePath = resolve(envInfo.reportsDir, 'audit-baseline-v1.json');
  const baseline = existsSync(baselinePath) ? JSON.parse(readFileSync(baselinePath, 'utf8')) : null;
  const v21BeforePath = resolve(envInfo.reportsDir, 'v21-audit-before.json');
  const v21Before = existsSync(v21BeforePath) ? JSON.parse(readFileSync(v21BeforePath, 'utf8')) : null;

  // 1. Core counts
  const counts = await qOne(`
    SELECT
      (SELECT COUNT(*)::int FROM users WHERE role = 'ADMIN') AS admins,
      (SELECT COUNT(*)::int FROM users WHERE role = 'VENDOR') AS vendors,
      (SELECT COUNT(*)::int FROM users WHERE role = 'BUYER') AS buyers,
      (SELECT COUNT(*)::int FROM categories) AS categories,
      (SELECT COUNT(*)::int FROM commodities) AS commodities,
      (SELECT COUNT(*)::int FROM commodity_varieties) AS varieties,
      (SELECT COUNT(*)::int FROM product_grades) AS grades,
      (SELECT COUNT(*)::int FROM market_regions) AS regions,
      (SELECT COUNT(*)::int FROM provinces) AS provinces,
      (SELECT COUNT(*)::int FROM vendor_warehouses) AS vendor_warehouses,
      (SELECT COUNT(*)::int FROM vendor_service_areas) AS vendor_service_areas,
      (SELECT COUNT(*)::int FROM products) AS products_total,
      (SELECT COUNT(*)::int FROM products WHERE "publishedRevisionId" IS NOT NULL AND visibility = 'ACTIVE') AS products_public,
      (SELECT COUNT(*)::int FROM product_revisions WHERE status = 'PENDING_REVIEW') AS revisions_pending_review,
      (SELECT COUNT(*)::int FROM parent_orders) AS parent_orders,
      (SELECT COUNT(*)::int FROM vendor_orders) AS vendor_orders,
      (SELECT COUNT(*)::int FROM order_items) AS order_items,
      (SELECT COUNT(*)::int FROM credit_accounts WHERE status = 'ACTIVE') AS active_credit_accounts,
      (SELECT COUNT(*)::int FROM receivables) AS receivables,
      (SELECT COUNT(*)::int FROM debt_payments) AS debt_payments,
      (SELECT COUNT(*)::int FROM payment_refunds) AS payment_refunds,
      (SELECT COUNT(*)::int FROM product_price_history) AS price_history_rows,
      (SELECT COUNT(*)::int FROM market_price_references) AS market_price_reference_rows,
      (SELECT COUNT(*)::int FROM weekly_market_statistics) AS weekly_market_stat_rows
  `);

  // 2. Baseline preservation check (100% of original 120 products & 153 orders preserved unchanged + V2.1 pre-fix checksums preserved)
  let preservation = {
    baselineAvailable: Boolean(baseline),
    baselineProductsTotal: baseline?.preservationBaseline?.productCount ?? 0,
    preservedProductsMatched: 0,
    missingOrAlteredProducts: [],
    baselineOrdersTotal: baseline?.preservationBaseline?.orderCount ?? 0,
    preservedOrdersMatched: 0,
    missingOrAlteredOrders: [],
    v21PreChecksumsMatched: true,
  };
  if (baseline) {
    const curProducts = new Map(
      (await q(`SELECT id, "vendorId", sku, slug FROM products`)).map((r) => [r.id, r]),
    );
    for (const bp of baseline.preservationBaseline.products) {
      const cur = curProducts.get(bp.id);
      if (cur && cur.vendorId === bp.vendorId && cur.sku === bp.sku && cur.slug === bp.slug) {
        preservation.preservedProductsMatched++;
      } else {
        preservation.missingOrAlteredProducts.push(bp.id);
      }
    }
    const curOrders = new Map(
      (await q(`SELECT id, "orderNumber", "buyerId", "totalVnd"::text AS total_vnd FROM parent_orders`)).map((r) => [r.id, r]),
    );
    for (const bo of baseline.preservationBaseline.orders) {
      const cur = curOrders.get(bo.id);
      if (cur && cur.orderNumber === bo.orderNumber && cur.buyerId === bo.buyerId && cur.total_vnd === bo.total_vnd) {
        preservation.preservedOrdersMatched++;
      } else {
        preservation.missingOrAlteredOrders.push(bo.orderNumber);
      }
    }
  }
  if (v21Before?.checksums) {
    const curTotals = await qOne(`
      SELECT
        (SELECT COUNT(*)::int FROM users) AS users,
        (SELECT COUNT(*)::int FROM products) AS products,
        (SELECT COUNT(*)::int FROM parent_orders) AS parent_orders,
        (SELECT COUNT(*)::int FROM vendor_orders) AS vendor_orders,
        (SELECT COUNT(*)::int FROM order_items) AS order_items,
        (SELECT COUNT(*)::int FROM credit_accounts WHERE status = 'ACTIVE') AS active_credit_accounts,
        (SELECT COUNT(*)::int FROM receivables) AS receivables,
        COALESCE((SELECT SUM("totalVnd")::text FROM parent_orders), '0') AS parent_orders_total_vnd,
        COALESCE((SELECT SUM("outstandingAmountVnd")::text FROM receivables), '0') AS receivables_outstanding_vnd,
        COALESCE((SELECT SUM("onHandQuantity")::text FROM product_inventories), '0') AS total_inventory_on_hand,
        COALESCE((SELECT SUM("reservedQuantity")::text FROM product_inventories), '0') AS total_inventory_reserved
    `);
    for (const [k, v] of Object.entries(curTotals)) {
      if (v21Before.checksums[k] !== undefined && String(v21Before.checksums[k]) !== String(v)) {
        preservation.v21PreChecksumsMatched = false;
      }
    }
  }

  // 3. Temporal integrity
  const temporal = await qOne(`
    SELECT
      COUNT(DISTINCT po.id) FILTER (WHERE po."createdAt" < pr."approvedAt")::int AS ordered_before_approved,
      COUNT(DISTINCT po.id) FILTER (WHERE po."createdAt" < p."createdAt")::int AS ordered_before_product_created,
      COUNT(DISTINCT po.id) FILTER (WHERE po."createdAt" < u."createdAt")::int AS ordered_before_buyer_created
    FROM parent_orders po
    JOIN users u ON u.id = po."buyerId"
    JOIN vendor_orders vo ON vo."parentOrderId" = po.id
    JOIN order_items oi ON oi."vendorOrderId" = vo.id
    JOIN products p ON p.id = oi."productId"
    JOIN product_revisions pr ON pr.id = oi."publishedRevisionId"
  `);

  // 4. Taxonomy & 61-item mapping + Commodity.forecastEligible fix check (54/54 KG items!)
  const taxonomyIntegrity = await qOne(`
    SELECT
      COUNT(*) FILTER (WHERE pr."commodityId" IS NULL)::int AS missing_commodity,
      COUNT(*) FILTER (WHERE pr."catalogItemCode" IS NULL)::int AS missing_catalog_code,
      COUNT(*) FILTER (WHERE cmd."categoryId" <> pr."categoryId")::int AS category_commodity_mismatch,
      COUNT(*) FILTER (WHERE cv.id IS NOT NULL AND cv."commodityId" <> pr."commodityId")::int AS commodity_variety_mismatch,
      COUNT(DISTINCT pr."catalogItemCode") FILTER (WHERE pr."saleUnit" = 'KG')::int AS distinct_kg_items,
      COUNT(DISTINCT pr."catalogItemCode") FILTER (WHERE pr."saleUnit" = 'KG' AND cmd."forecastEligible" = true)::int AS distinct_kg_items_under_eligible_commodity
    FROM product_revisions pr
    LEFT JOIN commodities cmd ON cmd.id = pr."commodityId"
    LEFT JOIN commodity_varieties cv ON cv.id = pr."varietyId"
  `);

  const itemCoverage = await q(`
    SELECT
      pr."catalogItemCode" AS catalog_item_code,
      pr.name AS product_name,
      COUNT(DISTINCT CASE WHEN p."publishedRevisionId" = pr.id AND p.visibility = 'ACTIVE' THEN p."vendorId" END)::int AS public_vendors
    FROM products p
    JOIN product_revisions pr ON pr.id = COALESCE(
      p."publishedRevisionId",
      (SELECT r2.id FROM product_revisions r2 WHERE r2."productId" = p.id ORDER BY r2."revisionNumber" DESC LIMIT 1)
    )
    GROUP BY pr."catalogItemCode", pr.name
  `);
  const itemsUnder3Vendors = itemCoverage.filter((i) => i.public_vendors < 3);

  // 5. Regional order distribution
  const regionsV2 = await q(`
    SELECT COALESCE(prov."regionCode", 'UNMAPPED') AS region_code, COUNT(DISTINCT po.id)::int AS orders
    FROM parent_orders po
    JOIN order_idempotency_records oir ON oir."parentOrderId" = po.id
    LEFT JOIN provinces prov ON LOWER(prov.name) = LOWER(TRIM(COALESCE(po."deliveryAddressSnapshot"->>'province', '')))
    WHERE oir."idempotencyKey" LIKE 'pbl6-v2-%'
    GROUP BY 1 ORDER BY 1
  `);

  // 6. Order behavior metrics
  const behaviorV2 = await qOne(`
    WITH v2_po AS (
      SELECT po.id FROM parent_orders po
      JOIN order_idempotency_records oir ON oir."parentOrderId" = po.id
      WHERE oir."idempotencyKey" LIKE 'pbl6-v2-%'
    ),
    po_stats AS (
      SELECT v2.id, COUNT(oi.id)::int AS item_cnt, COUNT(DISTINCT vo."vendorId")::int AS vendor_cnt
      FROM v2_po v2
      JOIN vendor_orders vo ON vo."parentOrderId" = v2.id
      JOIN order_items oi ON oi."vendorOrderId" = vo.id
      GROUP BY v2.id
    )
    SELECT
      (SELECT COUNT(*)::int FROM v2_po) AS v2_orders,
      COUNT(*) FILTER (WHERE item_cnt > 1)::int AS multi_item_orders,
      COUNT(*) FILTER (WHERE vendor_cnt > 1)::int AS multi_vendor_orders,
      (SELECT COUNT(*)::int FROM order_items oi JOIN vendor_orders vo ON vo.id = oi."vendorOrderId" JOIN v2_po v2 ON v2.id = vo."parentOrderId") AS v2_items,
      (SELECT COUNT(*)::int FROM order_items oi JOIN vendor_orders vo ON vo.id = oi."vendorOrderId" JOIN v2_po v2 ON v2.id = vo."parentOrderId" WHERE oi.quantity > oi."minimumOrderQuantitySnapshot") AS v2_above_moq_items
    FROM po_stats
  `);

  // 7. Inventory & financial reconciliation
  const inventoryHealth = await qOne(`
    SELECT
      COUNT(*) FILTER (WHERE "onHandQuantity" < 0)::int AS negative_on_hand,
      COUNT(*) FILTER (WHERE "reservedQuantity" < 0)::int AS negative_reserved,
      COUNT(*) FILTER (WHERE "reservedQuantity" > "onHandQuantity")::int AS reserved_gt_on_hand
    FROM product_inventories
  `);
  const financialReconciliation = await qOne(`
    SELECT
      (SELECT COALESCE(SUM("totalVnd"), 0)::text FROM parent_orders) AS parent_orders_sum_vnd,
      (SELECT COALESCE(SUM("totalVnd"), 0)::text FROM vendor_orders) AS vendor_orders_sum_vnd,
      (SELECT COUNT(*)::int FROM receivables r WHERE r."originalAmountVnd" <> (r."paidAmountVnd" + r."outstandingAmountVnd")) AS receivable_balance_mismatches,
      (SELECT COUNT(*)::int FROM receivables WHERE "outstandingAmountVnd" < 0 OR "paidAmountVnd" < 0) AS receivable_negative_amounts
  `);

  // 8. Demo credit invariant
  const buyer1Credits = await q(`
    SELECT vp."displayName" AS vendor_name, ca.status
    FROM credit_accounts ca JOIN users u ON u.id = ca."buyerId" JOIN vendor_profiles vp ON vp.id = ca."vendorId"
    WHERE u.email = 'buyer1@pbl6.example'
  `);
  const buyer15Credits = await q(`
    SELECT vp."displayName" AS vendor_name, ca.status
    FROM credit_accounts ca JOIN users u ON u.id = ca."buyerId" JOIN vendor_profiles vp ON vp.id = ca."vendorId"
    WHERE u.email = 'buyer15@pbl6.example'
  `);
  const demoCreditInvariantOk =
    buyer1Credits.some((c) => c.vendor_name === 'Rau Xanh An Bình' && c.status === 'ACTIVE') &&
    !buyer1Credits.some((c) => c.vendor_name === 'Đồi Chè Bình Minh') &&
    buyer15Credits.some((c) => c.vendor_name === 'Đồi Chè Bình Minh' && c.status === 'ACTIVE');

  // 9. Price provenance
  const priceRefsBySource = await q(`
    SELECT "sourceType" AS source_type, COUNT(*)::int AS rows, COUNT(DISTINCT "catalogItemCode")::int AS distinct_items
    FROM market_price_references GROUP BY 1 ORDER BY 1
  `);
  const priceHistoryBySource = await q(`
    SELECT "sourceType" AS source_type, COUNT(*)::int AS rows
    FROM product_price_history GROUP BY 1 ORDER BY 1
  `);

  // 10. Images offline check
  const imgRows = await q(`
    SELECT pi.id, pi."storageKey", pr."catalogItemCode" AS catalog_item_code
    FROM product_images pi JOIN product_revisions pr ON pr.id = pi."revisionId"
  `);
  let externalImgs = 0;
  let missingLocalImgs = 0;
  const itemsWithLocalImg = new Set();
  for (const r of imgRows) {
    if (/^https?:\/\//.test(r.storageKey)) externalImgs++;
    else if (!existsSync(resolve(envInfo.privateStorageDir, r.storageKey))) missingLocalImgs++;
    else if (r.catalog_item_code) itemsWithLocalImg.add(r.catalog_item_code);
  }

  // 11. INDEPENDENT DIRECT RECONCILIATION OF DATASET PARQUET/CSV FILES AGAINST LIVE DB (never trusting manifest blindly!)
  let directDatasetAudit = null;
  if (isV21) {
    const outDir = resolve(envInfo.baseDir, 'forecasting/data/v2_1_156w');
    const exportDir = resolve(envInfo.baseDir, 'forecasting/data/v2_1_db_export');
    const manifestPath = resolve(outDir, 'manifest_v21.json');
    const exportMetaPath = resolve(exportDir, 'export_metadata.json');

    if (!existsSync(manifestPath) || !existsSync(exportMetaPath)) {
      directDatasetAudit = { error: 'Missing manifest_v21.json or export_metadata.json', passed: false };
    } else {
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
      const exportMeta = JSON.parse(readFileSync(exportMetaPath, 'utf8'));

      // Verify SHA-256 of EVERY file listed in manifest.outputChecksums (detects stale/tampered artifacts!)
      const checksumMismatches = [];
      for (const [fname, expectedHash] of Object.entries(manifest.outputChecksums || {})) {
        const fpath = resolve(outDir, fname);
        if (!existsSync(fpath)) {
          checksumMismatches.push({ file: fname, reason: 'MISSING' });
        } else if (sha256File(fpath) !== expectedHash) {
          checksumMismatches.push({ file: fname, reason: 'HASH_MISMATCH' });
        }
      }
      const inputDigestMatchesExport = manifest.inputDigest === exportMeta.inputDigest;

      // Query LIVE DB directly for ALL KG order lines with VN timezone Monday week & strict region
      const dbKgLines = await q(`
        SELECT
          oi.id AS transaction_id,
          vo."vendorId" AS vendor_id,
          pr."catalogItemCode" AS catalog_item_code,
          oi.quantity::float AS qty_kg,
          date_trunc('week', po."createdAt" AT TIME ZONE 'Asia/Ho_Chi_Minh')::date::text AS vn_created_week_start,
          COALESCE(prov."regionCode", 'UNMAPPED') AS region_code,
          (vo."deliveredAt" IS NOT NULL OR vo.status IN ('DELIVERED', 'COMPLETED')) AS has_delivery_evidence
        FROM order_items oi
        JOIN vendor_orders vo ON vo.id = oi."vendorOrderId"
        JOIN parent_orders po ON po.id = vo."parentOrderId"
        JOIN product_revisions pr ON pr.id = oi."publishedRevisionId"
        LEFT JOIN provinces prov ON LOWER(prov.name) = LOWER(
          CASE
            WHEN LOWER(TRIM(COALESCE(po."deliveryAddressSnapshot"->>'province', ''))) IN ('hồ chí minh', 'tp. hồ chí minh', 'tp hồ chí minh', 'thành phố hồ chí minh', 'tp.hcm', 'tphcm') THEN 'TP. Hồ Chí Minh'
            ELSE TRIM(COALESCE(po."deliveryAddressSnapshot"->>'province', ''))
          END
        )
        WHERE oi."saleUnitSnapshot" = 'KG'
      `);

      // Run independent Python verifier directly on the Parquet/CSV files on disk
      const pyVerifyRaw = execFileSync(
        'python',
        [
          '-c',
          `
import json, sys
from datetime import date, timedelta
from pathlib import Path
import numpy as np
import pandas as pd

out_dir = Path(sys.argv[1])
manifest = json.loads((out_dir / "manifest_v21.json").read_text(encoding="utf-8"))
db_rows = json.loads(sys.stdin.read())
df_db = pd.DataFrame(db_rows)

tx = pd.read_parquet(out_dir / "fact_transactions_v21.parquet")
wv = pd.read_parquet(out_dir / "fact_weekly_vendor_v21.parquet")
wm = pd.read_parquet(out_dir / "fact_weekly_market_v21.parquet")
cm = pd.read_parquet(out_dir / "fact_commitments_v21.parquet")
qdf = pd.read_csv(out_dir / "quarantine_order_lines_v21.csv")
post_df = pd.read_csv(out_dir / "post_origin_demo_lines_v21.csv")

week0 = date.fromisoformat(manifest["historyWeek0"])
tx_demo = tx[tx["source_type"] == "DEMO_TRANSACTION"].copy()
tx_demo["pq_created_week_start"] = tx_demo["created_week"].map(lambda w: (week0 + timedelta(weeks=int(w))).isoformat())

dup_tx_ids = int(tx["transaction_id"].duplicated().sum())

# Reconcile ALL live DB KG lines against (tx_demo + post_origin + quarantine)
ids_db = set(df_db["transaction_id"])
ids_demo = set(tx_demo["transaction_id"])
ids_post = set(post_df["transaction_id"]) if len(post_df) else set()
ids_q = set(qdf["order_item_id"]) if len(qdf) else set()

overlap_buckets = len((ids_demo & ids_post) | (ids_demo & ids_q) | (ids_post & ids_q))
missing_from_v21 = len(ids_db - (ids_demo | ids_post | ids_q))
extra_in_v21 = len((ids_demo | ids_post | ids_q) - ids_db)

# Check VN created_week alignment row-by-row
m_demo = df_db.merge(tx_demo[["transaction_id", "pq_created_week_start", "qty_kg", "region_code", "delivered_qty_kg", "has_delivery_evidence"]], on="transaction_id", how="inner")
vn_week_mismatches = int((m_demo["vn_created_week_start"] != m_demo["pq_created_week_start"]).sum())
region_mismatches = int((m_demo["region_code_x"] != m_demo["region_code_y"]).sum())
qty_mismatches = int((np.abs(m_demo["qty_kg_x"] - m_demo["qty_kg_y"]) > 1e-6).sum())
bad_delivery_claims = int(((~m_demo["has_delivery_evidence_x"]) & (m_demo["delivered_qty_kg"] > 0)).sum())

# Total kg reconciliation across all 3 buckets vs live DB
db_total_kg = float(df_db["qty_kg"].sum())
v21_total_kg = float(tx_demo["qty_kg"].sum()) + (float(post_df["qty_kg"].sum()) if len(post_df) else 0.0) + (float(qdf["quantity"].sum()) if len(qdf) else 0.0)
total_kg_diff = abs(db_total_kg - v21_total_kg)

# Re-verify VENDOR -> MARKET weekly sum independently from Parquet
v_sum = wv.groupby(["catalog_item_code", "region_code", "week_index"])["ordered_qty_kg"].sum().reset_index()
vm = wm.merge(v_sum, on=["catalog_item_code", "region_code", "week_index"], suffixes=("_m", "_v"))
max_vm_diff = float(np.abs(vm["ordered_qty_kg_m"] - vm["ordered_qty_kg_v"]).max())

# Re-verify VENDOR -> MARKET commitments sum independently from Parquet
cv = cm[cm["scope"] == "VENDOR"].groupby(["origin_week", "horizon_h", "catalog_item_code", "region_code"])["committed_qty_kg"].sum().reset_index()
cm_m = cm[cm["scope"] == "MARKET"][["origin_week", "horizon_h", "catalog_item_code", "region_code", "committed_qty_kg"]]
cm_j = cm_m.merge(cv, on=["origin_week", "horizon_h", "catalog_item_code", "region_code"], suffixes=("_m", "_v"))
max_cm_diff = float(np.abs(cm_j["committed_qty_kg_m"] - cm_j["committed_qty_kg_v"]).max()) if len(cm_j) else 0.0

# Check double counting on VENDOR cells
double_counted_cells = int(((wv["demo_ordered_qty_kg"] > 0) & (wv["sim_ordered_qty_kg"] > 0)).sum())

print(json.dumps({
  "dbKgLinesTotal": int(len(df_db)),
  "txDemoLines": int(len(tx_demo)),
  "postOriginLines": int(len(post_df)),
  "quarantinedLines": int(len(qdf)),
  "dupTxIds": dup_tx_ids,
  "overlapBuckets": overlap_buckets,
  "missingFromV21": missing_from_v21,
  "extraInV21": extra_in_v21,
  "vnWeekMismatches": vn_week_mismatches,
  "regionMismatches": region_mismatches,
  "qtyMismatches": qty_mismatches,
  "badDeliveryClaims": bad_delivery_claims,
  "dbTotalKg": round(db_total_kg, 3),
  "v21ReconciledTotalKg": round(v21_total_kg, 3),
  "totalKgDiff": round(total_kg_diff, 6),
  "maxVendorMarketWeeklyKgDiff": max_vm_diff,
  "maxVendorMarketCommitmentKgDiff": max_cm_diff,
  "doubleCountedVendorCells": double_counted_cells,
  "marketRows": int(len(wm)),
  "vendorRows": int(len(wv)),
  "commitmentRows": int(len(cm)),
}))
`,
          outDir,
        ],
        { input: JSON.stringify(dbKgLines), encoding: 'utf8', windowsHide: true },
      );

      const pyMetrics = JSON.parse(pyVerifyRaw.trim());
      directDatasetAudit = {
        version: manifest.version,
        inputDigestMatchesExport,
        checksumMismatches,
        pyMetrics,
        passed:
          inputDigestMatchesExport &&
          checksumMismatches.length === 0 &&
          pyMetrics.dupTxIds === 0 &&
          pyMetrics.overlapBuckets === 0 &&
          pyMetrics.missingFromV21 === 0 &&
          pyMetrics.extraInV21 === 0 &&
          pyMetrics.vnWeekMismatches === 0 &&
          pyMetrics.regionMismatches === 0 &&
          pyMetrics.qtyMismatches === 0 &&
          pyMetrics.badDeliveryClaims === 0 &&
          pyMetrics.totalKgDiff < 1e-3 &&
          pyMetrics.maxVendorMarketWeeklyKgDiff < 1e-6 &&
          pyMetrics.maxVendorMarketCommitmentKgDiff < 1e-6 &&
          pyMetrics.doubleCountedVendorCells === 0 &&
          pyMetrics.marketRows === manifest.counts.marketSeries * manifest.nHistoryWeeks &&
          pyMetrics.vendorRows === manifest.counts.totalVendorSeriesExported * manifest.nHistoryWeeks,
      };
    }
  } else {
    const v2ManifestPath = resolve(envInfo.baseDir, 'forecasting/data/v2_156w/manifest_v2.json');
    const v2Manifest = existsSync(v2ManifestPath) ? JSON.parse(readFileSync(v2ManifestPath, 'utf8')) : null;
    directDatasetAudit = {
      version: '2.0.0',
      passed: Boolean(v2Manifest?.allChecksPassed),
    };
  }

  const checks = {
    preservation_100pct:
      preservation.baselineAvailable &&
      preservation.preservedProductsMatched === preservation.baselineProductsTotal &&
      preservation.preservedOrdersMatched === preservation.baselineOrdersTotal &&
      preservation.v21PreChecksumsMatched,
    temporal_zero_violations:
      temporal.ordered_before_approved === 0 &&
      temporal.ordered_before_product_created === 0 &&
      temporal.ordered_before_buyer_created === 0,
    catalog_61_items_mapped_and_54_kg_commodities_eligible:
      itemCoverage.length === 61 &&
      taxonomyIntegrity.missing_commodity === 0 &&
      taxonomyIntegrity.missing_catalog_code === 0 &&
      taxonomyIntegrity.category_commodity_mismatch === 0 &&
      taxonomyIntegrity.commodity_variety_mismatch === 0 &&
      taxonomyIntegrity.distinct_kg_items === 54 &&
      taxonomyIntegrity.distinct_kg_items_under_eligible_commodity === 54,
    vendors_25_and_min_3_per_item: counts.vendors >= 25 && itemsUnder3Vendors.length === 0,
    buyers_40_and_admins_2: counts.buyers >= 40 && counts.admins >= 2,
    products_ge_192_public_and_pending_kept:
      counts.products_public >= 192 && counts.revisions_pending_review >= 5,
    orders_ge_1000: counts.parent_orders >= 1000,
    three_regions_covered:
      ['NORTH', 'CENTRAL', 'SOUTH'].every((rc) =>
        regionsV2.some((r) => r.region_code === rc && r.orders > 0),
      ),
    multi_item_ge_50pct_v2:
      behaviorV2.v2_orders > 0 && behaviorV2.multi_item_orders / behaviorV2.v2_orders >= 0.5,
    multi_vendor_ge_20pct_v2:
      behaviorV2.v2_orders > 0 && behaviorV2.multi_vendor_orders / behaviorV2.v2_orders >= 0.2,
    inventory_valid:
      inventoryHealth.negative_on_hand === 0 &&
      inventoryHealth.negative_reserved === 0 &&
      inventoryHealth.reserved_gt_on_hand === 0,
    financial_and_debt_reconciled:
      financialReconciliation.parent_orders_sum_vnd === financialReconciliation.vendor_orders_sum_vnd &&
      financialReconciliation.receivable_balance_mismatches === 0 &&
      financialReconciliation.receivable_negative_amounts === 0 &&
      demoCreditInvariantOk,
    prices_provenance_present:
      counts.price_history_rows >= 192 &&
      priceRefsBySource.some((r) => r.source_type === 'EXTERNAL_REFERENCE' && r.rows >= 11) &&
      priceRefsBySource.some((r) => r.source_type === 'DEMO_TRANSACTION' && r.rows > 0),
    images_61_items_offline_ok:
      externalImgs === 0 && missingLocalImgs === 0 && itemsWithLocalImg.size === 61,
    direct_dataset_parquet_reconciled: Boolean(directDatasetAudit?.passed),
  };

  // Seed targets and pre-migration totals belong to the original V2 acceptance report.
  // Recurring AI preparation validates the current snapshot and its reconciliation.
  const applicableChecks = aiInputOnly ? {
    ...Object.fromEntries(Object.entries(checks).filter(([name]) =>
      ['temporal_zero_violations', 'inventory_valid', 'direct_dataset_parquet_reconciled'].includes(name))),
    catalog_links_valid: taxonomyIntegrity.missing_commodity === 0 &&
      taxonomyIntegrity.missing_catalog_code === 0 &&
      taxonomyIntegrity.category_commodity_mismatch === 0 &&
      taxonomyIntegrity.commodity_variety_mismatch === 0,
  } : checks;
  const report = {
    validatedAt: new Date().toISOString(),
    targetVersion,
    environment: safeSummary(envInfo),
    counts,
    preservation,
    temporal,
    taxonomyIntegrity,
    distinctItemsCount: itemCoverage.length,
    itemsUnder3VendorsCount: itemsUnder3Vendors.length,
    regionsV2,
    orderBehaviorV2: {
      ...behaviorV2,
      multiItemPct: behaviorV2.v2_orders > 0 ? Number(((behaviorV2.multi_item_orders / behaviorV2.v2_orders) * 100).toFixed(2)) : 0,
      multiVendorPct: behaviorV2.v2_orders > 0 ? Number(((behaviorV2.multi_vendor_orders / behaviorV2.v2_orders) * 100).toFixed(2)) : 0,
      aboveMoqPct: behaviorV2.v2_items > 0 ? Number(((behaviorV2.v2_above_moq_items / behaviorV2.v2_items) * 100).toFixed(2)) : 0,
    },
    inventoryHealth,
    financialReconciliation,
    demoCreditInvariantOk,
    priceRefsBySource,
    priceHistoryBySource,
    images: {
      totalRows: imgRows.length,
      externalImgs,
      missingLocalImgs,
      distinctItemsWithLocalImg: itemsWithLocalImg.size,
      expectedDistinctItems: mapping.items.length,
    },
    directDatasetAudit,
    checks: applicableChecks,
    allChecksPassed: Object.values(applicableChecks).every(Boolean),
  };

  const outFile = aiInputOnly ? 'ai01-input-validate-latest.json' : isV21 ? 'validate-v21-latest.json' : 'validate-latest.json';
  const reportPath = writeJsonReport(envInfo, outFile, report);
  console.info(
    JSON.stringify(
      {
        reportPath,
        targetVersion,
        allChecksPassed: report.allChecksPassed,
        checks: applicableChecks,
        directDatasetAudit,
      },
      null,
      2,
    ),
  );

  if (!report.allChecksPassed) {
    process.exitCode = 1;
  }
} finally {
  await db.end();
}
