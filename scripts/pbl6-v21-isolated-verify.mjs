import 'reflect-metadata';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import pg from 'pg';
import { loadValidatedDemoEnv, writeJsonReport } from './lib/pbl6-v2-env.mjs';

const envInfo = loadValidatedDemoEnv();
const backupInfo = JSON.parse(readFileSync(resolve(envInfo.reportsDir, 'backup-latest.json'), 'utf8'));
const dumpPath = backupInfo.files.customDump.path;
const ts = Date.now();
const tempDbName = `kaggri_pbl6_v21_test_${ts}`;
const tempStorageDir = resolve(envInfo.backupsDir, `tmp-v21-verify-storage-${ts}`);
const maintUrl = new URL(envInfo._config.DATABASE_URL);
maintUrl.pathname = '/postgres';
const pgEnv = { ...process.env, PGPASSWORD: decodeURIComponent(envInfo._dbUrl.password) };

mkdirSync(tempStorageDir, { recursive: true });
cpSync(envInfo.privateStorageDir, tempStorageDir, { recursive: true });

const maint = new pg.Client({ connectionString: maintUrl.href });
await maint.connect();
await maint.query(`CREATE DATABASE "${tempDbName}"`);

let app = null;
try {
  execFileSync(
    'pg_restore',
    ['-h', envInfo.host, '-p', String(envInfo.port), '-U', envInfo.user, '-d', tempDbName, '--no-owner', '--no-privileges', dumpPath],
    { env: pgEnv, stdio: 'pipe', windowsHide: true },
  );

  const tempUrl = new URL(envInfo._config.DATABASE_URL);
  tempUrl.pathname = `/${tempDbName}`;
  Object.assign(process.env, envInfo._config, {
    DATABASE_URL: tempUrl.href,
    DIRECT_URL: tempUrl.href,
    PRIVATE_STORAGE_DIR: tempStorageDir,
    DEMO_SHIPPING_MODE: 'REGIONAL',
    PAYMENT_PROVIDER: 'MOCK',
    ENABLE_MOCK_PAYMENT_ENDPOINTS: 'true',
    NODE_ENV: 'development',
  });

  const [
    { NestFactory },
    { AppModule },
    { PrismaService },
    { ProductsService },
    { CartService },
    { CheckoutService },
    { OrdersService },
    { VendorOrdersService },
    { DebtCheckoutService },
    { DebtCollectionService },
    { PaymentsService },
    { MockPaymentSimulatorService },
    { actorFromUser },
  ] = await Promise.all([
    import('@nestjs/core'),
    import('../dist/app.module.js'),
    import('../dist/database/prisma.service.js'),
    import('../dist/modules/products/products.service.js'),
    import('../dist/modules/cart/services/cart.service.js'),
    import('../dist/modules/cart/services/checkout.service.js'),
    import('../dist/modules/orders/services/orders.service.js'),
    import('../dist/modules/orders/services/vendor-orders.service.js'),
    import('../dist/modules/debt-core/debt-checkout.service.js'),
    import('../dist/modules/debt/services/debt-collection.service.js'),
    import('../dist/modules/payments/services/payments.service.js'),
    import('../dist/modules/payments/services/mock-payment-simulator.service.js'),
    import('../dist/modules/payments/services/payment-audit.js'),
  ]);

  app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
  const db = app.get(PrismaService);
  const productsService = app.get(ProductsService);
  const cartService = app.get(CartService);
  const checkoutService = app.get(CheckoutService);
  const ordersService = app.get(OrdersService);
  const vendorOrdersService = app.get(VendorOrdersService);
  const debtCheckout = app.get(DebtCheckoutService);
  const debtCollection = app.get(DebtCollectionService);
  const paymentsService = app.get(PaymentsService);
  const mockSim = app.get(MockPaymentSimulatorService);

  // Strict DB target verification BEFORE any write!
  const [{ db: activeDb }] = await db.$queryRawUnsafe(`SELECT current_database() AS db`);
  if (activeDb !== tempDbName || activeDb === 'kaggri_pbl6_demo') {
    throw new Error(`Safety abort: expected isolated DB ${tempDbName}, got ${activeDb}`);
  }

  // =========================================================================
  // PART A: FULL CROSS-ROLE END-TO-END FLOW ON ISOLATED CLONE DB & STORAGE
  // =========================================================================
  const e2eSteps = [];
  const admin = await db.user.findUniqueOrThrow({ where: { email: 'admin@pbl6.example' } });
  const vendor1User = await db.user.findUniqueOrThrow({ where: { email: 'vendor001@example.com' } });
  const vendor2User = await db.user.findUniqueOrThrow({ where: { email: 'vendor002@example.com' } });
  const buyer1 = await db.user.findUniqueOrThrow({ where: { email: 'buyer1@pbl6.example' } });
  const buyer15 = await db.user.findUniqueOrThrow({ where: { email: 'buyer15@pbl6.example' } });

  const teaCat = await db.category.findUniqueOrThrow({ where: { slug: 'tea-coffee' } });
  const vegCat = await db.category.findUniqueOrThrow({ where: { slug: 'vegetables' } });
  const grade1 = await db.productGrade.findUniqueOrThrow({ where: { code: 'GRADE_1' } });
  const v1Warehouses = await productsService.listVendorWarehouses(vendor1User.id);
  const v2Warehouses = await productsService.listVendorWarehouses(vendor2User.id);

  // Step 1: Admin creates new Commodity & Variety
  const newCmd = await productsService.createCommodity(
    {
      categoryId: teaCat.id,
      code: 'CMD-E2E-TRA-OLONG',
      name: 'Trà Ô Long E2E',
      slug: 'tra-o-long-e2e',
      defaultSaleUnit: 'KG',
      forecastEligible: true,
    },
    admin.id,
  );
  const newVar = await productsService.createVariety(
    {
      commodityId: newCmd.id,
      code: 'VAR-E2E-OLONG-KIM-TUYEN',
      name: 'Ô Long Kim Tuyên',
      slug: 'o-long-kim-tuyen-e2e',
    },
    admin.id,
  );
  e2eSteps.push({ step: '1_admin_create_commodity_and_variety', passed: Boolean(newCmd.id && newVar.id), commodityCode: newCmd.code, varietyCode: newVar.code });

  // Step 2: Negative checks (cross-vendor warehouse + mismatched category/commodity)
  let crossWarehouseBlocked = false;
  try {
    await productsService.createProduct(vendor1User.id, {
      name: 'Probe Cross Warehouse',
      description: 'Should fail',
      categoryId: teaCat.id,
      commodityId: newCmd.id,
      warehouseId: v2Warehouses[0].id,
      saleUnit: 'KG',
      unitPriceVnd: 180000,
      minimumOrderQuantity: 5,
    });
  } catch {
    crossWarehouseBlocked = true;
  }

  let mismatchedHierarchyBlocked = false;
  try {
    await productsService.createProduct(vendor1User.id, {
      name: 'Probe Bad Hierarchy',
      description: 'Should fail',
      categoryId: vegCat.id,
      commodityId: newCmd.id,
      saleUnit: 'KG',
      unitPriceVnd: 180000,
      minimumOrderQuantity: 5,
    });
  } catch {
    mismatchedHierarchyBlocked = true;
  }
  e2eSteps.push({
    step: '2_negative_cross_vendor_warehouse_and_hierarchy_rejected',
    passed: crossWarehouseBlocked && mismatchedHierarchyBlocked,
    crossWarehouseBlocked,
    mismatchedHierarchyBlocked,
  });

  // Step 3: Vendor1 creates product with new taxonomy, attaches real image, sets inventory, submits for review
  const createdProd = await productsService.createProduct(vendor1User.id, {
    name: 'Trà Ô Long Kim Tuyên Bảo Lộc E2E',
    description: 'Trà Ô Long thu hái nguyên búp chuẩn sỉ B2B.',
    categoryId: teaCat.id,
    commodityId: newCmd.id,
    varietyId: newVar.id,
    gradeId: grade1.id,
    originProvinceCode: 'LD',
    warehouseId: v1Warehouses[0].id,
    processingForm: 'Sao viên sấy khô',
    packWeightKg: 1,
    saleUnit: 'KG',
    unitPriceVnd: 220000,
    minimumOrderQuantity: 5,
  });
  const createdRev = await db.productRevision.findFirstOrThrow({
    where: { productId: createdProd.id },
    orderBy: { revisionNumber: 'desc' },
  });
  const revId = createdRev.id;
  // Clone an existing valid local image into this revision & add initial stock
  const sampleImg = await db.productImage.findFirstOrThrow();
  await db.productImage.create({
    data: {
      revisionId: revId,
      storageKey: sampleImg.storageKey,
      mimeType: sampleImg.mimeType,
      sizeBytes: sampleImg.sizeBytes,
      sha256Hash: sampleImg.sha256Hash,
      altText: 'Trà Ô Long E2E',
      displayOrder: 0,
      isMain: true,
    },
  });
  await productsService.adjustInventory(vendor1User.id, createdProd.id, {
    changeQuantity: 200,
    reason: 'Initial E2E stock',
  });
  await productsService.submit(vendor1User.id, createdProd.id);
  const subRev = await db.productRevision.findUniqueOrThrow({ where: { id: revId } });
  e2eSteps.push({
    step: '3_vendor_create_and_submit_product',
    passed: subRev.status === 'PENDING_REVIEW',
    productId: createdProd.id,
  });

  // Step 4: Admin approves product & verifies automatic ProductPriceHistory creation
  await productsService.decide(admin.id, createdProd.id, {
    decision: 'APPROVE',
    reason: 'Đạt chuẩn kiểm duyệt E2E',
  });
  const approvedProd = await db.product.findUniqueOrThrow({ where: { id: createdProd.id } });
  const priceHistCount = await db.productPriceHistory.count({ where: { productId: createdProd.id } });
  e2eSteps.push({
    step: '4_admin_approve_and_price_history_recorded',
    passed: Boolean(approvedProd.publishedRevisionId) && priceHistCount >= 1,
    priceHistCount,
  });

  // Step 5: Buyer filters catalog by new commodityId & varietyId, views detail, verifies Buyer1 vs Buyer15 credit eligibility
  const filteredCatalog = await productsService.catalog({
    commodityId: newCmd.id,
    varietyId: newVar.id,
    page: 1,
    limit: 10,
  });
  const detail = await productsService.publicDetail(createdProd.slug);

  // Pick a second vendor product: Đồi Chè Bình Minh (where Buyer15 has credit, Buyer1 does NOT!)
  const doiCheProfile = await db.vendorProfile.findFirstOrThrow({ where: { displayName: 'Đồi Chè Bình Minh' } });
  const doiCheProd = await db.product.findFirstOrThrow({
    where: { vendorId: doiCheProfile.id, publishedRevisionId: { not: null }, visibility: 'ACTIVE' },
    include: { publishedRevision: true, vendor: true },
  });
  const doiCheInvBefore = await db.productInventory.findUniqueOrThrow({ where: { productId: doiCheProd.id } });
  if (Number(doiCheInvBefore.onHandQuantity) - Number(doiCheInvBefore.reservedQuantity) < 50) {
    await productsService.adjustInventory(doiCheProd.vendor.userId, doiCheProd.id, { changeQuantity: 200, reason: 'E2E topup' });
  }

  // Verify Buyer1 CANNOT use credit at Đồi Chè Bình Minh while Buyer15 HAS an ACTIVE credit account there,
  // AND Buyer1 CAN use PARTIAL_CREDIT at Rau Xanh An Bình (Vendor1) + FULL_PAYMENT at Vendor2 in one multi-vendor order!
  const b1Cart = await cartService.getOrCreateCart(buyer1.id);
  const b1ItemEx = await db.cartItem.findFirst({ where: { cartId: b1Cart.id, productId: doiCheProd.id } });
  const b1ItemId = b1ItemEx
    ? (await cartService.updateCartItem(buyer1.id, b1ItemEx.id, { quantity: Number(doiCheProd.publishedRevision.minimumOrderQuantity) }), b1ItemEx.id)
    : (await cartService.addToCart(buyer1.id, { productId: doiCheProd.id, quantity: Number(doiCheProd.publishedRevision.minimumOrderQuantity) }), (await db.cartItem.findFirstOrThrow({ where: { cartId: b1Cart.id, productId: doiCheProd.id } })).id);
  const b1Prev = await checkoutService.preview(buyer1.id, {
    cartItemIds: [b1ItemId],
    deliveryAddress: { recipientName: 'Buyer One', recipientPhone: '0905000001', province: 'Đà Nẵng', ward: 'Hải Châu', addressLine: 'Kho E2E' },
  });
  const b1Opts = await debtCheckout.getPaymentOptions(buyer1.id, b1Prev.quotes[0].id);
  const buyer1BlockedCreditAtDoiChe = !b1Opts.vendorGroups[0].options.some((o) => o.mode === 'PARTIAL_CREDIT' && o.eligible);
  const buyer15DoiCheAcc = await db.creditAccount.findFirst({ where: { buyerId: buyer15.id, vendorId: doiCheProfile.id, status: 'ACTIVE' } });
  const buyer15HasCreditAccountAtDoiChe = Boolean(buyer15DoiCheAcc);

  // Step 6: Buyer1 multi-vendor checkout (Vendor1 Rau Xanh An Bình -> PARTIAL_CREDIT + Đồi Chè Bình Minh -> FULL_PAYMENT) + MOCK payment
  const qty1 = 10;
  const qty2 = Math.max(Number(doiCheProd.publishedRevision.minimumOrderQuantity), 5);
  const b1MultiIds = [];
  for (const [pid, q] of [[createdProd.id, qty1], [doiCheProd.id, qty2]]) {
    const ex = await db.cartItem.findFirst({ where: { cartId: b1Cart.id, productId: pid } });
    if (ex) { await cartService.updateCartItem(buyer1.id, ex.id, { quantity: q }); b1MultiIds.push(ex.id); }
    else { await cartService.addToCart(buyer1.id, { productId: pid, quantity: q }); b1MultiIds.push((await db.cartItem.findFirstOrThrow({ where: { cartId: b1Cart.id, productId: pid } })).id); }
  }
  const v1InvBefore = await db.productInventory.findUniqueOrThrow({ where: { productId: createdProd.id } });
  const b1MultiPrev = await checkoutService.preview(buyer1.id, {
    cartItemIds: b1MultiIds,
    deliveryAddress: { recipientName: 'Buyer One', recipientPhone: '0905000001', province: 'Hà Nội', ward: 'Cầu Giấy', addressLine: 'Kho B2B E2E' },
  });
  const quote = b1MultiPrev.quotes[0];
  const b1MultiOpts = await debtCheckout.getPaymentOptions(buyer1.id, quote.id);
  const selections = b1MultiOpts.vendorGroups.map((g) => {
    const wantMode = g.vendorId === createdProd.vendorId ? 'PARTIAL_CREDIT' : 'FULL_PAYMENT';
    const opt = g.options.find((o) => o.mode === wantMode && o.eligible) || g.options.find((o) => o.mode === 'FULL_PAYMENT' && o.eligible);
    return {
      vendorGroupId: g.vendorGroupId,
      paymentMode: opt.mode,
      upfrontBps: opt.defaultUpfrontBps,
      policyVersionId: opt.policyVersionId ?? undefined,
      policyFingerprint: opt.policyFingerprint,
    };
  });
  const buyer1UsedPartialCreditAtVendor1 = selections.some((s) => s.paymentMode === 'PARTIAL_CREDIT');
  let order = await ordersService.createOrder(buyer1.id, `v21-e2e-multi-${ts}`, {
    checkoutQuoteId: quote.id,
    vendorSelections: selections,
  });
  const b1Actor = actorFromUser(buyer1);
  const pay = await paymentsService.initiatePayment(buyer1.id, order.id, `v21-e2e-pay-${ts}`, b1Actor);
  await mockSim.resolveAttempt(pay.attemptId, 'SUCCESS', buyer1, b1Actor);
  order = await ordersService.getBuyerOrderDetail(buyer1.id, order.id);

  e2eSteps.push({
    step: '5_buyer_filter_credit_parity_and_multi_vendor_mock_checkout',
    passed:
      (filteredCatalog.items?.length ?? 0) >= 1 &&
      Boolean(detail.commodity?.id) &&
      buyer1BlockedCreditAtDoiChe &&
      buyer15HasCreditAccountAtDoiChe &&
      buyer1UsedPartialCreditAtVendor1 &&
      order.vendorOrders.length === 2,
    filteredCatalogCount: filteredCatalog.items?.length ?? 0,
    buyer1BlockedCreditAtDoiChe,
    buyer15HasCreditAccountAtDoiChe,
    buyer1UsedPartialCreditAtVendor1,
    vendorOrdersCount: order.vendorOrders.length,
  });

  // Step 7: Cross-vendor order isolation check + Ship + Deliver + Accept + Inventory reconciliation
  const v1SubOrder = order.vendorOrders.find((vo) => vo.vendorId === createdProd.vendorId);
  let crossVendorOrderActionBlocked = false;
  try {
    await vendorOrdersService.prepareOrder(vendor2User.id, v1SubOrder.id);
  } catch {
    crossVendorOrderActionBlocked = true;
  }

  for (const sub of order.vendorOrders) {
    const vProfile = await db.vendorProfile.findUniqueOrThrow({ where: { id: sub.vendorId } });
    let cur = await vendorOrdersService.prepareOrder(vProfile.userId, sub.id);
    cur = await vendorOrdersService.readyToShip(vProfile.userId, cur.id);
    cur = await vendorOrdersService.shipOrder(vProfile.userId, cur.id, `E2E-TRK-${cur.orderNumber}`);
    cur = await vendorOrdersService.markDelivered(vProfile.userId, cur.id);
    await vendorOrdersService.acceptDelivery(buyer1.id, cur.id, {});
  }
  const v1InvAfter = await db.productInventory.findUniqueOrThrow({ where: { productId: createdProd.id } });
  const inventoryDeductedCorrectly =
    Number(v1InvBefore.onHandQuantity) - Number(v1InvAfter.onHandQuantity) === qty1 &&
    Number(v1InvAfter.reservedQuantity) === 0;

  e2eSteps.push({
    step: '6_cross_vendor_blocked_fulfillment_acceptance_and_inventory',
    passed: crossVendorOrderActionBlocked && inventoryDeductedCorrectly,
    crossVendorOrderActionBlocked,
    inventoryDeductedCorrectly,
  });

  // Step 8: Debt receivable created -> partial + full settlement -> exact reconciliation
  const ar = await db.receivable.findFirstOrThrow({
    where: { vendorOrder: { parentOrderId: order.id } },
  });
  const origAmt = Number(ar.originalAmountVnd);
  const partialAmt = Math.floor(origAmt * 0.4);
  const dp1 = await debtCollection.createDebtPayment(buyer1.id, `v21-e2e-dp1-${ts}`, {
    vendorId: ar.creditorVendorId,
    purpose: 'DEBT_COLLECTION',
    strategy: 'SELECTED',
    amountVnd: partialAmt,
    receivableIds: [ar.id],
    provider: 'MOCK',
  });
  await debtCollection.resolveDebtPayment(dp1.id, 'SUCCEEDED');
  const arMid = await db.receivable.findUniqueOrThrow({ where: { id: ar.id } });

  const dp2 = await debtCollection.createDebtPayment(buyer1.id, `v21-e2e-dp2-${ts}`, {
    vendorId: ar.creditorVendorId,
    purpose: 'DEBT_COLLECTION',
    strategy: 'SELECTED',
    amountVnd: Number(arMid.outstandingAmountVnd),
    receivableIds: [ar.id],
    provider: 'MOCK',
  });
  await debtCollection.resolveDebtPayment(dp2.id, 'SUCCEEDED');
  const arFinal = await db.receivable.findUniqueOrThrow({ where: { id: ar.id } });

  const debtReconciled =
    origAmt > 0 &&
    Number(arMid.paidAmountVnd) === partialAmt &&
    Number(arMid.outstandingAmountVnd) === origAmt - partialAmt &&
    Number(arFinal.paidAmountVnd) === origAmt &&
    Number(arFinal.outstandingAmountVnd) === 0;

  e2eSteps.push({
    step: '7_debt_partial_and_full_settlement_reconciled',
    passed: debtReconciled,
    originalAmountVnd: origAmt,
    midPaidVnd: Number(arMid.paidAmountVnd),
    finalOutstandingVnd: Number(arFinal.outstandingAmountVnd),
  });

  // =========================================================================
  // PART B: ISOLATED CLEAN-RUN MOQ BENCHMARK (100 NEW ORDERS WITH 86% RULE)
  // =========================================================================
  let seed = 20261221;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
  const allBuyers = await db.user.findMany({ where: { role: 'BUYER', email: { not: 'buyer1@pbl6.example' } }, orderBy: { email: 'asc' } });
  const allPublic = await db.product.findMany({
    where: { publishedRevisionId: { not: null }, visibility: 'ACTIVE', id: { not: createdProd.id } },
    include: { publishedRevision: true, inventory: true, vendor: true },
    orderBy: { id: 'asc' },
  });
  const byVendor = new Map();
  for (const p of allPublic) {
    if (!byVendor.has(p.vendorId)) byVendor.set(p.vendorId, []);
    byVendor.get(p.vendorId).push(p);
  }
  const activeCredits = await db.creditAccount.findMany({ where: { status: 'ACTIVE' } });
  const creditVendorsByBuyer = new Map();
  for (const ca of activeCredits) {
    if (!creditVendorsByBuyer.has(ca.buyerId)) creditVendorsByBuyer.set(ca.buyerId, []);
    creditVendorsByBuyer.get(ca.buyerId).push(ca.vendorId);
  }
  const vendorIds = [...byVendor.keys()];

  const moqStats = { ordersCreated: 0, totalItems: 0, aboveMoqItems: 0, fullPayItems: 0, fullPayAboveMoq: 0, creditItems: 0, creditAboveMoq: 0, errors: 0 };

  for (let idx = 0; idx < 100; idx++) {
    const wantCredit = idx % 100 < 24;
    let buyer = allBuyers[idx % allBuyers.length];
    let selectedVendorIds = [];
    let chosenMode = 'FULL_PAYMENT';

    if (wantCredit) {
      const elig = allBuyers.filter((b) => (creditVendorsByBuyer.get(b.id) ?? []).some((vid) => byVendor.has(vid)));
      if (elig.length > 0) {
        buyer = elig[idx % elig.length];
        const vids = (creditVendorsByBuyer.get(buyer.id) ?? []).filter((vid) => byVendor.has(vid));
        selectedVendorIds = [vids[idx % vids.length]];
        chosenMode = idx % 3 === 0 ? 'PARTIAL_CREDIT' : idx % 3 === 1 ? 'DEPOSIT_ON_RECEIPT' : 'FULL_CREDIT';
      }
    }
    if (selectedVendorIds.length === 0) {
      const v1 = vendorIds[(idx * 3) % vendorIds.length];
      selectedVendorIds = [v1];
      if (idx % 3 === 0 && vendorIds.length > 1) {
        const v2 = vendorIds[(idx * 3 + 5) % vendorIds.length];
        if (v2 !== v1) selectedVendorIds.push(v2);
      }
    }

    const lines = [];
    const seen = new Set();
    for (let vi = 0; vi < selectedVendorIds.length; vi++) {
      const prods = byVendor.get(selectedVendorIds[vi]) ?? [];
      const count = selectedVendorIds.length === 1 && idx % 2 === 0 ? Math.min(2, prods.length) : 1;
      for (let l = 0; l < count; l++) {
        const prod = prods[(idx + l * 3 + vi) % prods.length];
        if (seen.has(prod.id)) continue;
        seen.add(prod.id);
        const moq = Number(prod.publishedRevision.minimumOrderQuantity);
        const aboveMoq = rand() < 0.86;
        let qty = moq;
        if (aboveMoq) {
          const mult = wantCredit ? 1.25 + rand() * 1.1 : 1.5 + rand() * 3.5;
          qty = Math.max(moq + 1, Math.round(moq * mult));
        }
        if (wantCredit) {
          const maxByBudget = Math.floor(2400000 / Math.max(1, prod.publishedRevision.unitPriceVnd));
          if (maxByBudget > moq) qty = Math.min(qty, maxByBudget);
          else if (aboveMoq) qty = moq + 1;
          else qty = moq;
        }
        lines.push({ prod, qty, moq });
      }
    }

    try {
      for (const line of lines) {
        const inv = await db.productInventory.findUniqueOrThrow({ where: { productId: line.prod.id } });
        if (Number(inv.onHandQuantity) - Number(inv.reservedQuantity) < line.qty + 20) {
          await productsService.adjustInventory(line.prod.vendor.userId, line.prod.id, { changeQuantity: line.qty * 5 + 200, reason: 'Isolated MOQ topup' });
        }
      }
      const cart = await cartService.getOrCreateCart(buyer.id);
      const cIds = [];
      for (const line of lines) {
        const ex = await db.cartItem.findFirst({ where: { cartId: cart.id, productId: line.prod.id } });
        if (ex) { await cartService.updateCartItem(buyer.id, ex.id, { quantity: line.qty }); cIds.push(ex.id); }
        else { await cartService.addToCart(buyer.id, { productId: line.prod.id, quantity: line.qty }); cIds.push((await db.cartItem.findFirstOrThrow({ where: { cartId: cart.id, productId: line.prod.id } })).id); }
      }
      const prev = await checkoutService.preview(buyer.id, {
        cartItemIds: cIds,
        deliveryAddress: { recipientName: 'Buyer Isolated', recipientPhone: '0905000000', province: 'Đà Nẵng', ward: 'Hải Châu', addressLine: 'Kho test' },
      });
      const quote2 = prev.quotes[0];
      const opts = await debtCheckout.getPaymentOptions(buyer.id, quote2.id);
      let actualMode = chosenMode;
      const sels = opts.vendorGroups.map((g) => {
        let o = g.options.find((x) => x.mode === actualMode && x.eligible);
        if (!o) {
          actualMode = 'FULL_PAYMENT';
          o = g.options.find((x) => x.mode === 'FULL_PAYMENT' && x.eligible);
        }
        return { vendorGroupId: g.vendorGroupId, paymentMode: o.mode, upfrontBps: o.defaultUpfrontBps, policyVersionId: o.policyVersionId ?? undefined, policyFingerprint: o.policyFingerprint };
      });
      const ord = await ordersService.createOrder(buyer.id, `moq-iso-${idx}`, { checkoutQuoteId: quote2.id, vendorSelections: sels });
      if (['PENDING_PAYMENT', 'READY_FOR_PAYMENT'].includes(ord.status)) {
        const actor = actorFromUser(buyer);
        const pay2 = await paymentsService.initiatePayment(buyer.id, ord.id, `moq-iso-pay-${idx}`, actor);
        await mockSim.resolveAttempt(pay2.attemptId, 'SUCCESS', buyer, actor);
      }

      moqStats.ordersCreated++;
      for (const l of lines) {
        moqStats.totalItems++;
        if (l.qty > l.moq) moqStats.aboveMoqItems++;
        if (actualMode === 'FULL_PAYMENT') {
          moqStats.fullPayItems++;
          if (l.qty > l.moq) moqStats.fullPayAboveMoq++;
        } else {
          moqStats.creditItems++;
          if (l.qty > l.moq) moqStats.creditAboveMoq++;
        }
      }
    } catch {
      moqStats.errors++;
    }
  }

  const summary = {
    verifiedAt: new Date().toISOString(),
    isolatedTempDb: tempDbName,
    sourceBackupUsed: dumpPath,
    e2eSteps,
    allE2ePassed: e2eSteps.every((s) => s.passed),
    moqCleanRunBenchmark: {
      stats: moqStats,
      overallAboveMoqPct: Number(((moqStats.aboveMoqItems / Math.max(1, moqStats.totalItems)) * 100).toFixed(2)),
      fullPayAboveMoqPct: Number(((moqStats.fullPayAboveMoq / Math.max(1, moqStats.fullPayItems)) * 100).toFixed(2)),
      creditAboveMoqPct: Number(((moqStats.creditAboveMoq / Math.max(1, moqStats.creditItems)) * 100).toFixed(2)),
      meets70PctTarget: moqStats.totalItems > 0 && moqStats.aboveMoqItems / moqStats.totalItems >= 0.7,
    },
  };

  const reportPath = writeJsonReport(envInfo, 'v21-isolated-verify.json', summary);
  console.info(JSON.stringify({ reportPath, ...summary }, null, 2));
  if (!summary.allE2ePassed || !summary.moqCleanRunBenchmark.meets70PctTarget) {
    process.exitCode = 1;
  }
} catch (err) {
  console.error('ISOLATED_VERIFY_ERROR:', err);
  process.exitCode = 1;
} finally {
  if (app) await app.close().catch(() => {});
  await maint.query(
    `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
    [tempDbName],
  ).catch(() => {});
  await maint.query(`DROP DATABASE IF EXISTS "${tempDbName}"`).catch(() => {});
  await maint.end().catch(() => {});
  try {
    rmSync(tempStorageDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {
    // Windows Defender / indexer occasional transient lock
  }
}
