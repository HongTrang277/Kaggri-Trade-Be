import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  connectVerifiedDemoDb,
  loadValidatedDemoEnv,
  safeSummary,
  writeJsonReport,
} from './lib/pbl6-v2-env.mjs';

const envInfo = loadValidatedDemoEnv();
const mapping = JSON.parse(
  readFileSync(resolve(envInfo.baseDir, 'seed-data/v2/commodity-mapping-61.json'), 'utf8'),
);
const db = await connectVerifiedDemoDb(envInfo, { readonly: true });

try {
  const q = async (sql, params = []) => (await db.query(sql, params)).rows;
  const qOne = async (sql, params = []) => (await db.query(sql, params)).rows[0];

  const counts = await qOne(`
    SELECT
      (SELECT COUNT(*)::int FROM users WHERE role = 'ADMIN') AS admins,
      (SELECT COUNT(*)::int FROM users WHERE role = 'VENDOR') AS vendors,
      (SELECT COUNT(*)::int FROM users WHERE role = 'BUYER') AS buyers,
      (SELECT COUNT(*)::int FROM categories) AS categories,
      (SELECT COUNT(*)::int FROM products) AS products_total,
      (SELECT COUNT(*)::int FROM products WHERE "publishedRevisionId" IS NOT NULL AND visibility = 'ACTIVE') AS products_public,
      (SELECT COUNT(*)::int FROM product_revisions WHERE status = 'PENDING_REVIEW') AS revisions_pending_review,
      (SELECT COUNT(*)::int FROM parent_orders) AS parent_orders
  `);

  const dbItems = await q(`
    SELECT
      c.slug AS category_slug,
      pr.name AS product_name,
      pr."saleUnit" AS sale_unit,
      COUNT(DISTINCT CASE WHEN p."publishedRevisionId" = pr.id AND p.visibility = 'ACTIVE' THEN p."vendorId" END)::int AS public_vendors
    FROM products p
    JOIN product_revisions pr ON pr.id = COALESCE(
      p."publishedRevisionId",
      (SELECT r2.id FROM product_revisions r2 WHERE r2."productId" = p.id ORDER BY r2."revisionNumber" DESC LIMIT 1)
    )
    JOIN categories c ON c.id = pr."categoryId"
    GROUP BY c.slug, pr.name, pr."saleUnit"
    ORDER BY c.slug, pr.name
  `);

  const mapByName = new Map(mapping.items.map((item) => [item.productName, item]));
  const unmappedInDb = [];
  const vendorDeficits = [];
  let additionalPublicListingsNeeded = 0;

  for (const row of dbItems) {
    const mapped = mapByName.get(row.product_name);
    if (!mapped) {
      unmappedInDb.push(row);
      continue;
    }
    const deficit = Math.max(0, 3 - row.public_vendors);
    if (deficit > 0) {
      additionalPublicListingsNeeded += deficit;
      vendorDeficits.push({
        catalogItemCode: mapped.catalogItemCode,
        productName: row.product_name,
        categorySlug: row.category_slug,
        currentPublicVendors: row.public_vendors,
        neededPublicVendors: deficit,
      });
    }
  }

  const tables = new Set(
    (await q(`SELECT tablename FROM pg_tables WHERE schemaname = 'public'`)).map((r) => r.tablename),
  );
  const hasPbl6History = tables.has('pbl6_history');
  const temporal = await qOne(`
    SELECT
      COUNT(DISTINCT po.id) FILTER (WHERE po."createdAt" < pr."approvedAt")::int AS violated_orders,
      COUNT(DISTINCT po.id) FILTER (
        WHERE po."createdAt" < pr."approvedAt"
          AND (oir."idempotencyKey" ~ '^pbl6-order-' ${hasPbl6History ? 'OR h.order_id IS NOT NULL' : ''})
      )::int AS fixable_seed_orders
    FROM parent_orders po
    JOIN vendor_orders vo ON vo."parentOrderId" = po.id
    JOIN order_items oi ON oi."vendorOrderId" = vo.id
    JOIN product_revisions pr ON pr.id = oi."publishedRevisionId"
    LEFT JOIN order_idempotency_records oir ON oir."parentOrderId" = po.id
    ${hasPbl6History ? 'LEFT JOIN pbl6_history h ON h.order_id = po.id' : ''}
  `);

  const externalImages = await qOne(`
    SELECT COUNT(*)::int AS count FROM product_images WHERE "storageKey" LIKE 'http%'
  `);

  const targets = {
    admins: 2,
    vendors: 25,
    buyers: 40,
    categories: 8,
    distinctItems: 61,
    minPublicVendorsPerItem: 3,
    minPublicProducts: 192,
    parentOrders: 1000,
    forecastWeeks: 156,
    forecastKgItems: 54,
    forecastRegions: 3,
  };

  const plan = {
    plannedAt: new Date().toISOString(),
    mode: 'DRY_RUN_READ_ONLY',
    environment: safeSummary(envInfo),
    mappingSummary: {
      totalMappedItems: mapping.items.length,
      forecastEligibleKgItems: mapping.items.filter((i) => i.forecastEligible).length,
      nonKgExcludedItems: mapping.items.filter((i) => !i.forecastEligible).length,
      distinctCommodities: new Set(mapping.items.map((i) => i.commodityCode)).size,
      distinctVarieties: new Set(mapping.items.filter((i) => i.varietyCode).map((i) => i.varietyCode)).size,
      unmappedInDbCount: unmappedInDb.length,
      unmappedInDb,
    },
    currentVsTarget: {
      admins: { current: counts.admins, target: targets.admins, toAdd: Math.max(0, targets.admins - counts.admins) },
      vendors: { current: counts.vendors, target: targets.vendors, toAdd: Math.max(0, targets.vendors - counts.vendors) },
      buyers: { current: counts.buyers, target: targets.buyers, toAdd: Math.max(0, targets.buyers - counts.buyers) },
      publicProducts: {
        current: counts.products_public,
        target: targets.minPublicProducts,
        toAddFor3VendorRule: additionalPublicListingsNeeded,
        projectedTotal: counts.products_public + additionalPublicListingsNeeded,
      },
      pendingReviewPreserved: counts.revisions_pending_review,
      parentOrders: {
        current: counts.parent_orders,
        target: targets.parentOrders,
        toAdd: Math.max(0, targets.parentOrders - counts.parent_orders),
        regionalSplitNewOrders: {
          NORTH_30pct: Math.round(Math.max(0, targets.parentOrders - counts.parent_orders) * 0.3),
          CENTRAL_40pct: Math.round(Math.max(0, targets.parentOrders - counts.parent_orders) * 0.4),
          SOUTH_30pct:
            Math.max(0, targets.parentOrders - counts.parent_orders) -
            Math.round(Math.max(0, targets.parentOrders - counts.parent_orders) * 0.3) -
            Math.round(Math.max(0, targets.parentOrders - counts.parent_orders) * 0.4),
        },
      },
    },
    remediationPlan: {
      violatedOrdersTotal: temporal.violated_orders,
      fixableSeedOrders: temporal.fixable_seed_orders,
      nonSeedUntouched: temporal.violated_orders - temporal.fixable_seed_orders,
      externalImagesToLocalize: externalImages.count,
      itemsNeedingMoreVendorsCount: vendorDeficits.length,
      vendorDeficits,
    },
  };

  const outPath = writeJsonReport(envInfo, 'plan-latest.json', plan);
  console.info(
    JSON.stringify(
      {
        reportPath: outPath,
        mappingSummary: plan.mappingSummary,
        currentVsTarget: plan.currentVsTarget,
        remediationPlan: {
          violatedOrdersTotal: plan.remediationPlan.violatedOrdersTotal,
          fixableSeedOrders: plan.remediationPlan.fixableSeedOrders,
          nonSeedUntouched: plan.remediationPlan.nonSeedUntouched,
          externalImagesToLocalize: plan.remediationPlan.externalImagesToLocalize,
          itemsNeedingMoreVendorsCount: plan.remediationPlan.itemsNeedingMoreVendorsCount,
        },
      },
      null,
      2,
    ),
  );
  if (unmappedInDb.length > 0) {
    process.exitCode = 1;
  }
} finally {
  await db.end();
}
