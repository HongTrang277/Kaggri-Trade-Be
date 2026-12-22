import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  connectVerifiedDemoDb,
  loadValidatedDemoEnv,
  safeSummary,
  writeJsonReport,
} from './lib/pbl6-v2-env.mjs';

const envInfo = loadValidatedDemoEnv();
const db = await connectVerifiedDemoDb(envInfo, { readonly: true });

try {
  const q = async (sql, params = []) => (await db.query(sql, params)).rows;
  const qOne = async (sql, params = []) => (await db.query(sql, params)).rows[0];

  const tables = new Set(
    (await q(`SELECT tablename FROM pg_tables WHERE schemaname = 'public'`)).map((r) => r.tablename),
  );

  const counts = await qOne(`
    SELECT
      (SELECT COUNT(*)::int FROM users WHERE role = 'ADMIN') AS admins,
      (SELECT COUNT(*)::int FROM users WHERE role = 'VENDOR') AS vendors,
      (SELECT COUNT(*)::int FROM users WHERE role = 'BUYER') AS buyers,
      (SELECT COUNT(*)::int FROM vendor_profiles WHERE "approvalStatus" = 'APPROVED') AS approved_vendors,
      (SELECT COUNT(*)::int FROM categories) AS categories,
      (SELECT COUNT(*)::int FROM categories WHERE "isActive" = true) AS active_categories,
      (SELECT COUNT(*)::int FROM products) AS products_total,
      (SELECT COUNT(*)::int FROM products WHERE "publishedRevisionId" IS NOT NULL AND visibility = 'ACTIVE') AS products_public,
      (SELECT COUNT(*)::int FROM product_revisions WHERE status = 'PENDING_REVIEW') AS revisions_pending_review,
      (SELECT COUNT(*)::int FROM parent_orders) AS parent_orders,
      (SELECT COUNT(*)::int FROM vendor_orders) AS vendor_orders,
      (SELECT COUNT(*)::int FROM order_items) AS order_items,
      (SELECT COUNT(*)::int FROM payments) AS payments,
      (SELECT COUNT(*)::int FROM payment_refunds) AS refunds,
      (SELECT COUNT(*)::int FROM credit_accounts) AS credit_accounts,
      (SELECT COUNT(*)::int FROM receivables) AS receivables,
      (SELECT COUNT(*)::int FROM debt_payments) AS debt_payments
  `);

  const financialChecksums = await qOne(`
    SELECT
      COALESCE((SELECT SUM("totalVnd")::text FROM parent_orders), '0') AS parent_orders_total_vnd,
      COALESCE((SELECT SUM("totalVnd")::text FROM vendor_orders), '0') AS vendor_orders_total_vnd,
      COALESCE((SELECT SUM("amountVnd")::text FROM payments), '0') AS payments_total_vnd,
      COALESCE((SELECT SUM("originalAmountVnd")::text FROM receivables), '0') AS receivables_original_vnd,
      COALESCE((SELECT SUM("paidAmountVnd")::text FROM receivables), '0') AS receivables_paid_vnd,
      COALESCE((SELECT SUM("outstandingAmountVnd")::text FROM receivables), '0') AS receivables_outstanding_vnd,
      COALESCE((SELECT SUM("creditLimitVnd")::text FROM credit_accounts), '0') AS credit_limits_total_vnd,
      COALESCE((SELECT SUM("remainingAmountVnd")::text FROM credit_reservations WHERE status IN ('RESERVED','COMMITTED')), '0') AS credit_reserved_total_vnd
  `);

  const categories = await q(`
    SELECT id, name, slug, "displayOrder", "isActive"
    FROM categories
    ORDER BY "displayOrder" ASC, name ASC
  `);

  const items61 = await q(`
    SELECT
      c.slug AS category_slug,
      c.name AS category_name,
      pr.name AS product_name,
      pr."saleUnit" AS sale_unit,
      COUNT(DISTINCT p.id)::int AS total_products,
      COUNT(DISTINCT CASE WHEN p."publishedRevisionId" = pr.id AND p.visibility = 'ACTIVE' THEN p.id END)::int AS public_products,
      COUNT(DISTINCT CASE WHEN p."publishedRevisionId" = pr.id AND p.visibility = 'ACTIVE' THEN p."vendorId" END)::int AS public_vendors,
      MIN(pr."unitPriceVnd")::int AS min_price_vnd,
      MAX(pr."unitPriceVnd")::int AS max_price_vnd,
      ARRAY_REMOVE(ARRAY_AGG(DISTINCT pr.variety), NULL) AS varieties,
      ARRAY_REMOVE(ARRAY_AGG(DISTINCT pr.grade), NULL) AS grades,
      ARRAY_REMOVE(ARRAY_AGG(DISTINCT pr."originProvince"), NULL) AS origin_provinces
    FROM products p
    JOIN product_revisions pr ON pr.id = COALESCE(
      p."publishedRevisionId",
      (SELECT r2.id FROM product_revisions r2 WHERE r2."productId" = p.id ORDER BY r2."revisionNumber" DESC LIMIT 1)
    )
    JOIN categories c ON c.id = pr."categoryId"
    GROUP BY c.slug, c.name, pr.name, pr."saleUnit"
    ORDER BY c.slug, pr.name
  `);

  // Separate seed orders vs user-created orders and detect timestamp violations
  const hasPbl6History = tables.has('pbl6_history');
  const orderTimeAudit = await q(`
    SELECT
      po.id AS parent_order_id,
      po."orderNumber" AS order_number,
      po."createdAt" AS order_created_at,
      po.status AS order_status,
      u.email AS buyer_email,
      oir."idempotencyKey" AS idempotency_key,
      ${hasPbl6History ? 'h.days_back' : 'NULL::int AS days_back'},
      MIN(pr."approvedAt") AS earliest_rev_approved_at,
      MAX(pr."approvedAt") AS latest_rev_approved_at,
      BOOL_OR(po."createdAt" < pr."approvedAt") AS ordered_before_approved,
      BOOL_OR(po."createdAt" < p."createdAt") AS ordered_before_product_created,
      BOOL_OR(po."createdAt" < u."createdAt") AS ordered_before_buyer_created
    FROM parent_orders po
    JOIN users u ON u.id = po."buyerId"
    JOIN vendor_orders vo ON vo."parentOrderId" = po.id
    JOIN order_items oi ON oi."vendorOrderId" = vo.id
    JOIN products p ON p.id = oi."productId"
    JOIN product_revisions pr ON pr.id = oi."publishedRevisionId"
    LEFT JOIN order_idempotency_records oir ON oir."parentOrderId" = po.id
    ${hasPbl6History ? 'LEFT JOIN pbl6_history h ON h.order_id = po.id' : ''}
    GROUP BY po.id, po."orderNumber", po."createdAt", po.status, u.email, oir."idempotencyKey" ${hasPbl6History ? ', h.days_back' : ''}
    ORDER BY po."createdAt" ASC
  `);

  const seedOrders = orderTimeAudit.filter(
    (o) => (o.idempotency_key && /^pbl6-order-/.test(o.idempotency_key)) || o.days_back !== null,
  );
  const nonSeedOrders = orderTimeAudit.filter(
    (o) => !((o.idempotency_key && /^pbl6-order-/.test(o.idempotency_key)) || o.days_back !== null),
  );
  const violationsAll = orderTimeAudit.filter(
    (o) => o.ordered_before_approved || o.ordered_before_product_created || o.ordered_before_buyer_created,
  );
  const violationsSeed = seedOrders.filter(
    (o) => o.ordered_before_approved || o.ordered_before_product_created || o.ordered_before_buyer_created,
  );
  const violationsNonSeed = nonSeedOrders.filter(
    (o) => o.ordered_before_approved || o.ordered_before_product_created || o.ordered_before_buyer_created,
  );

  // Order quantity vs MOQ & delivery provinces
  const orderBehavior = await qOne(`
    SELECT
      COUNT(*)::int AS total_order_items,
      COUNT(*) FILTER (WHERE oi.quantity = oi."minimumOrderQuantitySnapshot")::int AS items_exact_moq,
      COUNT(*) FILTER (WHERE oi.quantity > oi."minimumOrderQuantitySnapshot")::int AS items_above_moq,
      COUNT(DISTINCT oi."productId")::int AS distinct_traded_products
    FROM order_items oi
  `);

  const deliveryProvinces = await q(`
    SELECT
      COALESCE(po."deliveryAddressSnapshot"->>'province', '(empty)') AS province,
      COUNT(*)::int AS orders
    FROM parent_orders po
    GROUP BY 1
    ORDER BY orders DESC
  `);

  const originProvinces = await q(`
    SELECT
      COALESCE(pr."originProvince", '(empty)') AS province,
      COUNT(DISTINCT p.id)::int AS products
    FROM products p
    JOIN product_revisions pr ON pr.id = COALESCE(
      p."publishedRevisionId",
      (SELECT r2.id FROM product_revisions r2 WHERE r2."productId" = p.id ORDER BY r2."revisionNumber" DESC LIMIT 1)
    )
    GROUP BY 1
    ORDER BY products DESC
  `);

  const inventoryHealth = await qOne(`
    SELECT
      COUNT(*)::int AS total_inventories,
      COUNT(*) FILTER (WHERE "onHandQuantity" < 0)::int AS negative_on_hand,
      COUNT(*) FILTER (WHERE "reservedQuantity" < 0)::int AS negative_reserved,
      COUNT(*) FILTER (WHERE "reservedQuantity" > "onHandQuantity")::int AS reserved_gt_on_hand
    FROM product_inventories
  `);

  // Image offline availability audit
  const imageRows = await q(`
    SELECT pi.id, pi."storageKey", pi."mimeType", pi."sizeBytes", pr.name AS product_name, p.id AS product_id
    FROM product_images pi
    JOIN product_revisions pr ON pr.id = pi."revisionId"
    JOIN products p ON p.id = pr."productId"
  `);

  let externalImageCount = 0;
  let localImageCount = 0;
  let missingLocalFiles = [];
  for (const img of imageRows) {
    if (/^https?:\/\//.test(img.storageKey)) {
      externalImageCount++;
    } else {
      localImageCount++;
      const fullPath = resolve(envInfo.privateStorageDir, img.storageKey);
      if (!existsSync(fullPath)) {
        missingLocalFiles.push({ imageId: img.id, productName: img.product_name, storageKey: img.storageKey });
      }
    }
  }

  // Preservation snapshots (IDs/SKUs/slugs/orderNumbers)
  const existingProducts = await q(`
    SELECT id, "vendorId", sku, slug, "importKey", "publishedRevisionId", visibility
    FROM products
    ORDER BY "createdAt" ASC, id ASC
  `);

  const existingOrders = await q(`
    SELECT id, "orderNumber", "buyerId", status, "paymentStatus", "paymentMode", "totalVnd"::text AS total_vnd, "createdAt"
    FROM parent_orders
    ORDER BY "createdAt" ASC, id ASC
  `);

  // Check Buyer1 / Buyer15 demo credit accounts
  const keyCreditPairs = await q(`
    SELECT u.email AS buyer_email, vp."displayName" AS vendor_name, ca.status, ca."creditLimitVnd"::text AS limit_vnd,
      COALESCE((SELECT SUM(r."outstandingAmountVnd") FROM receivables r WHERE r."creditAccountId" = ca.id AND r."recordStatus" = 'OPEN'), 0)::text AS outstanding_vnd
    FROM credit_accounts ca
    JOIN users u ON u.id = ca."buyerId"
    JOIN vendor_profiles vp ON vp.id = ca."vendorId"
    WHERE u.email IN ('buyer1@pbl6.example', 'buyer15@pbl6.example')
    ORDER BY u.email, vp."displayName"
  `);

  const report = {
    auditedAt: new Date().toISOString(),
    environment: safeSummary(envInfo),
    v2SchemaTablesPresent: [
      'commodities',
      'commodity_varieties',
      'product_grades',
      'market_regions',
      'provinces',
      'vendor_warehouses',
      'vendor_service_areas',
      'product_price_history',
      'market_price_references',
      'weekly_market_statistics',
      'data_import_runs',
    ].filter((t) => tables.has(t)),
    counts,
    financialChecksums,
    categories,
    distinctItemCount: items61.length,
    itemsWithUnder3PublicVendors: items61.filter((i) => i.public_vendors < 3).length,
    kgItemCount: items61.filter((i) => i.sale_unit === 'KG').length,
    nonKgItems: items61.filter((i) => i.sale_unit !== 'KG').map((i) => ({ name: i.product_name, saleUnit: i.sale_unit, category: i.category_slug })),
    items61,
    temporalIntegrity: {
      totalOrders: orderTimeAudit.length,
      seedOrders: seedOrders.length,
      nonSeedOrders: nonSeedOrders.length,
      violationsTotal: violationsAll.length,
      violationsSeed: violationsSeed.length,
      violationsNonSeed: violationsNonSeed.length,
      nonSeedViolationsSample: violationsNonSeed.slice(0, 10),
    },
    orderBehavior,
    deliveryProvinces,
    originProvinces,
    inventoryHealth,
    images: {
      totalRows: imageRows.length,
      externalImageCount,
      localImageCount,
      missingLocalFileCount: missingLocalFiles.length,
      missingLocalFiles: missingLocalFiles.slice(0, 20),
    },
    keyCreditPairs,
    preservationBaseline: {
      productCount: existingProducts.length,
      orderCount: existingOrders.length,
      products: existingProducts,
      orders: existingOrders,
    },
  };

  const outPath = writeJsonReport(envInfo, 'audit-latest.json', report);
  console.info(
    JSON.stringify(
      {
        reportPath: outPath,
        environment: report.environment,
        v2SchemaTablesPresent: report.v2SchemaTablesPresent,
        counts: report.counts,
        financialChecksums: report.financialChecksums,
        distinctItemCount: report.distinctItemCount,
        kgItemCount: report.kgItemCount,
        nonKgItems: report.nonKgItems,
        itemsWithUnder3PublicVendors: report.itemsWithUnder3PublicVendors,
        temporalIntegrity: report.temporalIntegrity,
        orderBehavior: report.orderBehavior,
        deliveryProvinces: report.deliveryProvinces,
        originProvinces: report.originProvinces,
        inventoryHealth: report.inventoryHealth,
        images: {
          totalRows: report.images.totalRows,
          externalImageCount: report.images.externalImageCount,
          localImageCount: report.images.localImageCount,
          missingLocalFileCount: report.images.missingLocalFileCount,
        },
        keyCreditPairs: report.keyCreditPairs,
      },
      null,
      2,
    ),
  );
} finally {
  await db.end();
}
