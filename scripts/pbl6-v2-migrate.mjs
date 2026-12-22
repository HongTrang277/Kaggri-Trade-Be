import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import pg from 'pg';
import {
  acquireV2Lock,
  buildChildProcessEnv,
  connectVerifiedDemoDb,
  loadValidatedDemoEnv,
  releaseV2Lock,
  safeSummary,
  writeJsonReport,
} from './lib/pbl6-v2-env.mjs';

const isRehearsal = process.argv.includes('--rehearse');
const reverseMapping = process.argv.includes('--reverse-mapping');
const envInfo = loadValidatedDemoEnv();
const rawMapping = JSON.parse(
  readFileSync(resolve(envInfo.baseDir, 'seed-data/v2/commodity-mapping-61.json'), 'utf8'),
);
const mapping = reverseMapping
  ? { ...rawMapping, items: [...rawMapping.items].reverse() }
  : rawMapping;

function normalizeProvinceName(raw) {
  if (!raw) return null;
  const trimmed = String(raw).trim();
  if (/hồ chí minh|tp\.?\s*hcm|sài gòn/i.test(trimmed)) return 'TP. Hồ Chí Minh';
  if (/đà lạt/i.test(trimmed)) return 'Lâm Đồng';
  return trimmed;
}

function gradeCodeFromLabel(label, fallback) {
  if (!label) return fallback || 'UNGRADED';
  const norm = String(label).trim().toLowerCase();
  if (norm.includes('loại 1') || norm === 'grade_1') return 'GRADE_1';
  if (norm.includes('loại 2') || norm === 'grade_2') return 'GRADE_2';
  return fallback || 'UNGRADED';
}

