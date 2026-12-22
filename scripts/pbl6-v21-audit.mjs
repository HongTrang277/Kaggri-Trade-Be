import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  connectVerifiedDemoDb,
  loadValidatedDemoEnv,
  safeSummary,
  writeJsonReport,
} from './lib/pbl6-v2-env.mjs';

const args = new Set(process.argv.slice(2));
const outName = args.has('--before') ? 'v21-audit-before.json' : 'v21-audit-latest.json';

const envInfo = loadValidatedDemoEnv();
const db = await connectVerifiedDemoDb(envInfo, { readonly: true });

try {
  const q = async (sql, params = []) => (await db.query(sql, params)).rows;
  const qOne = async (sql, params = []) => (await db.query(sql, params)).rows[0];

  // 1. Check Commodity.forecastEligible vs item-level KG mapping
  const commodityAudit = await q(`
    SELECT
      cmd.code AS commodity_code,
      cmd.name AS commodity_name,
      cmd."forecastEligible" AS commodity_forecast_eligible,
      cmd."defaultSaleUnit" AS commodity_default_unit,
      ARRAY_AGG(DISTINCT pr."catalogItemCode" ORDER BY pr."catalogItemCode") AS item_codes,
      ARRAY_AGG(DISTINCT pr."saleUnit"::text ORDER BY pr."saleUnit"::text) AS item_sale_units
    FROM commodities cmd
    JOIN product_revisions pr ON pr."commodityId" = cmd.id
    GROUP BY cmd.id, cmd.code, cmd.name, cmd."forecastEligible", cmd."defaultSaleUnit"
    ORDER BY cmd.code
  `);
  const kgItemsFilteredByCommodityFlag = await qOne(`
    SELECT
      COUNT(DISTINCT pr."catalogItemCode") FILTER (WHERE pr."saleUnit" = 'KG')::int AS total_kg_items,
      COUNT(DISTINCT pr."catalogItemCode") FILTER (WHERE pr."saleUnit" = 'KG' AND cmd."forecastEligible" = true)::int AS kg_items_with_commodity_eligible_true
    FROM product_revisions pr
    JOIN commodities cmd ON cmd.id = pr."commodityId"
  `);
  const teaCommodityCheck = commodityAudit.filter((c) => c.commodity_code === 'CMD-TRA-THAO-MOC');

  // 2. Check unmapped regions in parent_orders (NO customer PII logged)
  const unmappedOrders = await q(`
    SELECT
      po.id AS parent_order_id,
      po."orderNumber" AS order_number,
      po.status AS parent_status,
      COALESCE(po."deliveryAddressSnapshot"->>'province', '(null)') AS raw_province,
      COUNT(oi.id)::int AS item_lines,
      COALESCE(SUM(CASE WHEN oi."saleUnitSnapshot" = 'KG' THEN oi.quantity ELSE 0 END), 0)::float AS kg_total
    FROM parent_orders po
    JOIN vendor_orders vo ON vo."parentOrderId" = po.id
    JOIN order_items oi ON oi."vendorOrderId" = vo.id
    LEFT JOIN provinces prov ON LOWER(prov.name) = LOWER(TRIM(COALESCE(po."deliveryAddressSnapshot"->>'province', '')))
    WHERE prov.code IS NULL
    GROUP BY po.id, po."orderNumber", po.status, po."deliveryAddressSnapshot"->>'province'
    ORDER BY po."createdAt" ASC
  `);

  // 3. Inspect OrderItem / VendorOrder / ParentOrder timestamps, delivery evidence, scheduling fields, and ownership integrity
  const orderLineStats = await qOne(`
    SELECT
      COUNT(*)::int AS total_order_items,
      COUNT(*) FILTER (WHERE oi."saleUnitSnapshot" = 'KG')::int AS total_kg_items,
      COUNT(*) FILTER (WHERE oi."saleUnitSnapshot" = 'KG' AND po.status NOT IN ('CANCELLED','PAYMENT_EXPIRED','CONFIRMATION_EXPIRED'))::int AS non_cancelled_parent_kg_items,
      COUNT(*) FILTER (WHERE oi."saleUnitSnapshot" = 'KG' AND vo.status = 'CANCELLED')::int AS cancelled_vo_kg_items,
      COUNT(*) FILTER (WHERE oi."saleUnitSnapshot" = 'KG' AND po.status NOT IN ('CANCELLED','PAYMENT_EXPIRED','CONFIRMATION_EXPIRED') AND vo."deliveredAt" IS NULL)::int AS non_cancelled_kg_without_delivered_at,
      COUNT(*) FILTER (WHERE oi."saleUnitSnapshot" = 'KG' AND vo."estimatedReadyAt" IS NOT NULL)::int AS kg_with_estimated_ready_at,
      COUNT(*) FILTER (WHERE oi."saleUnitSnapshot" = 'KG' AND po."checkoutType" = 'PREORDER')::int AS kg_preorder_items,
      COUNT(*) FILTER (WHERE oi."saleUnitSnapshot" = 'KG' AND p."vendorId" <> vo."vendorId")::int AS vendor_ownership_mismatches,
      COUNT(*) FILTER (WHERE pr."catalogItemCode" IS NULL)::int AS missing_catalog_item_code,
      COUNT(*) FILTER (WHERE oi."saleUnitSnapshot" = 'KG' AND (
        date_trunc('week', po."createdAt" AT TIME ZONE 'UTC')::date <>
        date_trunc('week', po."createdAt" AT TIME ZONE 'Asia/Ho_Chi_Minh')::date
      ))::int AS kg_items_utc_vs_vn_week_diff
    FROM order_items oi
    JOIN vendor_orders vo ON vo.id = oi."vendorOrderId"
    JOIN parent_orders po ON po.id = vo."parentOrderId"
    JOIN products p ON p.id = oi."productId"
    JOIN product_revisions pr ON pr.id = oi."publishedRevisionId"
  `);

  // 4. Inspect OrderStatusHistory coverage
  const statusHistoryStats = await qOne(`
    SELECT
      COUNT(*)::int AS total_events,
      COUNT(DISTINCT "vendorOrderId")::int AS vendor_orders_with_events,
      COUNT(*) FILTER (WHERE "newStatus" IN ('CANCELLED','EXPIRED','PAYMENT_EXPIRED','CONFIRMATION_EXPIRED','REJECTED'))::int AS cancel_or_expire_events
    FROM order_status_history
  `);

  // 5. Inspect Vendor active combinations (active public KG listings x valid active VendorServiceArea regions)
  const vendorCombinations = await qOne(`
    WITH active_vendor_items AS (
      SELECT DISTINCT p."vendorId" AS vendor_id, pr."catalogItemCode" AS catalog_item_code
      FROM products p
      JOIN product_revisions pr ON pr.id = p."publishedRevisionId"
      WHERE p.visibility = 'ACTIVE' AND pr."saleUnit" = 'KG' AND pr."catalogItemCode" IS NOT NULL
    ),
    vendor_regions AS (
      SELECT DISTINCT vsa."vendorId" AS vendor_id, vsa."regionCode" AS region_code
      FROM vendor_service_areas vsa
      WHERE vsa."isActive" = true
    )
    SELECT
      (SELECT COUNT(*)::int FROM active_vendor_items) AS active_vendor_kg_item_pairs,
      (SELECT COUNT(*)::int FROM vendor_regions) AS active_vendor_region_pairs,
      COUNT(*)::int AS active_vendor_item_region_combos
    FROM active_vendor_items avi
    JOIN vendor_regions vr ON vr.vendor_id = avi.vendor_id
  `);

  // 6. Inspect MOQ ratio on V2 orders (preserved read-only check)
  const moqAudit = await qOne(`
    WITH v2_po AS (
      SELECT po.id FROM parent_orders po
      JOIN order_idempotency_records oir ON oir."parentOrderId" = po.id
      WHERE oir."idempotencyKey" LIKE 'pbl6-v2-%'
    )
    SELECT
      COUNT(oi.id)::int AS v2_items,
      COUNT(*) FILTER (WHERE oi.quantity > oi."minimumOrderQuantitySnapshot")::int AS v2_above_moq,
      COUNT(*) FILTER (WHERE vo."paymentMode" = 'FULL_PAYMENT')::int AS full_pay_items,
      COUNT(*) FILTER (WHERE vo."paymentMode" = 'FULL_PAYMENT' AND oi.quantity > oi."minimumOrderQuantitySnapshot")::int AS full_pay_above_moq,
      COUNT(*) FILTER (WHERE vo."paymentMode" <> 'FULL_PAYMENT')::int AS credit_items,
      COUNT(*) FILTER (WHERE vo."paymentMode" <> 'FULL_PAYMENT' AND oi.quantity > oi."minimumOrderQuantitySnapshot")::int AS credit_above_moq
    FROM order_items oi
    JOIN vendor_orders vo ON vo.id = oi."vendorOrderId"
    JOIN v2_po ON v2_po.id = vo."parentOrderId"
  `);

  // 7. Reconcile SQL (VN timezone Monday weeks) directly against existing V2 Parquet (if present)
  const v2Parquet = resolve(envInfo.baseDir, 'forecasting/data/v2_156w/fact_transactions_v2.parquet');
  let v2ParquetDiff = null;
  if (existsSync(v2Parquet)) {
    const dbDemoKgRows = await q(`
      SELECT
        oi.id AS transaction_id,
        date_trunc('week', po."createdAt" AT TIME ZONE 'Asia/Ho_Chi_Minh')::date::text AS vn_created_week_start,
        date_trunc('week', po."createdAt" AT TIME ZONE 'UTC')::date::text AS utc_created_week_start,
        COALESCE(prov."regionCode", 'UNMAPPED') AS region_code,
        oi.quantity::float AS qty_kg,
        vo."deliveredAt" IS NOT NULL AS has_delivered_at
      FROM order_items oi
      JOIN vendor_orders vo ON vo.id = oi."vendorOrderId"
      JOIN parent_orders po ON po.id = vo."parentOrderId"
      LEFT JOIN provinces prov ON LOWER(prov.name) = LOWER(TRIM(COALESCE(po."deliveryAddressSnapshot"->>'province', '')))
      WHERE oi."saleUnitSnapshot" = 'KG'
        AND po.status NOT IN ('CANCELLED', 'PAYMENT_EXPIRED', 'CONFIRMATION_EXPIRED')
    `);
    const pyCheck = execFileSync(
      'python',
      [
        '-c',
        `
import json, sys, pandas as pd
from datetime import date, timedelta
db_rows = json.loads(sys.stdin.read())
df_db = pd.DataFrame(db_rows)
df_pq = pd.read_parquet(sys.argv[1])
df_pq = df_pq[df_pq["source_type"] == "DEMO_TRANSACTION"].copy()
week0 = date(2023, 12, 25)
df_pq["pq_created_week_start"] = df_pq["created_week"].map(lambda w: (week0 + timedelta(weeks=int(w))).isoformat())
df_pq["pq_target_week_start"] = df_pq["target_week"].map(lambda w: (week0 + timedelta(weeks=int(w))).isoformat())
m = df_db.merge(df_pq, on="transaction_id", how="inner")
print(json.dumps({
  "db_non_cancelled_kg_rows": int(len(df_db)),
  "pq_demo_rows": int(len(df_pq)),
  "matched_rows": int(len(m)),
  "created_week_mismatch_vs_vn": int((m["vn_created_week_start"] != m["pq_created_week_start"]).sum()),
  "same_created_and_target_week_in_pq": int((m["created_week"] == m["target_week"]).sum()),
  "unmapped_in_db_forced_to_region_in_pq": int(((m["region_code_x"] == "UNMAPPED") & (m["region_code_y"] != "UNMAPPED")).sum()),
  "without_delivered_at_in_pq": int((~m["has_delivered_at"]).sum()),
}))
`,
        v2Parquet,
      ],
      { input: JSON.stringify(dbDemoKgRows), encoding: 'utf8', windowsHide: true },
    );
    v2ParquetDiff = JSON.parse(pyCheck.trim());
  }

  // 8. Financial & ID checksums snapshot
  const checksums = await qOne(`
    SELECT
      (SELECT COUNT(*)::int FROM users) AS users,
      (SELECT COUNT(*)::int FROM products) AS products,
      (SELECT COUNT(*)::int FROM product_revisions) AS revisions,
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

  const report = {
    auditedAt: new Date().toISOString(),
    environment: safeSummary(envInfo),
    checksums,
    bug1_timezone: {
      kg_items_utc_vs_vn_week_diff: orderLineStats.kg_items_utc_vs_vn_week_diff,
      parquet_reconciliation: v2ParquetDiff,
    },
    bug2_commodity_flag: {
      kgItemsFilteredByCommodityFlag,
      teaCommodityCheck,
    },
    bug3_unmapped_regions: {
      unmappedOrderCount: unmappedOrders.length,
      unmappedOrders,
    },
    bug4_and_5_target_and_fulfillment: orderLineStats,
    statusHistoryStats,
    vendorCombinations,
    moqAudit: {
      ...moqAudit,
      v2AboveMoqPct: moqAudit.v2_items > 0 ? Number(((moqAudit.v2_above_moq / moqAudit.v2_items) * 100).toFixed(2)) : 0,
      fullPayAboveMoqPct: moqAudit.full_pay_items > 0 ? Number(((moqAudit.full_pay_above_moq / moqAudit.full_pay_items) * 100).toFixed(2)) : 0,
      creditAboveMoqPct: moqAudit.credit_items > 0 ? Number(((moqAudit.credit_above_moq / moqAudit.credit_items) * 100).toFixed(2)) : 0,
    },
  };

  const reportPath = writeJsonReport(envInfo, outName, report);
  console.info(JSON.stringify({ reportPath, ...report }, null, 2));
} finally {
  await db.end();
}
