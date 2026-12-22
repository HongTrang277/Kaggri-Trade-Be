import 'reflect-metadata';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import pg from 'pg';
import { NestFactory } from '@nestjs/core';
import { createDemoDocument, createDemoPng } from './demo-assets.mjs';
import {
  acquireV2Lock,
  buildChildProcessEnv,
  connectVerifiedDemoDb,
  loadValidatedDemoEnv,
  releaseV2Lock,
  safeSummary,
  writeJsonReport,
} from './lib/pbl6-v2-env.mjs';

const envInfo = loadValidatedDemoEnv();
Object.assign(process.env, buildChildProcessEnv(envInfo));

const mapping = JSON.parse(readFileSync(resolve(envInfo.baseDir, 'seed-data/v2/commodity-mapping-61.json'), 'utf8'));
const provinceByCode = new Map(mapping.provinces.map((p) => [p.code, p]));
const itemByName = new Map(mapping.items.map((it) => [it.productName, it]));

// Deterministic PRNG for reproducible Data V2
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = mulberry32(20261221);
const pick = (arr) => arr[Math.floor(rand() * arr.length)];
const randInt = (min, max) => min + Math.floor(rand() * (max - min + 1));

const NEW_VENDORS = [
  { email: 'vendor016@example.com', fullName: 'Nguyễn Minh Quân', displayName: 'HTX Rau Hoa Langbiang', provinceCode: 'LD', province: 'Lâm Đồng', district: 'Lạc Dương', businessType: 'COOPERATIVE', address: '45 Hùng Vương, Đà Lạt, Lâm Đồng', desc: 'Hợp tác xã sản xuất rau củ và hoa cắt cành vùng cao nguyên Lâm Đồng.' },
  { email: 'vendor017@example.com', fullName: 'Trần Hoàng Nam', displayName: 'Nông Trại Cà Phê Buôn Ma Thuột', provinceCode: 'DL', province: 'Đắk Lắk', district: 'Cư Mgar', businessType: 'ENTERPRISE', address: '112 Nguyễn Tất Thành, Buôn Ma Thuột, Đắk Lắk', desc: 'Đơn vị sơ chế và cung ứng cà phê nhân, hồ tiêu, nông sản Tây Nguyên.' },
  { email: 'vendor018@example.com', fullName: 'Lê Thị Thu Hà', displayName: 'HTX Nông Sản Cao Nguyên Gia Lai', provinceCode: 'GL', province: 'Gia Lai', district: 'Chư Sê', businessType: 'COOPERATIVE', address: '88 Phan Đình Phùng, Pleiku, Gia Lai', desc: 'Cung ứng hồ tiêu, cà phê, sắn lát và nông sản khô Tây Nguyên.' },
  { email: 'vendor019@example.com', fullName: 'Phạm Văn Tùng', displayName: 'Lúa Gạo Mê Kông Sóc Trăng', provinceCode: 'ST', province: 'Sóc Trăng', district: 'Mỹ Xuyên', businessType: 'ENTERPRISE', address: '204 Quốc lộ 1A, Sóc Trăng', desc: 'Nhà máy xay xát và phân phối gạo ST25, gạo thơm Jasmine, lúa khô ĐBSCL.' },
  { email: 'vendor020@example.com', fullName: 'Võ Thị Kim Loan', displayName: 'Vườn Trái Cây Cái Bè Tiền Giang', provinceCode: 'TG', province: 'Tiền Giang', district: 'Cái Bè', businessType: 'COOPERATIVE', address: '19 Tỉnh lộ 864, Cái Bè, Tiền Giang', desc: 'HTX thu gom xoài cát Hòa Lộc, nhãn xuồng và trái cây đặc sản miền Tây.' },
  { email: 'vendor021@example.com', fullName: 'Huỳnh Quốc Bảo', displayName: 'HTX Bưởi & Cây Giống Bến Tre', provinceCode: 'BTR', province: 'Bến Tre', district: 'Chợ Lách', businessType: 'COOPERATIVE', address: '77 Quốc lộ 57, Chợ Lách, Bến Tre', desc: 'Chuyên cung ứng bưởi da xanh, cây giống ghép và hoa kiểng Bến Tre.' },
  { email: 'vendor022@example.com', fullName: 'Đỗ Mạnh Cường', displayName: 'Trà Cổ Thụ Tân Cương Thái Nguyên', provinceCode: 'TN', province: 'Thái Nguyên', district: 'Tân Cương', businessType: 'HOUSEHOLD_BUSINESS', address: '36 Xã Tân Cương, TP. Thái Nguyên', desc: 'Cơ sở chế biến chè xanh sao thủ công, chè búp tươi và trà sấy.' },
  { email: 'vendor023@example.com', fullName: 'Hoàng Thị Mai Lan', displayName: 'HTX Gia Vị Rừng Yên Bái – Lạng Sơn', provinceCode: 'YB', province: 'Yên Bái', district: 'Văn Yên', businessType: 'COOPERATIVE', address: '54 Thị trấn Mậu A, Văn Yên, Yên Bái', desc: 'Chuyên quế khúc, quế điếu, hoa hồi khô và gừng sấy miền núi phía Bắc.' },
  { email: 'vendor024@example.com', fullName: 'Ngô Thanh Hải', displayName: 'Nông Sản Hạt Điều Bình Phước', provinceCode: 'BP', province: 'Bình Phước', district: 'Bù Đăng', businessType: 'ENTERPRISE', address: '91 Quốc lộ 14, Đồng Xoài, Bình Phước', desc: 'Chế biến hạt điều nhân thô W240, điều rang muối W320 và tiêu Lộc Ninh.' },
  { email: 'vendor025@example.com', fullName: 'Bùi Thị Ngọc Ánh', displayName: 'Trang Trại Nấm & Rau Sạch Đồng Nai', provinceCode: 'DNI', province: 'Đồng Nai', district: 'Long Khánh', businessType: 'ENTERPRISE', address: '128 Đường 21/4, Long Khánh, Đồng Nai', desc: 'Trang trại trồng nấm bào ngư, nấm rơm, nấm linh chi và trái cây Đông Nam Bộ.' },
];

const NEW_BUYERS = [
  { n: 21, name: 'Chuỗi Nhà Hàng Sen Việt Hà Nội', type: 'BUSINESS', region: 'NORTH', province: 'Hà Nội', ward: 'Cầu Giấy', address: '85 Trần Thái Tông, Cầu Giấy' },
  { n: 22, name: 'Bếp Ăn Công Nghiệp Bắc Thăng Long', type: 'BUSINESS', region: 'NORTH', province: 'Hà Nội', ward: 'Đông Anh', address: 'KCN Bắc Thăng Long, Đông Anh' },
  { n: 23, name: 'Siêu Thị Thực Phẩm Hải Phòng Fresh', type: 'BUSINESS', region: 'NORTH', province: 'Hải Phòng', ward: 'Ngô Quyền', address: '42 Lạch Tray, Ngô Quyền' },
  { n: 24, name: 'Khách Sạn Tràng An Ninh Bình', type: 'BUSINESS', region: 'NORTH', province: 'Ninh Bình', ward: 'Đông Thành', address: '18 Tràng An, TP. Ninh Bình' },
  { n: 25, name: 'Đại Lý Nông Sản Hải Dương Xanh', type: 'BUSINESS', region: 'NORTH', province: 'Hải Dương', ward: 'Trần Hưng Đạo', address: '66 Nguyễn Lương Bằng, Hải Dương' },
  { n: 26, name: 'Công Ty Cung Ứng Thực Phẩm Sông Hồng', type: 'BUSINESS', region: 'NORTH', province: 'Hà Nội', ward: 'Long Biên', address: '150 Nguyễn Văn Cừ, Long Biên' },
  { n: 27, name: 'Hệ Thống Cà Phê & Trà Phố Cổ', type: 'BUSINESS', region: 'NORTH', province: 'Hà Nội', ward: 'Hoàn Kiếm', address: '29 Lý Thường Kiệt, Hoàn Kiếm' },
  { n: 28, name: 'Khách Sạn Biển Mỹ Khê Đà Nẵng', type: 'BUSINESS', region: 'CENTRAL', province: 'Đà Nẵng', ward: 'Sơn Trà', address: '210 Võ Nguyên Giáp, Sơn Trà' },
  { n: 29, name: 'Bếp Ăn KCN Hòa Khánh Đà Nẵng', type: 'BUSINESS', region: 'CENTRAL', province: 'Đà Nẵng', ward: 'Liên Chiểu', address: 'Lô B4 KCN Hòa Khánh, Liên Chiểu' },
  { n: 30, name: 'Siêu Thị Nông Sản Hội An Quảng Nam', type: 'BUSINESS', region: 'CENTRAL', province: 'Quảng Nam', ward: 'Cẩm Châu', address: '75 Cửa Đại, Hội An' },
  { n: 31, name: 'Trung Tâm Phân Phối Thực Phẩm Nha Trang', type: 'BUSINESS', region: 'CENTRAL', province: 'Khánh Hòa', ward: 'Lộc Thọ', address: '98 Trần Phú, Nha Trang' },
  { n: 32, name: 'Nhà Hàng Đặc Sản Cao Nguyên Đà Lạt', type: 'BUSINESS', region: 'CENTRAL', province: 'Lâm Đồng', ward: 'Phường 1', address: '34 Ba Tháng Hai, Đà Lạt' },
  { n: 33, name: 'Đại Lý Thu Mua Nông Sản Buôn Ma Thuột', type: 'BUSINESS', region: 'CENTRAL', province: 'Đắk Lắk', ward: 'Tân Lợi', address: '140 Phan Chu Trinh, Buôn Ma Thuột' },
  { n: 34, name: 'Siêu Thị Thực Phẩm Sạch Sài Gòn Mart', type: 'BUSINESS', region: 'SOUTH', province: 'TP. Hồ Chí Minh', ward: 'Thảo Điền', address: '52 Xuân Thủy, TP. Thủ Đức' },
  { n: 35, name: 'Chuỗi Nhà Hàng Phương Nam Q.1', type: 'BUSINESS', region: 'SOUTH', province: 'TP. Hồ Chí Minh', ward: 'Bến Nghé', address: '118 Lê Thánh Tôn, Quận 1' },
  { n: 36, name: 'Bếp Ăn KCN Tân Bình TP.HCM', type: 'BUSINESS', region: 'SOUTH', province: 'TP. Hồ Chí Minh', ward: 'Tây Thạnh', address: 'Lô III KCN Tân Bình' },
  { n: 37, name: 'Công Ty Thu Mua Nông Sản Miền Tây Cần Thơ', type: 'BUSINESS', region: 'SOUTH', province: 'Cần Thơ', ward: 'Ninh Kiều', address: '79 Đường 30/4, Ninh Kiều' },
  { n: 38, name: 'Đại Lý Thực Phẩm Biên Hòa Đồng Nai', type: 'BUSINESS', region: 'SOUTH', province: 'Đồng Nai', ward: 'Thống Nhất', address: '64 Phạm Văn Thuận, Biên Hòa' },
  { n: 39, name: 'Nhà Hàng Bến Thành Catering', type: 'BUSINESS', region: 'SOUTH', province: 'TP. Hồ Chí Minh', ward: 'Phường 6', address: '205 Võ Văn Tần, Quận 3' },
  { n: 40, name: 'Cửa Hàng Thực Phẩm Tươi Long An', type: 'BUSINESS', region: 'SOUTH', province: 'Long An', ward: 'Phường 2', address: '48 Hùng Vương, Tân An' },
];