async function runMigrationAndBackfill(targetUrlHref, targetDbName) {
  // 1. Apply Prisma migrations via prisma migrate deploy
  const childEnv = {
    ...buildChildProcessEnv(envInfo),
    DATABASE_URL: targetUrlHref,
    DIRECT_URL: targetUrlHref,
  };
  execFileSync(
    process.execPath,
    [resolve(envInfo.baseDir, 'node_modules/prisma/build/index.js'), 'migrate', 'deploy'],
    { cwd: envInfo.baseDir, env: childEnv, stdio: 'inherit', windowsHide: true },
  );

  // 2. Connect to target DB and run idempotent backfill
  const db = new pg.Client({ connectionString: targetUrlHref });
  await db.connect();

  let runId = randomUUID();
  try {
    if (!isRehearsal) {
      await acquireV2Lock(db);
    }

    await db.query(
      `INSERT INTO data_import_runs (id, "runType", status, "targetDb", "startedAt") VALUES ($1, $2, 'RUNNING', $3, NOW())`,
      [runId, isRehearsal ? 'V2_MIGRATE_REHEARSAL' : 'V2_MIGRATE_BACKFILL', targetDbName],
    );

    const beforeChecksums = (
      await db.query(`
        SELECT
          (SELECT COUNT(*)::int FROM products) AS products,
          (SELECT COUNT(*)::int FROM product_revisions) AS revisions,
          (SELECT COUNT(*)::int FROM parent_orders) AS parent_orders,
          COALESCE((SELECT SUM("totalVnd")::text FROM parent_orders), '0') AS orders_total_vnd
      `)
    ).rows[0];

    await db.query('BEGIN');

    // 2a. Seed market_regions
    for (const region of mapping.regions) {
      await db.query(
        `INSERT INTO market_regions (code, name, "displayOrder", "isActive", "updatedAt")
         VALUES ($1, $2, $3, true, NOW())
         ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name, "displayOrder" = EXCLUDED."displayOrder", "updatedAt" = NOW()`,
        [region.code, region.name, region.displayOrder],
      );
    }

    // 2b. Seed provinces
    const provinceCodeByName = new Map();
    for (const prov of mapping.provinces) {
      await db.query(
        `INSERT INTO provinces (code, name, "regionCode", "isActive", "updatedAt")
         VALUES ($1, $2, $3, true, NOW())
         ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name, "regionCode" = EXCLUDED."regionCode", "updatedAt" = NOW()`,
        [prov.code, prov.name, prov.regionCode],
      );
      provinceCodeByName.set(prov.name.toLowerCase(), prov.code);
    }

    // 2c. Seed product_grades
    const gradeIdByCode = new Map();
    for (const grade of mapping.grades) {
      const { rows } = await db.query(
        `INSERT INTO product_grades (id, code, name, "rankOrder", description, "isActive", "updatedAt")
         VALUES ($1, $2, $3, $4, $5, true, NOW())
         ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name, "rankOrder" = EXCLUDED."rankOrder", description = EXCLUDED.description, "updatedAt" = NOW()
         RETURNING id, code`,
        [randomUUID(), grade.code, grade.name, grade.rankOrder, grade.description],
      );
      gradeIdByCode.set(rows[0].code, rows[0].id);
    }

    // 2d. Load categories by slug
    const { rows: categoryRows } = await db.query(`SELECT id, slug FROM categories`);
    const categoryIdBySlug = new Map(categoryRows.map((c) => [c.slug, c.id]));

    // 2e. Upsert commodities & commodity_varieties from mapping (order-independent aggregation)
    const commodityIdByCode = new Map();
    const varietyIdByCode = new Map();

    // Pre-aggregate items per commodityCode so item order in mapping NEVER changes commodity flags
    const commodityGroups = new Map();
    for (const item of mapping.items) {
      const categoryId = categoryIdBySlug.get(item.categorySlug);
      if (!categoryId) {
        throw new Error(`Category slug not found in DB: ${item.categorySlug}`);
      }
      if (!commodityGroups.has(item.commodityCode)) {
        commodityGroups.set(item.commodityCode, {
          categoryId,
          code: item.commodityCode,
          name: item.commodityName,
          slug: item.commoditySlug,
          items: [],
        });
      }
      commodityGroups.get(item.commodityCode).items.push(item);
    }

    const sortedCommodityGroups = [...commodityGroups.values()].sort((a, b) => a.code.localeCompare(b.code));
    let cmdOrder = 0;
    for (const grp of sortedCommodityGroups) {
      cmdOrder++;
      const hasEligibleKg = grp.items.some((it) => Boolean(it.forecastEligible) && it.saleUnit === 'KG');
      const defaultSaleUnit = grp.items.some((it) => it.saleUnit === 'KG') ? 'KG' : grp.items[0].saleUnit;
      const excludeReason = hasEligibleKg
        ? null
        : [...new Set(grp.items.map((it) => it.excludeReason).filter(Boolean))].sort().join('; ') || null;

      const { rows } = await db.query(
        `INSERT INTO commodities (id, "categoryId", code, name, slug, "defaultSaleUnit", "forecastEligible", "excludeReason", "displayOrder", "isActive", "updatedAt")
         VALUES ($1, $2, $3, $4, $5, $6::"SaleUnit", $7, $8, $9, true, NOW())
         ON CONFLICT (code) DO UPDATE SET
           "categoryId" = EXCLUDED."categoryId",
           name = EXCLUDED.name,
           slug = EXCLUDED.slug,
           "defaultSaleUnit" = EXCLUDED."defaultSaleUnit",
           "forecastEligible" = EXCLUDED."forecastEligible",
           "excludeReason" = EXCLUDED."excludeReason",
           "displayOrder" = EXCLUDED."displayOrder",
           "updatedAt" = NOW()
         RETURNING id`,
        [
          randomUUID(),
          grp.categoryId,
          grp.code,
          grp.name,
          grp.slug,
          defaultSaleUnit,
          hasEligibleKg,
          excludeReason,
          cmdOrder,
        ],
      );
      commodityIdByCode.set(grp.code, rows[0].id);
    }

    // Order-independent upsert for varieties
    const varietyGroups = new Map();
    for (const item of mapping.items) {
      if (item.varietyCode && !varietyGroups.has(item.varietyCode)) {
        varietyGroups.set(item.varietyCode, {
          commodityCode: item.commodityCode,
          code: item.varietyCode,
          name: item.varietyName,
          slug: item.varietySlug,
        });
      }
    }
    const sortedVarieties = [...varietyGroups.values()].sort((a, b) => a.code.localeCompare(b.code));
    let varOrder = 0;
    for (const v of sortedVarieties) {
      varOrder++;
      const commodityId = commodityIdByCode.get(v.commodityCode);
      const { rows } = await db.query(
        `INSERT INTO commodity_varieties (id, "commodityId", code, name, slug, "displayOrder", "isActive", "updatedAt")
         VALUES ($1, $2, $3, $4, $5, $6, true, NOW())
         ON CONFLICT (code) DO UPDATE SET
           "commodityId" = EXCLUDED."commodityId",
           name = EXCLUDED.name,
           slug = EXCLUDED.slug,
           "displayOrder" = EXCLUDED."displayOrder",
           "updatedAt" = NOW()
         RETURNING id`,
        [randomUUID(), commodityId, v.code, v.name, v.slug, varOrder],
      );
      varietyIdByCode.set(v.code, rows[0].id);
    }

    // 2f. Ensure primary warehouse & regional service areas for all existing vendors
    const { rows: vendors } = await db.query(`
      SELECT vp.id, vp."displayName",
        (SELECT va.province FROM vendor_applications va WHERE va."vendorId" = vp.id ORDER BY va."createdAt" DESC LIMIT 1) AS province,
        (SELECT va."businessAddress" FROM vendor_applications va WHERE va."vendorId" = vp.id ORDER BY va."createdAt" DESC LIMIT 1) AS address
      FROM vendor_profiles vp
    `);
    const primaryWarehouseByVendor = new Map();
    for (const v of vendors) {
      const provName = normalizeProvinceName(v.province) || 'Hà Nội';
      const provinceCode = provinceCodeByName.get(provName.toLowerCase()) || 'HN';
      const { rows: whRows } = await db.query(
        `INSERT INTO vendor_warehouses (id, "vendorId", code, name, "provinceCode", "addressLine", "isPrimary", "isActive", "updatedAt")
         VALUES ($1, $2, 'MAIN', $3, $4, $5, true, true, NOW())
         ON CONFLICT ("vendorId", code) DO UPDATE SET
           name = EXCLUDED.name,
           "provinceCode" = EXCLUDED."provinceCode",
           "updatedAt" = NOW()
         RETURNING id, "provinceCode"`,
        [randomUUID(), v.id, `Kho chính ${v.displayName || 'Nhà cung cấp'}`, provinceCode, v.address || null],
      );
      primaryWarehouseByVendor.set(v.id, whRows[0].id);

      // Service all 3 market regions by default with realistic lead times
      for (const reg of mapping.regions) {
        const ownReg = mapping.provinces.find((p) => p.code === provinceCode)?.regionCode;
        const leadDays = ownReg === reg.code ? 1 : 3;
        await db.query(
          `INSERT INTO vendor_service_areas (id, "vendorId", "regionCode", "provinceCode", "leadTimeDays", "isActive", "updatedAt")
           VALUES ($1, $2, $3, NULL, $4, true, NOW())
           ON CONFLICT ("vendorId", "regionCode", "provinceCode") DO NOTHING`,
          [randomUUID(), v.id, reg.code, leadDays],
        );
      }
    }

    // 2g. Backfill all existing products & revisions (preserving UUID, SKU, slug, publishedRevisionId, price, order links)
    const itemByName = new Map(mapping.items.map((it) => [it.productName, it]));
    const { rows: allRevisions } = await db.query(`
      SELECT pr.id, pr."productId", pr."categoryId", pr.name, pr.grade, pr."originProvince",
             pr."saleUnit", pr."unitPriceVnd", pr.status, pr."approvedAt", pr."createdAt",
             p."vendorId", p."publishedRevisionId"
      FROM product_revisions pr
      JOIN products p ON p.id = pr."productId"
    `);

    let backfilledRevisions = 0;
    let priceHistoryInserted = 0;
    const unmappedRevisions = [];

    for (const rev of allRevisions) {
      const mapped = itemByName.get(rev.name);
      if (!mapped) {
        unmappedRevisions.push({ revisionId: rev.id, productId: rev.productId, name: rev.name });
        continue;
      }
      const commodityId = commodityIdByCode.get(mapped.commodityCode);
      const varietyId = mapped.varietyCode ? varietyIdByCode.get(mapped.varietyCode) : null;
      const gradeCode = gradeCodeFromLabel(rev.grade, mapped.defaultGradeCode);
      const gradeId = gradeIdByCode.get(gradeCode) || gradeIdByCode.get('UNGRADED');
      const normProv = normalizeProvinceName(rev.originProvince);
      const originProvinceCode =
        (normProv && provinceCodeByName.get(normProv.toLowerCase())) || mapped.originProvinces[0] || 'HN';
      const warehouseId = primaryWarehouseByVendor.get(rev.vendorId) || null;

      await db.query(
        `UPDATE product_revisions
         SET "commodityId" = $1,
             "varietyId" = $2,
             "gradeId" = $3,
             "originProvinceCode" = $4,
             "warehouseId" = $5,
             "catalogItemCode" = $6,
             "processingForm" = COALESCE("processingForm", $7),
             "packWeightKg" = COALESCE("packWeightKg", $8)
         WHERE id = $9`,
        [
          commodityId,
          varietyId,
          gradeId,
          originProvinceCode,
          warehouseId,
          mapped.catalogItemCode,
          mapped.processingForm,
          mapped.packWeightKg,
          rev.id,
        ],
      );

      await db.query(
        `UPDATE products SET "catalogItemCode" = $1 WHERE id = $2 AND ("catalogItemCode" IS NULL OR "catalogItemCode" <> $1)`,
        [mapped.catalogItemCode, rev.productId],
      );
      backfilledRevisions++;

      // Baseline price history entry for approved/published revisions
      if (rev.status === 'APPROVED' || rev.publishedRevisionId === rev.id) {
        const effFrom = rev.approvedAt || rev.createdAt;
        const idemp = `v2-baseline-price:${rev.id}`;
        const res = await db.query(
          `INSERT INTO product_price_history (id, "productId", "revisionId", "unitPriceVnd", "saleUnit", "effectiveFrom", "sourceType", "sourceRef", reason, "idempotencyKey")
           VALUES ($1, $2, $3, $4, $5::"SaleUnit", $6, 'DEMO_TRANSACTION', 'pbl6-v2-migrate', 'Giá niêm yết gốc khi chuẩn hóa Data V2', $7)
           ON CONFLICT ("idempotencyKey") DO NOTHING`,
          [randomUUID(), rev.productId, rev.id, rev.unitPriceVnd, rev.saleUnit, effFrom, idemp],
        );
        priceHistoryInserted += res.rowCount;
      }
    }

    if (unmappedRevisions.length > 0) {
      throw new Error(`Unmapped revisions found: ${JSON.stringify(unmappedRevisions.slice(0, 5))}`);
    }

    // 2h. Integrity assertions inside transaction
    const integrity = (
      await db.query(`
        SELECT
          (SELECT COUNT(*)::int FROM product_revisions WHERE "commodityId" IS NULL) AS missing_commodity,
          (SELECT COUNT(*)::int FROM product_revisions WHERE "gradeId" IS NULL) AS missing_grade,
          (SELECT COUNT(*)::int FROM product_revisions WHERE "catalogItemCode" IS NULL) AS missing_item_code,
          (SELECT COUNT(*)::int FROM product_revisions pr JOIN commodities c ON c.id = pr."commodityId" WHERE c."categoryId" <> pr."categoryId") AS category_commodity_mismatch,
          (SELECT COUNT(*)::int FROM product_revisions pr JOIN commodity_varieties v ON v.id = pr."varietyId" WHERE v."commodityId" <> pr."commodityId") AS commodity_variety_mismatch,
          (SELECT COUNT(*)::int FROM products) AS products,
          (SELECT COUNT(*)::int FROM product_revisions) AS revisions,
          (SELECT COUNT(*)::int FROM parent_orders) AS parent_orders,
          COALESCE((SELECT SUM("totalVnd")::text FROM parent_orders), '0') AS orders_total_vnd
      `)
    ).rows[0];

    if (
      integrity.missing_commodity > 0 ||
      integrity.missing_grade > 0 ||
      integrity.missing_item_code > 0 ||
      integrity.category_commodity_mismatch > 0 ||
      integrity.commodity_variety_mismatch > 0
    ) {
      throw new Error(`Integrity check failed: ${JSON.stringify(integrity)}`);
    }

    if (
      integrity.products !== beforeChecksums.products ||
      integrity.revisions !== beforeChecksums.revisions ||
      integrity.parent_orders !== beforeChecksums.parent_orders ||
      integrity.orders_total_vnd !== beforeChecksums.orders_total_vnd
    ) {
      throw new Error(`Preservation checksum mismatch! Before=${JSON.stringify(beforeChecksums)} After=${JSON.stringify(integrity)}`);
    }

    await db.query('COMMIT');

    const summary = {
      mode: isRehearsal ? 'REHEARSAL' : 'LIVE',
      targetDb: targetDbName,
      regionsSeeded: mapping.regions.length,
      provincesSeeded: mapping.provinces.length,
      gradesSeeded: mapping.grades.length,
      commoditiesSeeded: commodityIdByCode.size,
      varietiesSeeded: varietyIdByCode.size,
      warehousesSeeded: primaryWarehouseByVendor.size,
      revisionsBackfilled: backfilledRevisions,
      priceHistoryInserted,
      beforeChecksums,
      afterIntegrity: integrity,
    };

    await db.query(
      `UPDATE data_import_runs SET status = 'SUCCEEDED', "finishedAt" = NOW(), summary = $1::jsonb WHERE id = $2`,
      [JSON.stringify(summary), runId],
    );

    return summary;
  } catch (err) {
    await db.query('ROLLBACK').catch(() => {});
    await db
      .query(
        `UPDATE data_import_runs SET status = 'FAILED', "finishedAt" = NOW(), "errorMessage" = $1 WHERE id = $2`,
        [err instanceof Error ? err.message : String(err), runId],
      )
      .catch(() => {});
    throw err;
  } finally {
    if (!isRehearsal) {
      await releaseV2Lock(db);
    }
    await db.end();
  }
}

if (isRehearsal) {
  // Restore latest verified backup into isolated temporary DB and rehearse full migration + backfill
  const backupReportPath = resolve(envInfo.reportsDir, 'backup-latest.json');
  if (!existsSync(backupReportPath)) {
    throw new Error('No verified backup found. Run npm run pbl6:v2:backup first.');
  }
  const backupInfo = JSON.parse(readFileSync(backupReportPath, 'utf8'));
  const dumpPath = backupInfo.files?.customDump?.path;
  if (!dumpPath || !existsSync(dumpPath)) {
    throw new Error('Backup dump file missing. Run npm run pbl6:v2:backup first.');
  }
  const tempDbName = `kaggri_pbl6_v2_rehearsal_${Date.now()}`;
  const maintUrl = new URL(envInfo._config.DATABASE_URL);
  maintUrl.pathname = '/postgres';
  const pgEnv = { ...process.env, PGPASSWORD: decodeURIComponent(envInfo._dbUrl.password) };
  const maintClient = new pg.Client({ connectionString: maintUrl.href });
  await maintClient.connect();
  try {
    await maintClient.query(`CREATE DATABASE "${tempDbName}"`);
    try {
      execFileSync(
        'pg_restore',
        ['-h', envInfo.host, '-p', String(envInfo.port), '-U', envInfo.user, '-d', tempDbName, '--no-owner', '--no-privileges', dumpPath],
        { env: pgEnv, stdio: 'pipe', windowsHide: true },
      );
      const tempUrl = new URL(envInfo._config.DATABASE_URL);
      tempUrl.pathname = `/${tempDbName}`;
      const summary = await runMigrationAndBackfill(tempUrl.href, tempDbName);
      const reportPath = writeJsonReport(envInfo, 'migrate-rehearsal-latest.json', {
        rehearsedAt: new Date().toISOString(),
        backupDumpUsed: dumpPath,
        ...summary,
      });
      console.info(JSON.stringify({ reportPath, ...summary }, null, 2));
    } finally {
      await maintClient.query(
        `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
        [tempDbName],
      );
      await maintClient.query(`DROP DATABASE IF EXISTS "${tempDbName}"`);
    }
  } finally {
    await maintClient.end();
  }
} else {
  // Verify live target DB identity before migrating
  const check = await connectVerifiedDemoDb(envInfo, { readonly: true });
  await check.end();
  const summary = await runMigrationAndBackfill(envInfo._config.DATABASE_URL, envInfo.database);
  const reportPath = writeJsonReport(envInfo, 'migrate-latest.json', {
    migratedAt: new Date().toISOString(),
    environment: safeSummary(envInfo),
    ...summary,
  });
  console.info(JSON.stringify({ reportPath, ...summary }, null, 2));
}