const DELIVERY_BY_REGION = {
  NORTH: [
    { province: 'Hà Nội', ward: 'Cầu Giấy', addressLine: '85 Trần Thái Tông, Cầu Giấy' },
    { province: 'Hà Nội', ward: 'Long Biên', addressLine: '150 Nguyễn Văn Cừ, Long Biên' },
    { province: 'Hải Phòng', ward: 'Ngô Quyền', addressLine: '42 Lạch Tray, Ngô Quyền' },
    { province: 'Hải Dương', ward: 'Trần Hưng Đạo', addressLine: '66 Nguyễn Lương Bằng' },
    { province: 'Ninh Bình', ward: 'Đông Thành', addressLine: '18 Tràng An, TP. Ninh Bình' },
    { province: 'Thái Nguyên', ward: 'Hoàng Văn Thụ', addressLine: '32 Lương Ngọc Quyến' },
  ],
  CENTRAL: [
    { province: 'Đà Nẵng', ward: 'Hải Châu', addressLine: '12 Nguyễn Văn Linh, Hải Châu' },
    { province: 'Đà Nẵng', ward: 'Sơn Trà', addressLine: '210 Võ Nguyên Giáp, Sơn Trà' },
    { province: 'Quảng Nam', ward: 'Cẩm Châu', addressLine: '75 Cửa Đại, Hội An' },
    { province: 'Khánh Hòa', ward: 'Lộc Thọ', addressLine: '98 Trần Phú, Nha Trang' },
    { province: 'Lâm Đồng', ward: 'Phường 1', addressLine: '34 Ba Tháng Hai, Đà Lạt' },
    { province: 'Đắk Lắk', ward: 'Tân Lợi', addressLine: '140 Phan Chu Trinh, Buôn Ma Thuột' },
  ],
  SOUTH: [
    { province: 'TP. Hồ Chí Minh', ward: 'Bến Nghé', addressLine: '118 Lê Thánh Tôn, Quận 1' },
    { province: 'TP. Hồ Chí Minh', ward: 'Thảo Điền', addressLine: '52 Xuân Thủy, TP. Thủ Đức' },
    { province: 'Cần Thơ', ward: 'Ninh Kiều', addressLine: '79 Đường 30/4, Ninh Kiều' },
    { province: 'Đồng Nai', ward: 'Thống Nhất', addressLine: '64 Phạm Văn Thuận, Biên Hòa' },
    { province: 'Long An', ward: 'Phường 2', addressLine: '48 Hùng Vương, Tân An' },
    { province: 'Tiền Giang', ward: 'Phường 1', addressLine: '22 Ấp Bắc, Mỹ Tho' },
  ],
};

// Verify DB + acquire advisory lock
const lockDb = await connectVerifiedDemoDb(envInfo);
await acquireV2Lock(lockDb);

const runId = randomUUID();
await lockDb.query(
  `INSERT INTO data_import_runs (id, "runType", status, "targetDb", "startedAt") VALUES ($1, 'V2_SEED', 'RUNNING', $2, NOW())`,
  [runId, envInfo.database],
);

let app;
try {
  // =========================================================================
  // STEP 3A: FIX 110 SEED TEMPORAL VIOLATIONS (BEFORE/AFTER LOGGED)
  // =========================================================================
  const beforeViolations = (
    await lockDb.query(`
      SELECT po.id, po."orderNumber", po."createdAt" AS order_at, MIN(pr."approvedAt") AS min_rev_approved_at
      FROM parent_orders po
      JOIN vendor_orders vo ON vo."parentOrderId" = po.id
      JOIN order_items oi ON oi."vendorOrderId" = vo.id
      JOIN product_revisions pr ON pr.id = oi."publishedRevisionId"
      LEFT JOIN order_idempotency_records oir ON oir."parentOrderId" = po.id
      WHERE po."createdAt" < pr."approvedAt"
        AND oir."idempotencyKey" ~ '^pbl6-order-'
      GROUP BY po.id, po."orderNumber", po."createdAt"
      ORDER BY po."createdAt" ASC
    `)
  ).rows;

  // Earliest seed anchor: 210 days before now (leaving full room for 180-day order history)
  const anchorAnchorIso = new Date(Date.now() - 210 * 86400 * 1000).toISOString();
  const temporalChanges = [];

  await lockDb.query('BEGIN');
  try {
    const shiftUpdates = [
      [
        'users_seed',
        `UPDATE users SET "createdAt" = LEAST("createdAt", $1::timestamptz)
         WHERE email ~ '^(buyer[0-9]+@pbl6[.]example|vendor[0-9]+@example[.]com|admin@pbl6[.]example|operations@pbl6[.]example)$'
           AND "createdAt" > $1::timestamptz`,
        [anchorAnchorIso],
      ],
      [
        'vendor_profiles_seed',
        `UPDATE vendor_profiles vp SET "createdAt" = LEAST(vp."createdAt", $1::timestamptz + interval '1 day')
         FROM users u WHERE u.id = vp."userId" AND u.email ~ '^vendor[0-9]+@example[.]com$' AND vp."createdAt" > $1::timestamptz + interval '1 day'`,
        [anchorAnchorIso],
      ],
      [
        'vendor_applications_seed',
        `UPDATE vendor_applications va
         SET "createdAt" = LEAST(va."createdAt", $1::timestamptz + interval '2 days'),
             "submittedAt" = CASE WHEN va."submittedAt" IS NOT NULL THEN LEAST(va."submittedAt", $1::timestamptz + interval '2 days') ELSE NULL END,
             "approvedAt" = CASE WHEN va."approvedAt" IS NOT NULL THEN LEAST(va."approvedAt", $1::timestamptz + interval '3 days') ELSE NULL END
         FROM vendor_profiles vp JOIN users u ON u.id = vp."userId"
         WHERE va."vendorId" = vp.id AND u.email ~ '^vendor[0-9]+@example[.]com$'`,
        [anchorAnchorIso],
      ],
      [
        'vendor_agreements_seed',
        `UPDATE vendor_agreements ag
         SET "createdAt" = LEAST(ag."createdAt", $1::timestamptz + interval '4 days'),
             "effectiveFrom" = CASE WHEN ag."effectiveFrom" IS NOT NULL THEN LEAST(ag."effectiveFrom", $1::timestamptz + interval '4 days') ELSE NULL END,
             "finalizedAt" = CASE WHEN ag."finalizedAt" IS NOT NULL THEN LEAST(ag."finalizedAt", $1::timestamptz + interval '4 days') ELSE NULL END
         FROM vendor_profiles vp JOIN users u ON u.id = vp."userId"
         WHERE ag."vendorId" = vp.id AND u.email ~ '^vendor[0-9]+@example[.]com$'`,
        [anchorAnchorIso],
      ],
      [
        'products_seed',
        `UPDATE products SET "createdAt" = LEAST("createdAt", $1::timestamptz + interval '5 days')
         WHERE ("importKey" LIKE 'pbl6:%' OR "importKey" LIKE 'pbl6-v2:%') AND "createdAt" > $1::timestamptz + interval '5 days'`,
        [anchorAnchorIso],
      ],
      [
        'product_revisions_seed',
        `UPDATE product_revisions pr
         SET "createdAt" = LEAST(pr."createdAt", $1::timestamptz + interval '5 days'),
             "submittedAt" = CASE WHEN pr."submittedAt" IS NOT NULL THEN LEAST(pr."submittedAt", $1::timestamptz + interval '6 days') ELSE NULL END,
             "approvedAt" = CASE WHEN pr."approvedAt" IS NOT NULL THEN LEAST(pr."approvedAt", $1::timestamptz + interval '7 days') ELSE NULL END
         FROM products p
         WHERE pr."productId" = p.id AND (p."importKey" LIKE 'pbl6:%' OR p."importKey" LIKE 'pbl6-v2:%')`,
        [anchorAnchorIso],
      ],
      [
        'product_reviews_seed',
        `UPDATE product_reviews rv SET "createdAt" = LEAST(rv."createdAt", $1::timestamptz + interval '7 days')
         FROM products p WHERE rv."productId" = p.id AND (p."importKey" LIKE 'pbl6:%' OR p."importKey" LIKE 'pbl6-v2:%')`,
        [anchorAnchorIso],
      ],
      [
        'inventory_adjustments_initial',
        `UPDATE inventory_adjustments ia SET "createdAt" = LEAST(ia."createdAt", $1::timestamptz + interval '7 days')
         FROM product_inventories inv JOIN products p ON p.id = inv."productId"
         WHERE ia."inventoryId" = inv.id AND (p."importKey" LIKE 'pbl6:%' OR p."importKey" LIKE 'pbl6-v2:%')
           AND ia.reason LIKE 'Initial stock%'`,
        [anchorAnchorIso],
      ],
      [
        'product_price_history_baseline',
        `UPDATE product_price_history pph SET "effectiveFrom" = LEAST(pph."effectiveFrom", $1::timestamptz + interval '7 days')
         FROM products p WHERE pph."productId" = p.id AND pph."idempotencyKey" LIKE 'v2-baseline-price:%'`,
        [anchorAnchorIso],
      ],
    ];
    for (const [label, sql, params] of shiftUpdates) {
      const res = await lockDb.query(sql, params);
      temporalChanges.push({ step: label, rowsUpdated: res.rowCount });
    }
    await lockDb.query('COMMIT');
  } catch (e) {
    await lockDb.query('ROLLBACK');
    throw e;
  }

  const afterViolations = (
    await lockDb.query(`
      SELECT COUNT(DISTINCT po.id)::int AS count
      FROM parent_orders po
      JOIN vendor_orders vo ON vo."parentOrderId" = po.id
      JOIN order_items oi ON oi."vendorOrderId" = vo.id
      JOIN product_revisions pr ON pr.id = oi."publishedRevisionId"
      WHERE po."createdAt" < pr."approvedAt"
    `)
  ).rows[0].count;

  writeJsonReport(envInfo, 'temporal-fix-log.json', {
    executedAt: new Date().toISOString(),
    anchorTimestamp: anchorAnchorIso,
    beforeSeedViolations: beforeViolations.length,
    afterTotalViolations: afterViolations,
    sampleBefore: beforeViolations.slice(0, 10),
    updates: temporalChanges,
  });
  console.info(`Temporal integrity repaired: ${beforeViolations.length} -> ${afterViolations} violations`);

  // =========================================================================
  // BOOTSTRAP NEST APPLICATION CONTEXT FOR REAL BUSINESS SERVICES
  // =========================================================================
  const [
    { AppModule },
    { PrismaService },
    { AuthService },
    { VendorOnboardingService },
    { AdminVendorReviewService },
    { AgreementService },
    { VendorEligibilityService },
    { ProductsService },
    { SalesPaymentPolicyService },
    { CreditService },
    { DebtCheckoutService },
    { CartService },
    { CheckoutService },
    { OrdersService },
    { VendorOrdersService },
    { PaymentsService },
    { MockPaymentSimulatorService },
    { PaymentRefundService },
    { DebtCollectionService },
    { actorFromUser },
  ] = await Promise.all([
    import('../dist/app.module.js'),
    import('../dist/database/prisma.service.js'),
    import('../dist/modules/auth/auth.service.js'),
    import('../dist/modules/vendor-onboarding/vendor-onboarding.service.js'),
    import('../dist/modules/admin-vendor-review/admin-vendor-review.service.js'),
    import('../dist/modules/agreements/agreement.service.js'),
    import('../dist/modules/vendor-eligibility/vendor-eligibility.service.js'),
    import('../dist/modules/products/products.service.js'),
    import('../dist/modules/debt-core/sales-payment-policy.service.js'),
    import('../dist/modules/debt-core/credit.service.js'),
    import('../dist/modules/debt-core/debt-checkout.service.js'),
    import('../dist/modules/cart/services/cart.service.js'),
    import('../dist/modules/cart/services/checkout.service.js'),
    import('../dist/modules/orders/services/orders.service.js'),
    import('../dist/modules/orders/services/vendor-orders.service.js'),
    import('../dist/modules/payments/services/payments.service.js'),
    import('../dist/modules/payments/services/mock-payment-simulator.service.js'),
    import('../dist/modules/payments/services/payment-refund.service.js'),
    import('../dist/modules/debt/services/debt-collection.service.js'),
    import('../dist/modules/payments/services/payment-audit.js'),
  ]);

  app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
  const db = app.get(PrismaService);
  const auth = app.get(AuthService);
  const onboarding = app.get(VendorOnboardingService);
  const vendorReview = app.get(AdminVendorReviewService);
  const agreements = app.get(AgreementService);
  const eligibility = app.get(VendorEligibilityService);
  const productsService = app.get(ProductsService);
  const salesPolicies = app.get(SalesPaymentPolicyService);
  const creditService = app.get(CreditService);
  const debtCheckout = app.get(DebtCheckoutService);
  const cartService = app.get(CartService);
  const checkoutService = app.get(CheckoutService);
  const ordersService = app.get(OrdersService);
  const vendorOrdersService = app.get(VendorOrdersService);
  const paymentsService = app.get(PaymentsService);
  const mockSim = app.get(MockPaymentSimulatorService);
  const refundService = app.get(PaymentRefundService);
  const debtCollection = app.get(DebtCollectionService);

  const adminUser = await db.user.findUniqueOrThrow({ where: { email: envInfo._config.ADMIN_EMAIL } });
  const adminActor = { ...adminUser, sessionId: randomUUID() };
  const demoPassword = envInfo._config.DEMO_PASSWORD;
  const png = createDemoPng();
  const pdf = await createDemoDocument();
  const makeFile = (data, name, mime) => ({ buffer: data, size: data.length, originalname: name, mimetype: mime, fieldname: 'file' });
  const evidence = { requestId: randomUUID(), ipAddress: '127.0.0.1', userAgent: 'Kaggri PBL6 Data V2 Fixture' };

  // =========================================================================
  // STEP 3B: ADD 10 NEW VENDORS (TOTAL 25) + WAREHOUSES + SERVICE AREAS
  // =========================================================================
  let vendorsCreated = 0;
  for (const vSpec of NEW_VENDORS) {
    let user = await db.user.findUnique({ where: { email: vSpec.email } });
    if (!user) {
      user = await auth.register({ email: vSpec.email, password: demoPassword, fullName: vSpec.fullName, role: 'VENDOR' });
      vendorsCreated++;
    }
    const elig = await eligibility.getEligibility(user.id);
    if (!elig.eligible) {
      let progress = await onboarding.getProgress(user.id);
      if (!progress.application || ['DRAFT', 'NEEDS_INFORMATION'].includes(progress.application.status)) {
        const num = vSpec.email.replace(/\D/g, '');
        await onboarding.upsert(user.id, {
          businessType: vSpec.businessType,
          legalName: vSpec.displayName,
          displayName: vSpec.displayName,
          contactPhone: `+84900000${num}`,
          businessAddress: vSpec.address,
          province: vSpec.province,
          district: vSpec.district,
          representativeName: vSpec.fullName,
          representativePosition: 'Giám đốc',
          registrationNumber: `DEMO-REG-VND${num}`,
          taxCode: `DEMO-TAX-VND${num}`,
          businessDescription: vSpec.desc,
        });
        const existingDocs = await onboarding.listDocuments(user.id);
        for (const docType of onboarding.requiredDocuments(vSpec.businessType)) {
          if (!existingDocs.some((d) => d.documentType === docType)) {
            await onboarding.uploadDocument(user.id, { documentType: docType }, makeFile(pdf, `V2-${docType}.pdf`, 'application/pdf'));
          }
        }
        await onboarding.submit(user.id);
        progress = await onboarding.getProgress(user.id);
      }
      if (progress.application.status === 'PENDING_REVIEW') {
        await vendorReview.decide(progress.application.id, adminUser.id, {
          decision: 'APPROVE',
          reason: 'Phê duyệt nhà cung cấp Data V2 demo',
        });
      }
      await agreements.ensureAgreement(progress.application.id, adminUser.id);
      let agreement = (await agreements.listForVendor(user.id)).find((x) => !['CANCELLED', 'EXPIRED'].includes(x.status));
      const vendorActor = { ...user, sessionId: randomUUID() };
      for (const role of ['PLATFORM', 'VENDOR']) {
        const expected = role === 'PLATFORM' ? 'PENDING_PLATFORM_SIGNATURE' : 'PENDING_VENDOR_SIGNATURE';
        if (agreement && agreement.status === expected) {
          const signer = role === 'PLATFORM' ? adminActor : vendorActor;
          const session = await agreements.createSigningSession(signer, agreement.id, role, evidence);
          await agreements.completeSigning(signer, session.id, { method: 'UPLOADED', expectedDocumentHash: session.expectedDocumentHash, consent: true }, makeFile(png, 'V2-SIG.png', 'image/png'), role, evidence);
          agreement = await agreements.detailForVendor(user.id, agreement.id);
        }
      }
    }
    await eligibility.assertCanSell(user.id);
    const vp = await db.vendorProfile.findUniqueOrThrow({ where: { userId: user.id } });
    // Store payment policy
    if ((await db.salesPaymentPolicyVersion.count({ where: { vendorId: vp.id } })) === 0) {
      await salesPolicies.updateVendorPaymentPolicy(user.id, {
        receiptDepositMinBps: 2000,
        partialCreditEnabled: true,
        partialMinUpfrontBps: 3000,
        partialMaxTermDays: 30,
        fullCreditEnabled: true,
        fullMaxTermDays: 15,
      });
    }
    // Primary warehouse & 3-region service area
    await db.vendorWarehouse.upsert({
      where: { vendorId_code: { vendorId: vp.id, code: 'MAIN' } },
      update: { name: `Kho chính ${vSpec.displayName}`, provinceCode: vSpec.provinceCode, district: vSpec.district, addressLine: vSpec.address },
      create: { vendorId: vp.id, code: 'MAIN', name: `Kho chính ${vSpec.displayName}`, provinceCode: vSpec.provinceCode, district: vSpec.district, addressLine: vSpec.address, isPrimary: true, isActive: true },
    });
    const ownRegion = provinceByCode.get(vSpec.provinceCode)?.regionCode ?? 'CENTRAL';
    for (const reg of mapping.regions) {
      await lockDb.query(
        `INSERT INTO vendor_service_areas (id, "vendorId", "regionCode", "provinceCode", "leadTimeDays", "isActive", "updatedAt")
         VALUES ($1, $2, $3, NULL, $4, true, NOW())
         ON CONFLICT ("vendorId", "regionCode", "provinceCode") DO NOTHING`,
        [randomUUID(), vp.id, reg.code, ownRegion === reg.code ? 1 : 3],
      );
    }
    // Backdate new vendor timestamps to match anchor timeline
    await lockDb.query(`UPDATE users SET "createdAt" = LEAST("createdAt", $1::timestamptz) WHERE id = $2`, [anchorAnchorIso, user.id]);
    await lockDb.query(`UPDATE vendor_profiles SET "createdAt" = LEAST("createdAt", $1::timestamptz + interval '1 day') WHERE id = $2`, [anchorAnchorIso, vp.id]);
    await lockDb.query(`UPDATE vendor_applications SET "createdAt" = LEAST("createdAt", $1::timestamptz + interval '2 days'), "approvedAt" = LEAST("approvedAt", $1::timestamptz + interval '3 days') WHERE "vendorId" = $2`, [anchorAnchorIso, vp.id]);
    await lockDb.query(`UPDATE vendor_agreements SET "createdAt" = LEAST("createdAt", $1::timestamptz + interval '4 days'), "effectiveFrom" = LEAST("effectiveFrom", $1::timestamptz + interval '4 days') WHERE "vendorId" = $2`, [anchorAnchorIso, vp.id]);
  }
  console.info(`Vendors ready: 25 (newly created: ${vendorsCreated})`);

  // =========================================================================
  // STEP 3C: ADD 20 NEW BUYERS (TOTAL 40) + MULTI-VENDOR CREDIT ACCOUNTS
  // =========================================================================
  let buyersCreated = 0;
  for (const bSpec of NEW_BUYERS) {
    const email = `buyer${bSpec.n}@pbl6.example`;
    let user = await db.user.findUnique({ where: { email } });
    if (!user) {
      user = await db.user.create({
        data: {
          email,
          passwordHash: adminUser.passwordHash,
          fullName: bSpec.name,
          phone: `09050000${String(bSpec.n).padStart(2, '0')}`,
          role: 'BUYER',
          accountStatus: 'ACTIVE',
          createdAt: new Date(anchorAnchorIso),
        },
      });
      buyersCreated++;
    }
    await db.buyerProfile.upsert({
      where: { userId: user.id },
      update: { companyName: bSpec.name },
      create: { userId: user.id, buyerType: bSpec.type, companyName: bSpec.name, taxCode: `03190000${String(bSpec.n).padStart(2, '0')}` },
    });
  }
  console.info(`Buyers ready: 40 (newly created: ${buyersCreated})`);

  // Helper: ensure credit account (NEVER touches buyer1 at Đồi Chè Bình Minh!)
  const allVendors = await db.vendorProfile.findMany({
    where: { approvalStatus: 'APPROVED' },
    include: { user: true, warehouses: { where: { isPrimary: true } } },
    orderBy: { user: { email: 'asc' } },
  });
  const allBuyers = await db.user.findMany({
    where: { role: 'BUYER', email: { endsWith: '@pbl6.example' } },
    orderBy: { email: 'asc' },
  });

  async function ensureCreditPair(buyer, vendor, limitVnd = 35000000) {
    // Preserve demo scenario: buyer1 must NOT have credit at Đồi Chè Bình Minh
    if (buyer.email === 'buyer1@pbl6.example' && (vendor.displayName || '').includes('Đồi Chè Bình Minh')) {
      return;
    }
    await db.buyerProfile.upsert({
      where: { userId: buyer.id },
      update: {},
      create: { userId: buyer.id, buyerType: 'BUSINESS', companyName: buyer.fullName },
    });
    const pair = { buyerId: buyer.id, vendorId: vendor.id };
    let acc = await db.creditAccount.findUnique({ where: { buyerId_vendorId: pair } });
    if (!acc) {
      const existingApp = await db.creditApplication.findFirst({ where: pair });
      const application =
        existingApp ??
        (await creditService.applyForCredit(buyer.id, {
          vendorId: vendor.id,
          requestedLimitVnd: limitVnd,
          purpose: 'Thu mua nông sản B2B định kỳ',
          verificationRef: buyer.email,
        }));
      await creditService.approveApplication(vendor.userId, application.id, {
        version: application.version,
        creditLimitVnd: limitVnd,
        minUpfrontBps: 3000,
        depositOnReceiptAllowed: true,
        minReceiptDepositBps: 2000,
        partialCreditAllowed: true,
        fullCreditAllowed: true,
        termDays: 15,
        effectiveFrom: anchorAnchorIso,
        overdueBlock: true,
        graceMinutes: 0,
      });
      acc = await db.creditAccount.findUniqueOrThrow({ where: { buyerId_vendorId: pair } });
    }
    if (acc.status === 'PENDING_ACCEPTANCE') {
      const pol = await db.creditPolicyVersion.findFirstOrThrow({
        where: { accountId: acc.id },
        orderBy: { versionNo: 'desc' },
      });
      await creditService.acceptPolicy(buyer.id, {
        vendorId: vendor.id,
        policyVersionId: pol.id,
        version: acc.version,
        accepted: true,
      });
    }
  }

  // Grant multi-vendor credit for buyers 21..40 (3 vendors each) and extra vendor for buyers 2..14
  for (let i = 0; i < allBuyers.length; i++) {
    const b = allBuyers[i];
    const num = Number(b.email.split('@')[0].replace(/\D/g, ''));
    if (num >= 21 && num <= 40) {
      for (let k = 0; k < 3; k++) {
        const v = allVendors[(num + k * 7) % allVendors.length];
        await ensureCreditPair(b, v, 40000000);
      }
    } else if (num >= 2 && num <= 14) {
      const extraVendor = allVendors[(num + 15) % allVendors.length];
      await ensureCreditPair(b, extraVendor, 30000000);
    }
  }
  console.info('Multi-vendor credit accounts ready');

  // =========================================================================
  // STEP 3D: LOCALIZE REMAINING 7 EXTERNAL IMAGES & ADD >=77 PUBLIC LISTINGS
  // =========================================================================
  mkdirSync(resolve(envInfo.privateStorageDir, 'catalog'), { recursive: true });

  // Build map of existing local image storageKeys by productName and categoryId
  const localImgByProductName = new Map();
  const localImgByCategoryId = new Map();
  const existingImgs = await db.productImage.findMany({
    include: { revision: { select: { name: true, categoryId: true } } },
  });
  for (const img of existingImgs) {
    if (!/^https?:\/\//.test(img.storageKey) && existsSync(resolve(envInfo.privateStorageDir, img.storageKey))) {
      if (!localImgByProductName.has(img.revision.name)) {
        localImgByProductName.set(img.revision.name, img);
      }
      if (!localImgByCategoryId.has(img.revision.categoryId)) {
        localImgByCategoryId.set(img.revision.categoryId, img);
      }
    }
  }

  // Try to fetch & cache any remaining external https images; fallback to same-product or same-category local image
  let localizedExternal = 0;
  for (const img of existingImgs) {
    if (!/^https?:\/\//.test(img.storageKey)) continue;
    let saved = null;
    try {
      const resp = await fetch(img.storageKey, { redirect: 'follow', signal: AbortSignal.timeout(8000) });
      const mime = resp.headers.get('content-type')?.split(';')[0]?.trim();
      if (resp.ok && mime && ['image/jpeg', 'image/png', 'image/webp'].includes(mime)) {
        const buf = Buffer.from(await resp.arrayBuffer());
        const hash = createHash('sha256').update(buf).digest('hex');
        const key = `catalog/${hash}`;
        writeFileSync(resolve(envInfo.privateStorageDir, key), buf);
        saved = { storageKey: key, mimeType: mime, sizeBytes: buf.length, sha256Hash: hash };
      }
    } catch {
      // Offline or rate-limited external host; use verified same-product/category local image
    }
    if (!saved) {
      const fallback = localImgByProductName.get(img.revision.name) || localImgByCategoryId.get(img.revision.categoryId);
      if (fallback) {
        saved = { storageKey: fallback.storageKey, mimeType: fallback.mimeType, sizeBytes: fallback.sizeBytes, sha256Hash: fallback.sha256Hash };
      }
    }
    if (saved) {
      await db.productImage.update({ where: { id: img.id }, data: saved });
      if (!localImgByProductName.has(img.revision.name)) {
        localImgByProductName.set(img.revision.name, { ...img, ...saved });
      }
      localizedExternal++;
    }
  }
  console.info(`Localized external product images: ${localizedExternal}`);

  // Load reference taxonomy maps
  const categories = await db.category.findMany();
  const catBySlug = new Map(categories.map((c) => [c.slug, c]));
  const commodities = await db.commodity.findMany();
  const cmdByCode = new Map(commodities.map((c) => [c.code, c]));
  const varieties = await db.commodityVariety.findMany();
  const varByCode = new Map(varieties.map((v) => [v.code, v]));
  const grades = await db.productGrade.findMany();
  const gradeByCode = new Map(grades.map((g) => [g.code, g]));

  // Find current public vendors per itemName and template revision per itemName
  const existingPublic = await db.product.findMany({
    where: { publishedRevisionId: { not: null }, visibility: 'ACTIVE' },
    include: { publishedRevision: { include: { images: true } } },
  });
  const vendorsByItemName = new Map();
  const templateByItemName = new Map();
  for (const p of existingPublic) {
    const rev = p.publishedRevision;
    if (!rev) continue;
    if (!vendorsByItemName.has(rev.name)) vendorsByItemName.set(rev.name, new Set());
    vendorsByItemName.get(rev.name).add(p.vendorId);
    if (!templateByItemName.has(rev.name)) templateByItemName.set(rev.name, rev);
  }
  // Fallback templates from any revision (if an item only had non-public)
  const allRevs = await db.productRevision.findMany({ include: { images: true } });
  for (const rev of allRevs) {
    if (!templateByItemName.has(rev.name)) templateByItemName.set(rev.name, rev);
  }

  let newProductsCreated = 0;
  let itemIdx = 0;
  for (const item of mapping.items) {
    itemIdx++;
    const currentVendors = vendorsByItemName.get(item.productName) ?? new Set();
    const deficit = Math.max(0, 3 - currentVendors.size);
    if (deficit === 0) continue;

    const tmpl = templateByItemName.get(item.productName);
    const cat = catBySlug.get(item.categorySlug);
    const cmd = cmdByCode.get(item.commodityCode);
    const varObj = item.varietyCode ? varByCode.get(item.varietyCode) : null;

    // Prefer vendors matching item's origin provinces, then new vendors 16..25, then others not yet selling this item
    const preferredOrder = [
      ...allVendors.filter((v) => !currentVendors.has(v.id) && item.originProvinces.includes(v.warehouses[0]?.provinceCode)),
      ...allVendors.filter((v) => !currentVendors.has(v.id) && Number(v.user.email.split('@')[0].replace(/\D/g, '')) >= 16),
      ...allVendors.filter((v) => !currentVendors.has(v.id)),
    ];
    const uniqueCandidates = [];
    const seenCand = new Set();
    for (const v of preferredOrder) {
      if (!seenCand.has(v.id)) {
        seenCand.add(v.id);
        uniqueCandidates.push(v);
      }
    }

    for (let k = 0; k < deficit && k < uniqueCandidates.length; k++) {
      const vendor = uniqueCandidates[k];
      const vCode = vendor.user.email.split('@')[0];
      const importKey = `pbl6-v2:${vCode}:${item.catalogItemCode}`;
      const existing = await db.product.findUnique({ where: { importKey } });
      if (existing) {
        currentVendors.add(vendor.id);
        continue;
      }

      const wh = vendor.warehouses[0] || null;
      const provCode = item.originProvinces[(k + itemIdx) % item.originProvinces.length] || wh?.provinceCode || 'LD';
      const provObj = provinceByCode.get(provCode);
      const basePrice = tmpl?.unitPriceVnd ?? 35000;
      const factor = k === 0 ? 0.96 + (itemIdx % 5) * 0.015 : 1.02 + (itemIdx % 4) * 0.018;
      const unitPriceVnd = Math.max(1000, Math.round((basePrice * factor) / 100) * 100);
      const gradeCode = item.defaultGradeCode === 'UNGRADED' ? 'UNGRADED' : k % 2 === 0 ? 'GRADE_1' : 'GRADE_2';
      const gradeObj = gradeByCode.get(gradeCode);
      const moq = Number(tmpl?.minimumOrderQuantity ?? (item.saleUnit === 'KG' ? 20 : 5));
      const hash = createHash('sha256').update(importKey).digest('hex').slice(0, 16);
      const slugBase = item.productName
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/đ/gi, 'd')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '');

      const approvedDate = new Date(Date.parse(anchorAnchorIso) + 7 * 86400 * 1000);
      const createdDate = new Date(Date.parse(anchorAnchorIso) + 5 * 86400 * 1000);
      const submittedDate = new Date(Date.parse(anchorAnchorIso) + 6 * 86400 * 1000);

      const createdProduct = await db.$transaction(async (tx) => {
        const p = await tx.product.create({
          data: {
            vendorId: vendor.id,
            sku: `KGV2-${hash.toUpperCase()}`,
            slug: `${slugBase}-${hash}`,
            visibility: 'ACTIVE',
            preorderEnabled: k === 1 && itemIdx % 11 === 0,
            preorderLeadDays: k === 1 && itemIdx % 11 === 0 ? 4 : null,
            importKey,
            catalogItemCode: item.catalogItemCode,
            createdAt: createdDate,
          },
        });
        const rev = await tx.productRevision.create({
          data: {
            productId: p.id,
            categoryId: cat.id,
            commodityId: cmd.id,
            varietyId: varObj?.id ?? null,
            gradeId: gradeObj?.id ?? null,
            originProvinceCode: provCode,
            warehouseId: wh?.id ?? null,
            catalogItemCode: item.catalogItemCode,
            processingForm: item.processingForm,
            packWeightKg: item.packWeightKg,
            revisionNumber: 1,
            status: 'APPROVED',
            name: item.productName,
            description: tmpl?.description || `${item.productName} nguồn cung sỉ trực tiếp từ ${provObj?.name || 'Việt Nam'}, kiểm soát quy cách và bảo quản tiêu chuẩn B2B.`,
            originProvince: provObj?.name || 'Lâm Đồng',
            originDistrict: wh?.district || null,
            variety: varObj?.name || tmpl?.variety || null,
            grade: gradeObj?.name || null,
            packagingDescription: tmpl?.packagingDescription || (item.saleUnit === 'KG' ? 'Đóng sọt / bao chuẩn 20kg' : 'Đóng kiện tiêu chuẩn vận chuyển'),
            storageCondition: tmpl?.storageCondition || 'Bảo quản nơi khô thoáng hoặc kho mát tiêu chuẩn',
            shelfLifeDays: tmpl?.shelfLifeDays ?? 14,
            saleUnit: item.saleUnit,
            unitPriceVnd,
            minimumOrderQuantity: moq,
            attributes: { developmentFixture: true, dataV2: true, illustrationStatus: 'ILLUSTRATION' },
            createdAt: createdDate,
            submittedAt: submittedDate,
            approvedAt: approvedDate,
          },
        });
        await tx.product.update({ where: { id: p.id }, data: { publishedRevisionId: rev.id } });
        await tx.productReview.create({
          data: {
            productId: p.id,
            revisionId: rev.id,
            adminUserId: adminUser.id,
            decision: 'APPROVE',
            reason: 'Duyệt mở rộng nguồn cung Data V2',
            createdAt: approvedDate,
          },
        });
        const imgSrc = localImgByProductName.get(item.productName) || localImgByCategoryId.get(cat.id);
        if (imgSrc) {
          await tx.productImage.create({
            data: {
              revisionId: rev.id,
              storageKey: imgSrc.storageKey,
              mimeType: imgSrc.mimeType,
              sizeBytes: imgSrc.sizeBytes,
              sha256Hash: imgSrc.sha256Hash,
              altText: item.productName,
              displayOrder: 0,
              isMain: true,
              createdAt: createdDate,
            },
          });
        }
        const initialStock = Math.max(moq * 35, item.saleUnit === 'KG' ? 1200 : 250);
        const inv = await tx.productInventory.create({
          data: { productId: p.id, onHandQuantity: initialStock, reservedQuantity: 0 },
        });
        await tx.inventoryAdjustment.create({
          data: {
            inventoryId: inv.id,
            actorUserId: vendor.userId,
            changeQuantity: initialStock,
            previousQuantity: 0,
            newQuantity: initialStock,
            reason: 'Initial stock Data V2',
            createdAt: approvedDate,
          },
        });
        await tx.productPriceHistory.create({
          data: {
            productId: p.id,
            revisionId: rev.id,
            unitPriceVnd,
            saleUnit: item.saleUnit,
            effectiveFrom: approvedDate,
            sourceType: 'DEMO_TRANSACTION',
            sourceRef: 'pbl6-v2-seed',
            reason: 'Giá niêm yết ban đầu Data V2',
            idempotencyKey: `v2-baseline-price:${rev.id}`,
          },
        });
        return p;
      });

      currentVendors.add(vendor.id);
      vendorsByItemName.set(item.productName, currentVendors);
      newProductsCreated++;
    }
  }
  console.info(`New public listings created: ${newProductsCreated}`);

  // Seed multi-point historical price evolution (6 snapshots over past 180 days per public product, preserving exact current price)
  const allPublicProducts = await db.product.findMany({
    where: { publishedRevisionId: { not: null }, visibility: 'ACTIVE' },
    include: { publishedRevision: true, inventory: true, vendor: { include: { user: true } } },
    orderBy: { id: 'asc' },
  });

  let priceSnapshotsAdded = 0;
  for (let pIdx = 0; pIdx < allPublicProducts.length; pIdx++) {
    const p = allPublicProducts[pIdx];
    const rev = p.publishedRevision;
    if (!rev) continue;
    const offsets = [165, 135, 105, 75, 45, 15];
    for (let s = 0; s < offsets.length; s++) {
      const idemp = `v2-hist-price:${p.id}:${offsets[s]}`;
      const wave = Math.sin((pIdx + s * 1.4) * 0.9) * 0.08 + ((s - 3) * 0.012);
      const histPrice = Math.max(1000, Math.round((rev.unitPriceVnd * (1 + wave)) / 100) * 100);
      const effFrom = new Date(Date.now() - offsets[s] * 86400 * 1000);
      const effTo = s < offsets.length - 1 ? new Date(Date.now() - offsets[s + 1] * 86400 * 1000) : new Date(Date.now() - 2 * 86400 * 1000);
      const res = await lockDb.query(
        `INSERT INTO product_price_history (id, "productId", "revisionId", "unitPriceVnd", "saleUnit", "effectiveFrom", "effectiveTo", "sourceType", "sourceRef", reason, "idempotencyKey")
         VALUES ($1, $2, $3, $4, $5::"SaleUnit", $6, $7, 'SIMULATED', 'pbl6-v2-price-evolution', 'Biến động giá mùa vụ tham chiếu', $8)
         ON CONFLICT ("idempotencyKey") DO NOTHING`,
        [randomUUID(), p.id, rev.id, histPrice, rev.saleUnit, effFrom, effTo, idemp],
      );
      priceSnapshotsAdded += res.rowCount;
    }
  }
  console.info(`Historical price evolution snapshots inserted: ${priceSnapshotsAdded}`);

  // =========================================================================
  // STEP 3E: SEED UP TO 1,000 PARENT ORDERS (RESUMABLE, REAL SERVICES)
  // =========================================================================
  const existingOrderCount = await db.parentOrder.count();
  const targetOrders = 1000;
  const ordersToCreate = Math.max(0, targetOrders - existingOrderCount);
  console.info(`Parent orders: current=${existingOrderCount}, target=${targetOrders}, toCreate=${ordersToCreate}`);

  // Active in-stock tradeable products grouped by vendor
  const tradeableProducts = allPublicProducts.filter(
    (p) => p.publishedRevision && p.inventory && Number(p.inventory.onHandQuantity) - Number(p.inventory.reservedQuantity) >= Number(p.publishedRevision.minimumOrderQuantity),
  );
  const productsByVendorId = new Map();
  for (const p of tradeableProducts) {
    if (!productsByVendorId.has(p.vendorId)) productsByVendorId.set(p.vendorId, []);
    productsByVendorId.get(p.vendorId).push(p);
  }

  // Credit account lookup by buyerId
  const activeCredits = await db.creditAccount.findMany({ where: { status: 'ACTIVE' } });
  const creditVendorsByBuyer = new Map();
  for (const ca of activeCredits) {
    if (!creditVendorsByBuyer.has(ca.buyerId)) creditVendorsByBuyer.set(ca.buyerId, []);
    creditVendorsByBuyer.get(ca.buyerId).push(ca.vendorId);
  }

  // Build deterministic regional schedule for the exact `ordersToCreate` slots: 30% NORTH, 40% CENTRAL, 30% SOUTH
  const northTarget = Math.round(ordersToCreate * 0.3);
  const centralTarget = Math.round(ordersToCreate * 0.4);
  const southTarget = ordersToCreate - northTarget - centralTarget;
  const regionPool = [
    ...Array(northTarget).fill('NORTH'),
    ...Array(centralTarget).fill('CENTRAL'),
    ...Array(southTarget).fill('SOUTH'),
  ];
  // Deterministic shuffle
  for (let i = regionPool.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [regionPool[i], regionPool[j]] = [regionPool[j], regionPool[i]];
  }

  // Ensure enough stock helper
  async function ensureStock(product, neededQty) {
    const inv = await db.productInventory.findUniqueOrThrow({ where: { productId: product.id } });
    const avail = Number(inv.onHandQuantity) - Number(inv.reservedQuantity);
    if (avail < neededQty + 50) {
      const topUp = Math.ceil(neededQty * 8 + 500);
      await productsService.adjustInventory(product.vendor.userId, product.id, {
        changeQuantity: topUp,
        reason: 'Nhập bổ sung kho phục vụ đơn sỉ Data V2',
      });
    }
  }

  // Shift a single completed V2 order back cleanly by daysBack
  async function shiftV2OrderBack(parentOrderId, daysBack) {
    if (daysBack <= 0) return;
    const { rows } = await lockDb.query(
      `SELECT po.id AS parent, po."checkoutQuoteId" AS quote, pay.id AS payment
       FROM parent_orders po LEFT JOIN payments pay ON pay."parentOrderId" = po.id WHERE po.id = $1`,
      [parentOrderId],
    );
    const row = rows[0];
    if (!row) return;
    const interval = `${daysBack} days`;
    await lockDb.query(`UPDATE checkout_quotes SET "createdAt"="createdAt"-$2::interval, "expiresAt"="expiresAt"-$2::interval, "consumedAt"="consumedAt"-$2::interval WHERE id=$1`, [row.quote, interval]);
    await lockDb.query(`UPDATE parent_orders SET "createdAt"="createdAt"-$2::interval, "updatedAt"="updatedAt"-$2::interval, "paymentExpiresAt"="paymentExpiresAt"-$2::interval WHERE id=$1`, [row.parent, interval]);
    await lockDb.query(`UPDATE vendor_orders SET "createdAt"="createdAt"-$2::interval, "updatedAt"="updatedAt"-$2::interval, "confirmedAt"="confirmedAt"-$2::interval, "shippedAt"="shippedAt"-$2::interval, "deliveredAt"="deliveredAt"-$2::interval, "acceptedAt"="acceptedAt"-$2::interval WHERE "parentOrderId"=$1`, [row.parent, interval]);
    await lockDb.query(`UPDATE order_status_history SET "createdAt"="createdAt"-$2::interval WHERE "parentOrderId"=$1`, [row.parent, interval]);
    await lockDb.query(`UPDATE order_idempotency_records SET "createdAt"="createdAt"-$2::interval WHERE "parentOrderId"=$1`, [row.parent, interval]);
    if (row.payment) {
      await lockDb.query(`UPDATE payments SET "createdAt"="createdAt"-$2::interval, "updatedAt"="updatedAt"-$2::interval, "paidAt"="paidAt"-$2::interval WHERE id=$1`, [row.payment, interval]);
      await lockDb.query(`UPDATE payment_attempts SET "createdAt"="createdAt"-$2::interval, "updatedAt"="updatedAt"-$2::interval, "expiresAt"="expiresAt"-$2::interval, "completedAt"="completedAt"-$2::interval WHERE "paymentId"=$1`, [row.payment, interval]);
      await lockDb.query(`UPDATE payment_allocations SET "createdAt"="createdAt"-$2::interval WHERE "paymentId"=$1`, [row.payment, interval]);
      await lockDb.query(`UPDATE payment_transactions SET "recordedAt"="recordedAt"-$2::interval, "occurredAt"="occurredAt"-$2::interval WHERE "paymentId"=$1`, [row.payment, interval]);
    }
    await lockDb.query(`UPDATE collection_lots SET "createdAt"="createdAt"-$2::interval, "updatedAt"="updatedAt"-$2::interval, "receivedAt"="receivedAt"-$2::interval WHERE "vendorOrderId" IN (SELECT id FROM vendor_orders WHERE "parentOrderId"=$1)`, [row.parent, interval]);
    await lockDb.query(`UPDATE payables SET "createdAt"="createdAt"-$2::interval, "updatedAt"="updatedAt"-$2::interval, "recognizedAt"="recognizedAt"-$2::interval, "eligibleAt"="eligibleAt"-$2::interval, "dueAt"="dueAt"-$2::interval WHERE "vendorOrderId" IN (SELECT id FROM vendor_orders WHERE "parentOrderId"=$1)`, [row.parent, interval]);
    await lockDb.query(`UPDATE receivables SET "createdAt"="createdAt"-$2::interval, "updatedAt"="updatedAt"-$2::interval, "recognizedAt"="recognizedAt"-$2::interval, "dueAt"="dueAt"-$2::interval, "originalDueAt"="originalDueAt"-$2::interval WHERE "vendorOrderId" IN (SELECT id FROM vendor_orders WHERE "parentOrderId"=$1)`, [row.parent, interval]);
  }

  let v2OrdersCreated = 0;
  let v2MultiItemCount = 0;
  let v2MultiVendorCount = 0;
  let v2AboveMoqItems = 0;
  let v2TotalItems = 0;
  let v2CreditCollections = 0;
  let v2Refunds = 0;

  // Pick buyers safely (prefer buyers 2..40, keep buyer1's active browser cart untouched!)
  const seedBuyers = allBuyers.filter((b) => b.email !== 'buyer1@pbl6.example');
  const vendorIdsWithProducts = Array.from(productsByVendorId.keys());

  for (let idx = 0; idx < ordersToCreate; idx++) {
    const orderNum = idx + 1;
    const idempotencyKey = `pbl6-v2-order-${orderNum}`;
    const region = regionPool[idx];
    const delivery = pick(DELIVERY_BY_REGION[region]);

    // Choose scenario distribution:
    // ~24% credit/deposit orders (buyers with credit accounts), ~76% FULL_PAYMENT
    const wantCredit = idx % 100 < 24;
    const wantMultiVendor = !wantCredit && idx % 100 < 54; // ~30% multi-vendor overall
    const wantMultiItem = wantMultiVendor || idx % 100 < 62; // ~62% multi-item overall
    const wantInProgress = idx >= ordersToCreate - 25 && idx < ordersToCreate - 10;
    const wantCancelledRefund = idx >= ordersToCreate - 10;

    // Pick buyer (credit-enabled buyer if wantCredit)
    let buyer = seedBuyers[idx % seedBuyers.length];
    let selectedVendorIds = [];
    let chosenPaymentMode = 'FULL_PAYMENT';

    if (wantCredit) {
      const creditEligibleBuyers = seedBuyers.filter((b) => (creditVendorsByBuyer.get(b.id) ?? []).some((vid) => productsByVendorId.has(vid)));
      if (creditEligibleBuyers.length > 0) {
        buyer = creditEligibleBuyers[idx % creditEligibleBuyers.length];
        const vIds = (creditVendorsByBuyer.get(buyer.id) ?? []).filter((vid) => productsByVendorId.has(vid));
        selectedVendorIds = [vIds[idx % vIds.length]];
        const mod = idx % 3;
        chosenPaymentMode = mod === 0 ? 'PARTIAL_CREDIT' : mod === 1 ? 'DEPOSIT_ON_RECEIPT' : 'FULL_CREDIT';
      }
    }

    if (selectedVendorIds.length === 0) {
      const v1 = vendorIdsWithProducts[(idx * 3) % vendorIdsWithProducts.length];
      selectedVendorIds = [v1];
      if (wantMultiVendor && vendorIdsWithProducts.length > 1) {
        const v2 = vendorIdsWithProducts[(idx * 3 + 5) % vendorIdsWithProducts.length];
        if (v2 !== v1) selectedVendorIds.push(v2);
      }
    }

    // Check idempotency across ALL buyers first
    const alreadyExists = await db.orderIdempotencyRecord.findFirst({ where: { idempotencyKey } });
    if (alreadyExists) continue;

    // Select 1..3 products
    const chosenLines = [];
    const usedProductIds = new Set();
    for (let vIdx = 0; vIdx < selectedVendorIds.length; vIdx++) {
      const vid = selectedVendorIds[vIdx];
      const vProds = productsByVendorId.get(vid) ?? [];
      if (vProds.length === 0) continue;
      const linesFromVendor = selectedVendorIds.length === 1 && wantMultiItem ? Math.min(vProds.length, randInt(2, 3)) : 1;
      for (let l = 0; l < linesFromVendor; l++) {
        const prod = vProds[(idx + l * 3 + vIdx) % vProds.length];
        if (usedProductIds.has(prod.id)) continue;
        usedProductIds.add(prod.id);
        const moq = Number(prod.publishedRevision.minimumOrderQuantity);
        // 86% strictly above MOQ (1.5x .. 4x MOQ, capped so credit orders fit neatly within credit limit!)
        const aboveMoq = rand() < 0.86;
        let qty = moq;
        if (aboveMoq) {
          const mult = wantCredit ? (1.25 + rand() * 1.1) : (1.5 + rand() * 3.5);
          qty = Math.max(moq + 1, Math.round(moq * mult));
        }
        // Cap line value for credit orders to <= 2.4M VND while keeping above-MOQ when chosen
        if (wantCredit) {
          const maxQtyByBudget = Math.floor(2400000 / Math.max(1, prod.publishedRevision.unitPriceVnd));
          if (maxQtyByBudget > moq) {
            qty = Math.min(qty, maxQtyByBudget);
          } else if (aboveMoq) {
            qty = moq + 1;
          } else {
            qty = moq;
          }
        }
        chosenLines.push({ product: prod, quantity: qty, aboveMoq: qty > moq });
      }
    }
    if (chosenLines.length === 0) continue;

    try {
      // Replenish stock before adding to cart
      for (const line of chosenLines) {
        await ensureStock(line.product, line.quantity);
      }

      // Add lines to buyer's cart without deleting any pre-existing unrelated cart items
      const basket = await cartService.getOrCreateCart(buyer.id);
      const cartItemIds = [];
      for (const line of chosenLines) {
        const existingItem = await db.cartItem.findFirst({ where: { cartId: basket.id, productId: line.product.id } });
        if (existingItem) {
          await cartService.updateCartItem(buyer.id, existingItem.id, { quantity: line.quantity });
          cartItemIds.push(existingItem.id);
        } else {
          await cartService.addToCart(buyer.id, { productId: line.product.id, quantity: line.quantity });
          const created = await db.cartItem.findFirstOrThrow({ where: { cartId: basket.id, productId: line.product.id } });
          cartItemIds.push(created.id);
        }
      }

      const preview = await checkoutService.preview(buyer.id, {
        cartItemIds,
        deliveryAddress: {
          recipientName: buyer.fullName,
          recipientPhone: buyer.phone || '0905000001',
          province: delivery.province,
          ward: delivery.ward,
          addressLine: delivery.addressLine,
        },
      });
      const quote = preview.quotes[0];
      if (!quote) continue;

      const options = await debtCheckout.getPaymentOptions(buyer.id, quote.id);
      let effectiveMode = chosenPaymentMode;
      const vendorSelections = options.vendorGroups.map((group) => {
        let opt = group.options.find((o) => o.mode === effectiveMode && o.eligible);
        if (!opt) {
          effectiveMode = 'FULL_PAYMENT';
          opt = group.options.find((o) => o.mode === 'FULL_PAYMENT' && o.eligible);
        }
        return {
          vendorGroupId: group.vendorGroupId,
          paymentMode: opt.mode,
          upfrontBps: opt.defaultUpfrontBps,
          policyVersionId: opt.policyVersionId ?? undefined,
          policyFingerprint: opt.policyFingerprint,
        };
      });

      let order = await ordersService.createOrder(buyer.id, idempotencyKey, {
        checkoutQuoteId: quote.id,
        vendorSelections,
      });

      // Pay upfront if required
      if (['PENDING_PAYMENT', 'READY_FOR_PAYMENT'].includes(order.status)) {
        const actor = actorFromUser(buyer);
        const pay = await paymentsService.initiatePayment(buyer.id, order.id, `pbl6-v2-pay-${orderNum}`, actor);
        await mockSim.resolveAttempt(pay.attemptId, 'SUCCESS', buyer, actor);
        order = await ordersService.getBuyerOrderDetail(buyer.id, order.id);
      }

      // Lifecycle progression
      const vendorUserByVendorId = new Map(allVendors.map((v) => [v.id, v.userId]));
      if (wantCancelledRefund) {
        // Cancel or refund completed/paid order
        if (['PAID', 'SUCCEEDED'].includes(order.paymentStatus) && order.vendorOrders.length === 1) {
          const payment = await db.payment.findUnique({ where: { parentOrderId: order.id } });
          if (payment && Number(payment.amountVnd) > 20000) {
            const refKey = `pbl6-v2-refund-${orderNum}`;
            const existsRef = await db.paymentRefund.findUnique({ where: { refundReference: refKey } });
            if (!existsRef) {
              const adminAct = actorFromUser(adminUser);
              const refund = await refundService.createApprovedRefund({
                paymentId: payment.id,
                refundReference: refKey,
                amountVnd: Math.min(25000, Math.floor(Number(payment.amountVnd) * 0.2)),
                reason: 'Hoàn trả chênh lệch nghiệm thu Data V2',
                approvedByUserId: adminUser.id,
                actor: adminAct,
              });
              await refundService.executeRefund(refund.id, adminAct, { simulatedOutcome: 'SUCCESS' });
              v2Refunds++;
            }
          }
        }
      } else if (wantInProgress) {
        // Leave in PREPARING / READY_TO_SHIP / SHIPPED for active dashboard demos
        for (const sub of order.vendorOrders) {
          const vUserId = vendorUserByVendorId.get(sub.vendorId);
          if (!vUserId) continue;
          let cur = sub;
          if (['PAID', 'FINANCIAL_AUTHORIZED'].includes(cur.status)) cur = await vendorOrdersService.prepareOrder(vUserId, cur.id);
          if (idx % 3 !== 0 && cur.status === 'PREPARING') cur = await vendorOrdersService.readyToShip(vUserId, cur.id);
          if (idx % 3 === 2 && cur.status === 'READY_TO_SHIP') cur = await vendorOrdersService.shipOrder(vUserId, cur.id, `KGV2-${cur.orderNumber}`);
        }
      } else {
        // Complete full fulfillment & acceptance
        for (const sub of order.vendorOrders) {
          const vUserId = vendorUserByVendorId.get(sub.vendorId);
          if (!vUserId) continue;
          let cur = sub;
          if (['PAID', 'FINANCIAL_AUTHORIZED'].includes(cur.status)) cur = await vendorOrdersService.prepareOrder(vUserId, cur.id);
          if (cur.status === 'PREPARING') cur = await vendorOrdersService.readyToShip(vUserId, cur.id);
          if (cur.status === 'READY_TO_SHIP') cur = await vendorOrdersService.shipOrder(vUserId, cur.id, `KGV2-${cur.orderNumber}`);
          if (cur.status === 'SHIPPED') cur = await vendorOrdersService.markDelivered(vUserId, cur.id);
          if (cur.status === 'DELIVERED') await vendorOrdersService.acceptDelivery(buyer.id, cur.id, {});
        }

        // Collect/settle most credit receivables (so credit limits recycle cleanly + leave some open & overdue for demo)
        if (effectiveMode !== 'FULL_PAYMENT') {
          const ars = await db.receivable.findMany({ where: { vendorOrder: { parentOrderId: order.id } } });
          for (const ar of ars) {
            if (ar.outstandingAmountVnd <= 0n) continue;
            const settleBucket = idx % 5; // 0,1,2 -> full settle; 3 -> partial settle; 4 -> keep open
            if (settleBucket <= 3) {
              const payAmt = settleBucket <= 2 ? Number(ar.outstandingAmountVnd) : Math.max(1000, Math.floor(Number(ar.outstandingAmountVnd) * 0.5));
              const dp = await debtCollection.createDebtPayment(buyer.id, `pbl6-v2-collect-${ar.id}`, {
                vendorId: ar.creditorVendorId,
                purpose: ar.paymentMode === 'DEPOSIT_ON_RECEIPT' ? 'RECEIPT_BALANCE' : 'DEBT_COLLECTION',
                strategy: 'SELECTED',
                amountVnd: payAmt,
                receivableIds: [ar.id],
                provider: 'MOCK',
              });
              await debtCollection.resolveDebtPayment(dp.id, 'SUCCEEDED');
              v2CreditCollections++;
            }
          }
        }

        // Spread completed orders realistically over past 1..175 days (strictly after anchor+7d = 203 days ago)
        const daysBack = 1 + ((idx * 19 + randInt(0, 7)) % 175);
        // For ~15% of open credit orders, shifting back >15 days naturally creates authentic overdue receivables!
        const safeDaysBack = effectiveMode === 'FULL_PAYMENT' ? daysBack : (idx % 7 === 0 ? randInt(18, 35) : randInt(1, 10));
        await shiftV2OrderBack(order.id, safeDaysBack);
      }

      v2OrdersCreated++;
      if (chosenLines.length > 1) v2MultiItemCount++;
      if (selectedVendorIds.length > 1) v2MultiVendorCount++;
      v2TotalItems += chosenLines.length;
      v2AboveMoqItems += chosenLines.filter((l) => l.aboveMoq).length;

      if (v2OrdersCreated % 50 === 0) {
        console.info(`V2 Orders progress: ${v2OrdersCreated}/${ordersToCreate} (total=${existingOrderCount + v2OrdersCreated})`);
      }
    } catch (err) {
      // Log non-fatal slot error and continue to next slot cleanly
      console.warn(`Order slot ${orderNum} skipped (${err instanceof Error ? err.message : String(err)})`);
    }
  }

  // If any slot was skipped and total < 1000, top up with clean FULL_PAYMENT multi-item orders so exact target 1,000 is hit
  let finalParentOrders = await db.parentOrder.count();
  let topUpSeq = 1;
  while (finalParentOrders < targetOrders && topUpSeq <= 150) {
    const idempotencyKey = `pbl6-v2-topup-${topUpSeq}`;
    topUpSeq++;
    if (await db.orderIdempotencyRecord.findFirst({ where: { idempotencyKey } })) continue;
    const buyer = seedBuyers[topUpSeq % seedBuyers.length];
    const region = topUpSeq % 3 === 0 ? 'NORTH' : topUpSeq % 3 === 1 ? 'CENTRAL' : 'SOUTH';
    const delivery = pick(DELIVERY_BY_REGION[region]);
    const v1 = vendorIdsWithProducts[topUpSeq % vendorIdsWithProducts.length];
    const v2 = vendorIdsWithProducts[(topUpSeq + 4) % vendorIdsWithProducts.length];
    const p1 = (productsByVendorId.get(v1) ?? [])[topUpSeq % (productsByVendorId.get(v1)?.length || 1)];
    const p2 = (productsByVendorId.get(v2) ?? [])[(topUpSeq + 1) % (productsByVendorId.get(v2)?.length || 1)];
    if (!p1 || !p2 || p1.id === p2.id) continue;
    try {
      const q1 = Math.max(Number(p1.publishedRevision.minimumOrderQuantity) + 2, Math.round(Number(p1.publishedRevision.minimumOrderQuantity) * 2));
      const q2 = Math.max(Number(p2.publishedRevision.minimumOrderQuantity) + 2, Math.round(Number(p2.publishedRevision.minimumOrderQuantity) * 2));
      await ensureStock(p1, q1);
      await ensureStock(p2, q2);
      const basket = await cartService.getOrCreateCart(buyer.id);
      const cIds = [];
      for (const [p, q] of [[p1, q1], [p2, q2]]) {
        const ex = await db.cartItem.findFirst({ where: { cartId: basket.id, productId: p.id } });
        if (ex) { await cartService.updateCartItem(buyer.id, ex.id, { quantity: q }); cIds.push(ex.id); }
        else { await cartService.addToCart(buyer.id, { productId: p.id, quantity: q }); cIds.push((await db.cartItem.findFirstOrThrow({ where: { cartId: basket.id, productId: p.id } })).id); }
      }
      const prev = await checkoutService.preview(buyer.id, {
        cartItemIds: cIds,
        deliveryAddress: { recipientName: buyer.fullName, recipientPhone: buyer.phone || '0905000001', province: delivery.province, ward: delivery.ward, addressLine: delivery.addressLine },
      });
      const quote = prev.quotes[0];
      const opts = await debtCheckout.getPaymentOptions(buyer.id, quote.id);
      const sels = opts.vendorGroups.map((g) => {
        const o = g.options.find((x) => x.mode === 'FULL_PAYMENT' && x.eligible);
        return { vendorGroupId: g.vendorGroupId, paymentMode: 'FULL_PAYMENT', upfrontBps: o.defaultUpfrontBps, policyVersionId: o.policyVersionId ?? undefined, policyFingerprint: o.policyFingerprint };
      });
      let ord = await ordersService.createOrder(buyer.id, idempotencyKey, { checkoutQuoteId: quote.id, vendorSelections: sels });
      const act = actorFromUser(buyer);
      const pay = await paymentsService.initiatePayment(buyer.id, ord.id, `pbl6-v2-topup-pay-${topUpSeq}`, act);
      await mockSim.resolveAttempt(pay.attemptId, 'SUCCESS', buyer, act);
      ord = await ordersService.getBuyerOrderDetail(buyer.id, ord.id);
      const vendorUserByVendorId = new Map(allVendors.map((v) => [v.id, v.userId]));
      for (const sub of ord.vendorOrders) {
        const vu = vendorUserByVendorId.get(sub.vendorId);
        let cur = await vendorOrdersService.prepareOrder(vu, sub.id);
        cur = await vendorOrdersService.readyToShip(vu, cur.id);
        cur = await vendorOrdersService.shipOrder(vu, cur.id, `KGV2-${cur.orderNumber}`);
        cur = await vendorOrdersService.markDelivered(vu, cur.id);
        await vendorOrdersService.acceptDelivery(buyer.id, cur.id, {});
      }
      await shiftV2OrderBack(ord.id, 1 + (topUpSeq * 11) % 160);
      finalParentOrders++;
      v2OrdersCreated++;
      v2MultiItemCount++;
      if (v1 !== v2) v2MultiVendorCount++;
      v2TotalItems += 2;
      v2AboveMoqItems += 2;
    } catch {
      // retry next combo
    }
  }

  // Recompute weekly_market_statistics from DEMO_TRANSACTION data in DB (VN timezone Monday, strict province->region mapping, excluding UNMAPPED)
  await lockDb.query(`DELETE FROM weekly_market_statistics WHERE "sourceType" = 'DEMO_TRANSACTION'`);
  await lockDb.query(`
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

  const summary = {
    seededAt: new Date().toISOString(),
    environment: safeSummary(envInfo),
    vendorsCreated,
    buyersCreated,
    localizedExternalImages: localizedExternal,
    newProductsCreated,
    priceSnapshotsAdded,
    v2OrdersCreated,
    v2MultiItemCount,
    v2MultiVendorCount,
    v2TotalItems,
    v2AboveMoqItems,
    v2CreditCollections,
    v2Refunds,
    finalParentOrders: await db.parentOrder.count(),
    finalPublicProducts: await db.product.count({ where: { publishedRevisionId: { not: null }, visibility: 'ACTIVE' } }),
    finalVendors: await db.user.count({ where: { role: 'VENDOR' } }),
    finalBuyers: await db.user.count({ where: { role: 'BUYER' } }),
  };

  await lockDb.query(
    `UPDATE data_import_runs SET status = 'SUCCEEDED', "finishedAt" = NOW(), summary = $1::jsonb WHERE id = $2`,
    [JSON.stringify(summary), runId],
  );
  const reportPath = writeJsonReport(envInfo, 'seed-latest.json', summary);
  console.info(JSON.stringify({ reportPath, ...summary }, null, 2));
} catch (err) {
  await lockDb
    .query(
      `UPDATE data_import_runs SET status = 'FAILED', "finishedAt" = NOW(), "errorMessage" = $1 WHERE id = $2`,
      [err instanceof Error ? err.message : String(err), runId],
    )
    .catch(() => {});
  throw err;
} finally {
  if (app) await app.close();
  await releaseV2Lock(lockDb);
  await lockDb.end();
}
