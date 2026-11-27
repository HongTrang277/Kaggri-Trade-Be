import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as argon2 from 'argon2';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PrismaService as PrismaServiceType } from '../src/database/prisma.service.js';
import {
  AccountStatus,
  AgreementDocumentType,
  AgreementTemplateStatus,
  BuyerType,
  PaymentProviderCode,
  ProductRevisionStatus,
  ProductVisibility,
  SaleUnit,
  UserRole,
  VendorAgreementStatus,
  VendorApplicationStatus,
  VendorApprovalStatus,
} from '../src/generated/prisma/enums.js';
import { testDatabaseUrl } from './test-database.js';

const databaseUrl = testDatabaseUrl();
const suite = databaseUrl ? describe : describe.skip;

const ADDRESS = { recipientName: 'Người nhận E2E', recipientPhone: '0901234567', province: 'Đà Nẵng', ward: 'Hòa Cường Bắc', addressLine: '123 Đường E2E' };

suite('Module 6 payments (PostgreSQL E2E)', () => {
  let app: INestApplication;
  let prisma: PrismaServiceType;
  let orders: any;
  let vendorOrders: any;
  let expiry: any;
  let cart: any;
  let checkout: any;
  let processing: any;
  let refunds: any;

  const suffix = Date.now();
  const password = 'DemoPass123!';
  const email = (name: string) => `pay-${name}-${suffix}@example.com`;
  const emails = ['admin', 'buyer', 'other-buyer', 'vendor-a', 'vendor-b'].map(email);
  let adminId: string;
  let buyerId: string;
  let adminToken: string;
  let buyerToken: string;
  let otherBuyerToken: string;
  let vendorToken: string;
  let vendorBToken: string;
  let vendorAUserId: string;
  let vendorBUserId: string;
  let vendorAId: string;
  let vendorBId: string;
  let categoryId: string;
  let stockA: string;
  let stockB: string;
  let preorderA: string;
  let productSequence = 0;

  const api = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
  const initiate = (orderId: string, key: string = randomUUID(), token = buyerToken) =>
    api().post(`/api/v1/payments/orders/${orderId}/initiate`).set(bearer(token)).set('Idempotency-Key', key);
  const resolve = (attemptId: string, result: string, token = buyerToken) =>
    api().post(`/api/v1/dev/mock-payments/${attemptId}/resolve`).set(bearer(token)).send({ result });

  const makeProduct = async (vendorId: string, options: { price: number; stock: number; preorder?: boolean }) => {
    productSequence += 1;
    const slug = `pay-e2e-${suffix}-${productSequence}`;
    const product = await prisma.product.create({
      data: {
        vendorId,
        sku: `P${suffix}${productSequence}`.slice(0, 40),
        slug,
        visibility: ProductVisibility.ACTIVE,
        preorderEnabled: options.preorder ?? false,
        preorderLeadDays: options.preorder ? 3 : null,
      },
    });
    const revision = await prisma.productRevision.create({
      data: {
        productId: product.id,
        categoryId,
        revisionNumber: 1,
        status: ProductRevisionStatus.APPROVED,
        name: `Sản phẩm ${slug}`,
        description: 'Sản phẩm kiểm thử thanh toán',
        saleUnit: SaleUnit.KG,
        unitPriceVnd: options.price,
        minimumOrderQuantity: 1,
        approvedAt: new Date(),
      },
    });
    await prisma.product.update({ where: { id: product.id }, data: { publishedRevisionId: revision.id } });
    await prisma.productInventory.create({ data: { productId: product.id, onHandQuantity: options.stock } });
    return product.id;
  };

  const makeVendor = async (name: string) => {
    const hash = await argon2.hash(password);
    const user = await prisma.user.create({
      data: {
        email: email(name),
        passwordHash: hash,
        fullName: name,
        role: UserRole.VENDOR,
        accountStatus: AccountStatus.ACTIVE,
        vendorProfile: { create: { displayName: `Farm ${name}`, approvalStatus: VendorApprovalStatus.APPROVED } },
      },
      include: { vendorProfile: true },
    });
    const vendorId = user.vendorProfile!.id;
    const application = await prisma.vendorApplication.create({
      data: { vendorId, status: VendorApplicationStatus.APPROVED, approvedAt: new Date(), businessType: 'INDIVIDUAL_PRODUCER', legalName: name, displayName: name, province: 'Lâm Đồng' },
    });
    const template = await prisma.agreementTemplate.findUniqueOrThrow({ where: { documentType_version: { documentType: AgreementDocumentType.VENDOR_COOPERATION_AGREEMENT, version: `e2e-pay-${suffix}` } } });
    await prisma.vendorAgreement.create({
      data: { vendorId, applicationId: application.id, templateId: template.id, status: VendorAgreementStatus.SIGNED, agreementNumber: `E2E-PAY-${suffix}-${name}`, snapshotFileKey: `e2e-${suffix}-${name}`, snapshotHash: 'b'.repeat(64), effectiveFrom: new Date(Date.now() - 1000) },
    });
    return { userId: user.id, vendorId };
  };

  /** Tạo đơn thật qua Module 4 và Module 5. */
  const createOrder = async (lines: { productId: string; quantity: number }[], buyer = () => buyerId) => {
    const id = buyer();
    await cart.clearCart(id);
    for (const line of lines) await cart.addToCart(id, line);
    const preview = await checkout.preview(id, { deliveryAddress: ADDRESS });
    expect(preview.quotes).toHaveLength(1);
    return orders.createOrder(id, randomUUID(), { checkoutQuoteId: preview.quotes[0].id });
  };
  const inStockOrder = () => createOrder([{ productId: stockA, quantity: 2 }]);

  const paidOrder = async (lines = [{ productId: stockA, quantity: 2 }]) => {
    const order = await createOrder(lines);
    const attempt = (await initiate(order.id).expect(201)).body.data;
    await resolve(attempt.attemptId, 'SUCCESS').expect(201);
    return { order, attempt, paymentId: attempt.paymentId as string };
  };

  const captures = (paymentId: string) =>
    prisma.paymentTransaction.findMany({ where: { paymentId, transactionType: 'PAYMENT_CAPTURE', status: 'SUCCEEDED' } });
  const orderOf = (orderId: string) => prisma.parentOrder.findUniqueOrThrow({ where: { id: orderId }, include: { vendorOrders: true } });
  const paymentOf = (paymentId: string) => prisma.payment.findUniqueOrThrow({ where: { id: paymentId } });
  const reservedOf = async (productId: string) => Number((await prisma.productInventory.findUniqueOrThrow({ where: { productId } })).reservedQuantity);
  const expireByDeadline = async (orderId: string) => {
    await prisma.parentOrder.update({ where: { id: orderId }, data: { paymentExpiresAt: new Date(Date.now() - 1000) } });
    await expiry.processExpiredPaymentOrders();
  };

  beforeAll(async () => {
    Object.assign(process.env, {
      DATABASE_URL: databaseUrl,
      DIRECT_URL: databaseUrl,
      JWT_ACCESS_SECRET: 'e2e-access-secret-at-least-32-characters',
      JWT_REFRESH_SECRET: 'e2e-refresh-secret-at-least-32-characters',
      PRIVATE_STORAGE_DIR: `storage/e2e-pay-${suffix}`,
      NODE_ENV: 'test',
      PAYMENT_PROVIDER: 'MOCK',
      ENABLE_MOCK_PAYMENT_ENDPOINTS: 'true',
      ORDER_EXPIRY_SWEEP_INTERVAL_SECONDS: '0',
    });
    const [
      { AppModule },
      { PrismaService },
      { OrdersService },
      { VendorOrdersService },
      { OrderExpiryService },
      { CartService },
      { CheckoutService },
      { PaymentProcessingService },
      { PaymentRefundService },
    ] = await Promise.all([
      import('../src/app.module.js'),
      import('../src/database/prisma.service.js'),
      import('../src/modules/orders/services/orders.service.js'),
      import('../src/modules/orders/services/vendor-orders.service.js'),
      import('../src/modules/orders/services/order-expiry.service.js'),
      import('../src/modules/cart/services/cart.service.js'),
      import('../src/modules/cart/services/checkout.service.js'),
      import('../src/modules/payments/services/payment-processing.service.js'),
      import('../src/modules/payments/services/payment-refund.service.js'),
    ]);
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.getHttpAdapter().getInstance().set('json replacer', (_key: string, value: unknown) =>
      typeof value === 'bigint' ? Number(value) : value);
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    await app.init();
    prisma = app.get(PrismaService);
    orders = app.get(OrdersService);
    vendorOrders = app.get(VendorOrdersService);
    expiry = app.get(OrderExpiryService);
    cart = app.get(CartService);
    checkout = app.get(CheckoutService);
    processing = app.get(PaymentProcessingService);
    refunds = app.get(PaymentRefundService);

    const hash = await argon2.hash(password);
    adminId = (await prisma.user.create({ data: { email: email('admin'), passwordHash: hash, fullName: 'Admin', role: UserRole.ADMIN, accountStatus: AccountStatus.ACTIVE } })).id;
    for (const name of ['buyer', 'other-buyer']) {
      const user = await prisma.user.create({ data: { email: email(name), passwordHash: hash, fullName: name, role: UserRole.BUYER, accountStatus: AccountStatus.ACTIVE, buyerProfile: { create: { buyerType: BuyerType.INDIVIDUAL } } } });
      if (name === 'buyer') buyerId = user.id;
    }
    categoryId = (await prisma.category.create({ data: { name: 'Thanh toán E2E', slug: `pay-e2e-${suffix}` } })).id;
    await prisma.agreementTemplate.create({ data: { documentType: AgreementDocumentType.VENDOR_COOPERATION_AGREEMENT, version: `e2e-pay-${suffix}`, templateFileKey: 'e2e', templateHash: 'a'.repeat(64), status: AgreementTemplateStatus.ACTIVE } });
    ({ userId: vendorAUserId, vendorId: vendorAId } = await makeVendor('vendor-a'));
    ({ userId: vendorBUserId, vendorId: vendorBId } = await makeVendor('vendor-b'));
    stockA = await makeProduct(vendorAId, { price: 50_000, stock: 1000 });
    stockB = await makeProduct(vendorBId, { price: 30_000, stock: 1000 });
    preorderA = await makeProduct(vendorAId, { price: 40_000, stock: 0, preorder: true });

    const login = async (name: string) => (await api().post('/api/v1/auth/login').send({ email: email(name), password }).expect((r) => expect(r.status).toBeLessThan(300))).body.data.accessToken as string;
    adminToken = await login('admin');
    buyerToken = await login('buyer');
    otherBuyerToken = await login('other-buyer');
    vendorToken = await login('vendor-a');
    vendorBToken = await login('vendor-b');
  });

  afterAll(async () => {
    if (prisma) {
      await prisma.payoutAllocation.deleteMany();
      await prisma.vendorPayout.deleteMany();
      await prisma.vendorBankAccount.deleteMany();
      await prisma.settlementItem.deleteMany();
      await prisma.settlement.deleteMany();
      await prisma.collectionLedgerEntry.deleteMany();
      await prisma.debtLedgerEntry.deleteMany();
      await prisma.payable.deleteMany();
      await prisma.collectionLot.deleteMany();
      await prisma.debtPaymentAllocation.deleteMany();
      await prisma.debtPayment.deleteMany();
      await prisma.receivable.deleteMany();
      await prisma.creditReservation.deleteMany();
      await prisma.debtAuditEvent.deleteMany();
      await prisma.debtOutboxEvent.deleteMany();
      await prisma.creditApplication.deleteMany();
      await prisma.paymentAuditEvent.deleteMany();
      await prisma.paymentEvent.deleteMany();
      await prisma.paymentTransaction.deleteMany();
      await prisma.paymentRefundAllocation.deleteMany();
      await prisma.paymentRefund.deleteMany();
      await prisma.paymentAllocation.deleteMany();
      await prisma.payment.updateMany({ data: { successfulAttemptId: null } });
      await prisma.paymentAttempt.deleteMany();
      await prisma.payment.deleteMany();
      await prisma.orderIdempotencyRecord.deleteMany();
      await prisma.inventoryReservation.deleteMany();
      await prisma.orderStatusHistory.deleteMany();
      await prisma.orderItem.deleteMany();
      await prisma.vendorOrder.deleteMany();
      await prisma.parentOrder.deleteMany();
      await prisma.creditAccount.updateMany({ data: { activePolicyVersionId: null } });
      await prisma.creditPolicyVersion.deleteMany();
      await prisma.creditAccount.deleteMany();
      await prisma.productPaymentPolicyVersion.deleteMany();
      await prisma.salesPaymentPolicyVersion.deleteMany();
      await prisma.checkoutQuoteItem.deleteMany();
      await prisma.checkoutQuoteVendorGroup.deleteMany();
      await prisma.checkoutQuote.deleteMany();
      await prisma.cartItem.deleteMany();
      await prisma.cart.deleteMany();
      await prisma.productInventory.deleteMany({ where: { product: { slug: { startsWith: `pay-e2e-${suffix}` } } } });
      await prisma.product.updateMany({ where: { slug: { startsWith: `pay-e2e-${suffix}` } }, data: { publishedRevisionId: null } });
      await prisma.productRevision.deleteMany({ where: { product: { slug: { startsWith: `pay-e2e-${suffix}` } } } });
      await prisma.product.deleteMany({ where: { slug: { startsWith: `pay-e2e-${suffix}` } } });
      await prisma.category.deleteMany({ where: { slug: `pay-e2e-${suffix}` } });
      await prisma.vendorAgreement.deleteMany({ where: { agreementNumber: { startsWith: `E2E-PAY-${suffix}` } } });
      await prisma.agreementTemplate.deleteMany({ where: { version: `e2e-pay-${suffix}` } });
      await prisma.vendorApplication.deleteMany({ where: { vendor: { user: { email: { in: emails } } } } });
      await prisma.user.deleteMany({ where: { email: { in: emails } } });
    }
    if (app) await app.close();
  });

  it('V3: checkout hỗn hợp, nghiệm thu và thu nợ theo Vendor từ tiền đã xác minh', async () => {
    const vendorPolicy = {
      expectedVersion: 0, receiptDepositMinBps: 3000,
      partialCreditEnabled: true, partialMinUpfrontBps: 2000, partialMaxTermDays: 15,
      fullCreditEnabled: false,
    };
    await api().put('/api/v1/vendor/payment-policy').set(bearer(vendorToken))
      .send({ ...vendorPolicy, depositOnReceiptRequired: false }).expect(422);
    await api().put('/api/v1/vendor/payment-policy').set(bearer(vendorToken)).send(vendorPolicy).expect(200);
    const overridePath = `/api/v1/vendor/products/${stockA}/payment-policy`;
    await api().put(overridePath).set(bearer(vendorToken))
      .send({ expectedVersion: 0, inheritanceMode: 'OVERRIDE', fullCreditEnabled: true }).expect(422);
    await api().put(overridePath).set(bearer(vendorToken))
      .send({ expectedVersion: 0, inheritanceMode: 'OVERRIDE', receiptDepositMinBps: 4500 }).expect(200);

    await cart.clearCart(buyerId);
    await cart.addToCart(buyerId, { productId: stockA, quantity: 2 });
    await cart.addToCart(buyerId, { productId: stockB, quantity: 2 });
    const preview = await checkout.preview(buyerId, { deliveryAddress: ADDRESS });
    const quote = preview.quotes[0];
    const paymentOptions = () => api().post('/api/v1/buyer/checkout/payment-options')
      .set(bearer(buyerToken)).send({ checkoutQuoteId: quote.id }).expect(200);
    const initial = (await paymentOptions()).body.data.vendorGroups.find((group: any) => group.vendorId === vendorAId);
    expect(initial.options.find((option: any) => option.mode === 'DEPOSIT_ON_RECEIPT'))
      .toMatchObject({ supported: true, eligible: false, blockedReasons: ['CREDIT_NOT_APPROVED'] });

    const application = (await api().post('/api/v1/buyer/credit-applications').set(bearer(buyerToken))
      .send({ vendorId: vendorAId, requestedLimitVnd: 80_000, purpose: 'E2E', verificationRef: 'E2E-DEBT' })
      .expect(201)).body.data;
    const approvePath = (role: string) => `/api/v1/${role}/credit-applications/${application.id}/approve`;
    const approval = {
      version: application.version, creditLimitVnd: 80_000, minUpfrontBps: 2500,
      depositOnReceiptAllowed: true, minReceiptDepositBps: 4000, partialCreditAllowed: true,
      fullCreditAllowed: false, termDays: 7, effectiveFrom: new Date(Date.now() - 1000).toISOString(),
      overdueBlock: true, graceMinutes: 0,
    };
    await api().post(approvePath('admin')).set(bearer(adminToken)).send(approval).expect(404);
    await api().post(approvePath('vendor')).set(bearer(vendorBToken)).send(approval).expect(403);
    const approved = (await api().post(approvePath('vendor')).set(bearer(vendorToken)).send(approval).expect(201)).body.data;
    await api().post('/api/v1/buyer/credit-account/accept').set(bearer(buyerToken))
      .send({ vendorId: vendorAId, policyVersionId: approved.policy.id, version: approved.account.version, accepted: true }).expect(200);

    const selections = async (rate: number) => {
      const groups = (await paymentOptions()).body.data.vendorGroups;
      const buyerGroup = groups.find((group: any) => group.vendorId === vendorAId);
      expect(buyerGroup.options.find((option: any) => option.mode === 'DEPOSIT_ON_RECEIPT'))
        .toMatchObject({ eligible: true, minUpfrontBps: rate, effectiveTermDays: 0 });
      expect(buyerGroup.options.find((option: any) => option.mode === 'PARTIAL_CREDIT'))
        .toMatchObject({ eligible: true, minUpfrontBps: 2500, effectiveTermDays: 7 });
      return groups.map((group: any) => {
        const mode = group.vendorId === vendorAId ? 'DEPOSIT_ON_RECEIPT' : 'FULL_PAYMENT';
        const option = group.options.find((candidate: any) => candidate.mode === mode);
        return {
          vendorGroupId: group.vendorGroupId, paymentMode: mode, upfrontBps: option.defaultUpfrontBps,
          ...(option.policyVersionId ? { policyVersionId: option.policyVersionId } : {}),
          policyFingerprint: option.policyFingerprint,
        };
      });
    };
    const oldSelection = await selections(4500);
    await api().put(overridePath).set(bearer(vendorToken))
      .send({ expectedVersion: 1, inheritanceMode: 'OVERRIDE', receiptDepositMinBps: 5000 }).expect(200);
    const confirm = (vendorSelections: unknown) => api().post('/api/v1/orders').set(bearer(buyerToken))
      .set('Idempotency-Key', randomUUID()).send({ checkoutQuoteId: quote.id, vendorSelections });
    expect((await confirm(oldSelection).expect(409)).body.error.code).toBe('POLICY_CHANGED');
    expect(await prisma.creditReservation.count({ where: { accountId: approved.account.id } })).toBe(0);
    const order = (await confirm(await selections(5000)).expect(201)).body.data;
    const subOrder = order.vendorOrders.find((candidate: any) => candidate.vendorId === vendorAId);
    expect(order.requiredUpfrontTotalVnd).toBe(110_000 + order.shippingFeeVnd);
    expect(subOrder.creditAmountVnd).toBe(50_000);
    const attempt = (await initiate(order.id).expect(201)).body.data;
    await resolve(attempt.attemptId, 'SUCCESS').expect(201);
    expect(await prisma.receivable.count({ where: { vendorOrderId: subOrder.id } })).toBe(0);
    expect(await prisma.payable.count({ where: { vendorOrderId: subOrder.id } })).toBe(0);
    expect(await prisma.collectionLot.findFirst({ where: { vendorOrderId: subOrder.id } }))
      .toMatchObject({ status: 'PENDING_ELIGIBILITY', goodsReceivedVnd: 50_000n });

    const concurrentRequests = [];
    for (let index = 0; index < 2; index++) {
      await cart.clearCart(buyerId);
      await cart.addToCart(buyerId, { productId: stockA, quantity: 1 });
      const nextQuote = (await checkout.preview(buyerId, { deliveryAddress: ADDRESS })).quotes[0];
      const nextGroup = (await api().post('/api/v1/buyer/checkout/payment-options').set(bearer(buyerToken))
        .send({ checkoutQuoteId: nextQuote.id }).expect(200)).body.data.vendorGroups[0];
      const deposit = nextGroup.options.find((option: any) => option.mode === 'DEPOSIT_ON_RECEIPT');
      concurrentRequests.push({
        checkoutQuoteId: nextQuote.id,
        vendorSelections: [{
          vendorGroupId: nextGroup.vendorGroupId, paymentMode: 'DEPOSIT_ON_RECEIPT',
          upfrontBps: 5000, policyVersionId: deposit.policyVersionId, policyFingerprint: deposit.policyFingerprint,
        }],
      });
    }
    const concurrentOrders = await Promise.all(concurrentRequests.map((payload) =>
      api().post('/api/v1/orders').set(bearer(buyerToken)).set('Idempotency-Key', randomUUID()).send(payload)));
    expect(concurrentOrders.map((response) => response.status).sort()).toEqual([201, 409]);
    expect(concurrentOrders.find((response) => response.status === 409)?.body.error.code).toBe('CREDIT_LIMIT_EXCEEDED');

    for (const action of ['prepare', 'ready-to-ship', 'ship', 'deliver']) {
      await api().post(`/api/v1/vendor/orders/${subOrder.id}/${action}`).set(bearer(vendorToken))
        .expect((response) => expect(response.status).toBeLessThan(300));
    }
    await api().post(`/api/v1/orders/vendor-orders/${subOrder.id}/accept`).set(bearer(buyerToken))
      .expect((response) => expect(response.status).toBeLessThan(300));
    const ar = await prisma.receivable.findFirstOrThrow({ where: { vendorOrderId: subOrder.id } });
    expect(ar).toMatchObject({ creditorVendorId: vendorAId, outstandingAmountVnd: 50_000n, dueAt: ar.recognizedAt });
    const sp = () => prisma.payable.aggregate({ where: { vendorOrderId: subOrder.id }, _sum: { originalAmountVnd: true } });
    expect((await sp())._sum.originalAmountVnd).toBe(47_500n);

    const repayment = { vendorId: vendorAId, purpose: 'RECEIPT_BALANCE', strategy: 'SELECTED', amountVnd: 20_000, receivableIds: [ar.id] };
    const previewDebt = (payload: unknown) => api().post('/api/v1/buyer/debt-payments/preview').set(bearer(buyerToken)).send(payload as object);
    expect((await previewDebt({ ...repayment, vendorId: vendorBId }).expect(422)).body.error.code)
      .toBe('CROSS_VENDOR_REPAYMENT_UNSUPPORTED');
    const plan = (await previewDebt(repayment).expect(201)).body.data;
    const submit = (key: string, quoteVersion: string) => api().post('/api/v1/buyer/debt-payments')
      .set(bearer(buyerToken)).set('Idempotency-Key', key).send({ ...repayment, quoteVersion, provider: 'MOCK' });
    const key = randomUUID();
    const debtPayment = (await submit(key, plan.quoteVersion).expect(201)).body.data;
    expect((await submit(key, plan.quoteVersion).expect(201)).body.data.id).toBe(debtPayment.id);
    expect((await submit(randomUUID(), plan.quoteVersion).expect(409)).body.error.code).toBe('SNAPSHOT_CHANGED');
    expect((await sp())._sum.originalAmountVnd).toBe(47_500n);
    for (let attempt = 0; attempt < 2; attempt++) {
      await api().post(`/api/v1/dev/mock-debt-payments/${debtPayment.id}/resolve`).set(bearer(buyerToken))
        .send({ outcome: 'SUCCEEDED' }).expect(201);
    }
    expect((await prisma.receivable.findUniqueOrThrow({ where: { id: ar.id } })).outstandingAmountVnd).toBe(30_000n);
    expect((await sp())._sum.originalAmountVnd).toBe(66_500n);
    await api().post(`/api/v1/dev/mock-debt-payments/${debtPayment.id}/resolve`).set(bearer(buyerToken))
      .send({ outcome: 'REVERSED' }).expect(201);
    expect((await prisma.receivable.findUniqueOrThrow({ where: { id: ar.id } })).outstandingAmountVnd).toBe(50_000n);
    expect(await prisma.collectionLot.findFirst({ where: { debtPaymentId: debtPayment.id } }))
      .toMatchObject({ status: 'REVERSED' });
    expect((await prisma.payable.aggregate({
      where: { vendorOrderId: subOrder.id }, _sum: { outstandingAmountVnd: true },
    }))._sum.outstandingAmountVnd).toBe(47_500n);

    const date = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
    const settlement = (await api().post('/api/v1/admin/settlements').set(bearer(adminToken))
      .send({ vendorId: vendorAId, periodStart: date(-1), periodEnd: date(1) }).expect(201)).body.data;
    const settlementPath = `/api/v1/admin/settlements/${settlement.id}`;
    const calculated = (await api().post(`${settlementPath}/calculate`).set(bearer(adminToken))
      .send({ revision: settlement.revision }).expect(201)).body.data;
    expect(calculated.netPayableVnd).toBe(47_500);
    await api().post(`/api/v1/vendor/settlements/${settlement.id}/confirm`).set(bearer(vendorToken))
      .send({ revision: calculated.revision }).expect(201);
    const finalized = (await api().post(`${settlementPath}/finalize`).set(bearer(adminToken))
      .send({ revision: calculated.revision }).expect(201)).body.data;
    await api().post('/api/v1/vendor/bank-accounts').set(bearer(vendorToken))
      .send({ bankName: 'Sandbox', accountNumber: '00123456', accountHolder: 'Vendor E2E', isDefault: true }).expect(201);
    const payout = (amountVnd: number) => api().post(`${settlementPath}/payout`).set(bearer(adminToken))
      .set('Idempotency-Key', randomUUID()).send({ revision: finalized.revision, amountVnd });
    await payout(47_501).expect(409);
    const transfer = (await payout(47_500).expect(202)).body.data;
    await api().post(`/api/v1/dev/mock-debt-payments/payouts/${transfer.id}/resolve`).set(bearer(adminToken))
      .send({ outcome: 'SUCCEEDED', version: transfer.version }).expect(201);
    expect((await prisma.receivable.findUniqueOrThrow({ where: { id: ar.id } })).outstandingAmountVnd).toBe(50_000n);
  });

  describe('12.1 khởi tạo thanh toán', () => {
    it('[1,10,11,12] Buyer khởi tạo được, số tiền lấy từ snapshot, khóa trùng không tạo attempt mới', async () => {
      const order = await inStockOrder();
      const key = randomUUID();
      const first = (await initiate(order.id, key).send({ amountVnd: 1 }).expect(201)).body.data;
      expect(first).toMatchObject({ orderId: order.id, amountVnd: order.totalVnd, currency: 'VND', provider: 'MOCK', status: 'PENDING' });
      const replay = (await initiate(order.id, key).expect(201)).body.data;
      expect(replay.attemptId).toBe(first.attemptId);
      expect(await prisma.paymentAttempt.count({ where: { paymentId: first.paymentId } })).toBe(1);
      expect(new Date(first.expiresAt).getTime()).toBeLessThanOrEqual(new Date(order.paymentExpiresAt).getTime());
    });

    it('[2,3,4] Buyer khác, Vendor và Admin không khởi tạo được thanh toán', async () => {
      const order = await inStockOrder();
      await initiate(order.id, randomUUID(), otherBuyerToken).expect(403);
      await initiate(order.id, randomUUID(), vendorToken).expect(403);
      await initiate(order.id, randomUUID(), adminToken).expect(403);
      await api().post(`/api/v1/payments/orders/${order.id}/initiate`).set(bearer(buyerToken)).expect(400);
    });

    it('[5,6] Scenario C: PREORDER chỉ thanh toán được sau khi mọi Vendor xác nhận', async () => {
      const order = await createOrder([{ productId: preorderA, quantity: 3 }]);
      expect(order.status).toBe('AWAITING_VENDOR_CONFIRMATION');
      const rejected = await initiate(order.id).expect(409);
      expect(rejected.body.error.code).toBe('PAYMENT_NOT_ALLOWED');

      await vendorOrders.confirmPreorder(vendorAUserId, order.vendorOrders[0].id, { estimatedReadyAt: new Date(Date.now() + 86_400_000).toISOString() });
      expect((await orderOf(order.id)).status).toBe('READY_FOR_PAYMENT');

      const attempt = (await initiate(order.id).expect(201)).body.data;
      await resolve(attempt.attemptId, 'SUCCESS').expect(201);
      const paid = await orderOf(order.id);
      expect(paid.status).toBe('PAID');
      await vendorOrders.prepareOrder(vendorAUserId, order.vendorOrders[0].id);
      expect((await orderOf(order.id)).status).toBe('PROCESSING');
    });

    it('[7,8,9] Đơn đã hủy, đã hết hạn hoặc đã thanh toán không thanh toán được', async () => {
      const cancelled = await inStockOrder();
      await orders.cancelOrderByBuyer(buyerId, cancelled.id, {});
      expect((await initiate(cancelled.id).expect(409)).body.error.code).toBe('PAYMENT_NOT_ALLOWED');

      const expired = await inStockOrder();
      await expireByDeadline(expired.id);
      expect((await initiate(expired.id).expect(410)).body.error.code).toBe('PAYMENT_EXPIRED');

      const { order: paid } = await paidOrder();
      expect((await initiate(paid.id).expect(409)).body.error.code).toBe('PAYMENT_NOT_ALLOWED');
    });

    it('khởi tạo đồng thời không tạo hai attempt', async () => {
      const order = await inStockOrder();
      const responses = await Promise.all([initiate(order.id), initiate(order.id), initiate(order.id)]);
      expect(responses.map((r) => r.status)).toEqual([201, 201, 201]);
      expect(new Set(responses.map((r) => r.body.data.attemptId)).size).toBe(1);
    });
  });

  describe('12.2 xử lý thanh toán', () => {
    it('[13,16,18,25] Scenario A: thành công tạo giao dịch, chuyển PAID và Vendor mới được chuẩn bị', async () => {
      const order = await inStockOrder();
      await expect(vendorOrders.prepareOrder(vendorAUserId, order.vendorOrders[0].id)).rejects.toThrow(/PAID/);

      const attempt = (await initiate(order.id).expect(201)).body.data;
      const result = (await resolve(attempt.attemptId, 'SUCCESS').expect(201)).body.data;
      expect(result).toMatchObject({ outcome: 'CAPTURED', paymentStatus: 'PAID', orderStatus: 'PAID', orderPaymentStatus: 'SUCCEEDED' });

      const [capture] = await captures(attempt.paymentId);
      expect(Number(capture!.amountVnd)).toBe(order.totalVnd);
      expect((await orderOf(order.id)).vendorOrders.every((vo) => vo.status === 'PAID')).toBe(true);

      await vendorOrders.prepareOrder(vendorAUserId, order.vendorOrders[0].id);
      expect((await orderOf(order.id)).status).toBe('PROCESSING');
    });

    it('[14,15] Scenario B: thất bại giữ nguyên đơn và tồn kho, thử lại bằng khóa mới', async () => {
      const reservedBefore = await reservedOf(stockA);
      const order = await inStockOrder();
      const first = (await initiate(order.id).expect(201)).body.data;
      expect((await resolve(first.attemptId, 'FAILURE').expect(201)).body.data).toMatchObject({ outcome: 'FAILED', attemptStatus: 'FAILED', paymentStatus: 'UNPAID', orderStatus: 'PENDING_PAYMENT' });
      expect(await reservedOf(stockA)).toBe(reservedBefore + 2);
      await resolve(first.attemptId, 'SUCCESS').expect(409);

      const second = (await initiate(order.id).expect(201)).body.data;
      expect(second.attemptId).not.toBe(first.attemptId);
      expect((await resolve(second.attemptId, 'SUCCESS').expect(201)).body.data.orderStatus).toBe('PAID');
      expect(await captures(first.paymentId)).toHaveLength(1);
    });

    it('[19] Kết quả thành công trùng không tạo khoản thu thứ hai', async () => {
      const { attempt, paymentId } = await paidOrder();
      expect((await resolve(attempt.attemptId, 'SUCCESS').expect(201)).body.data.outcome).toBe('DUPLICATE');
      const different = await processing.processVerifiedResult(
        { provider: 'MOCK', providerEventId: `other-${randomUUID()}`, providerReference: attempt.paymentReference, providerTransactionId: `mock-txn-${attempt.paymentReference}`, outcome: 'SUCCESS', amountVnd: attempt.amountVnd, occurredAt: new Date() },
        { type: 'SYSTEM', userId: null },
      );
      expect(different.outcome).toBe('IGNORED');
      expect(await captures(paymentId)).toHaveLength(1);
    });

    it('thành công đồng thời trên cùng attempt chỉ ghi một khoản thu', async () => {
      const order = await inStockOrder();
      const attempt = (await initiate(order.id).expect(201)).body.data;
      const results = await Promise.all([resolve(attempt.attemptId, 'SUCCESS'), resolve(attempt.attemptId, 'SUCCESS')]);
      expect(results.map((r) => r.status)).toEqual([201, 201]);
      expect(results.map((r) => r.body.data.outcome).sort()).toEqual(['CAPTURED', 'DUPLICATE']);
      expect(await captures(attempt.paymentId)).toHaveLength(1);
    });

    it('[20,21] Scenario D: tiền về sau khi hết hạn được ghi đối soát, không hồi sinh đơn', async () => {
      const reservedBefore = await reservedOf(stockA);
      const order = await inStockOrder();
      const attempt = (await initiate(order.id).expect(201)).body.data;
      const expired = (await api().post(`/api/v1/dev/mock-payments/orders/${order.id}/expire-now`).set(bearer(buyerToken)).expect(201)).body.data;
      expect(expired).toMatchObject({ status: 'PAYMENT_EXPIRED', paymentStatus: 'EXPIRED' });
      expect(await reservedOf(stockA)).toBe(reservedBefore);
      expect((await prisma.paymentAttempt.findUniqueOrThrow({ where: { id: attempt.attemptId } })).status).toBe('EXPIRED');
      expect((await paymentOf(attempt.paymentId)).status).toBe('CLOSED');

      const late = (await resolve(attempt.attemptId, 'SUCCESS').expect(201)).body.data;
      expect(late).toMatchObject({ outcome: 'RECONCILIATION_REQUIRED', orderStatus: 'PAYMENT_EXPIRED', orderPaymentStatus: 'REFUND_REQUIRED', paymentStatus: 'REFUND_REQUIRED', requiresReconciliation: true });
      expect(await reservedOf(stockA)).toBe(reservedBefore);
      expect(await captures(attempt.paymentId)).toHaveLength(1);
      expect(await prisma.paymentAllocation.count({ where: { paymentId: attempt.paymentId } })).toBe(0);
      expect((await orderOf(order.id)).vendorOrders.every((vo) => vo.status === 'CANCELLED')).toBe(true);

      const detail = (await api().get(`/api/v1/admin/payments/${attempt.paymentId}`).set(bearer(adminToken)).expect(200)).body.data;
      expect(detail).toMatchObject({ requiresReconciliation: true, reconciliationReason: 'LATE_SUCCESS_ORDER_NOT_PAYABLE' });
      expect(detail.events.some((e: any) => e.processingStatus === 'RECONCILIATION_REQUIRED')).toBe(true);

      const refund = (await api().post(`/api/v1/admin/payments/${attempt.paymentId}/refunds`).set(bearer(adminToken)).set('Idempotency-Key', randomUUID()).send({ reason: 'Hoàn khoản thu ngoài hạn' }).expect(201)).body.data;
      expect(refund.status).toBe('SUCCEEDED');
      expect(await paymentOf(attempt.paymentId)).toMatchObject({ status: 'REFUNDED', requiresReconciliation: false });
      expect((await orderOf(order.id)).status).toBe('PAYMENT_EXPIRED');
    });

    it('tiền về sau hạn nhưng đơn chưa được quét: không chuyển PAID và không bị quét ghi đè nghĩa vụ hoàn tiền', async () => {
      const order = await inStockOrder();
      const attempt = (await initiate(order.id).expect(201)).body.data;
      await prisma.parentOrder.update({ where: { id: order.id }, data: { paymentExpiresAt: new Date(Date.now() - 1000) } });
      const late = (await resolve(attempt.attemptId, 'SUCCESS').expect(201)).body.data;
      expect(late).toMatchObject({ outcome: 'RECONCILIATION_REQUIRED', orderStatus: 'PENDING_PAYMENT', orderPaymentStatus: 'REFUND_REQUIRED' });
      await expiry.processExpiredPaymentOrders();
      expect(await orderOf(order.id)).toMatchObject({ status: 'PAYMENT_EXPIRED', paymentStatus: 'REFUND_REQUIRED' });
      expect((await paymentOf(attempt.paymentId)).status).toBe('REFUND_REQUIRED');
    });

    it('[22] Sai số tiền bị gắn cờ đối soát, không chuyển PAID', async () => {
      const order = await inStockOrder();
      const attempt = (await initiate(order.id).expect(201)).body.data;
      const result = await processing.processVerifiedResult(
        { provider: 'MOCK', providerEventId: `wrong-${randomUUID()}`, providerReference: attempt.paymentReference, providerTransactionId: `mock-txn-${attempt.paymentReference}`, outcome: 'SUCCESS', amountVnd: attempt.amountVnd - 1000, occurredAt: new Date() },
        { type: 'SYSTEM', userId: null },
      );
      expect(result).toMatchObject({ outcome: 'RECONCILIATION_REQUIRED', orderStatus: 'PENDING_PAYMENT', requiresReconciliation: true, attemptStatus: 'FAILED' });
      expect(await captures(attempt.paymentId)).toHaveLength(0);
    });

    it('[23] Thanh toán và hết hạn đồng thời luôn để lại trạng thái nhất quán', async () => {
      for (let round = 0; round < 3; round++) {
        const reservedBefore = await reservedOf(stockB);
        const order = await createOrder([{ productId: stockB, quantity: 1 }]);
        const attempt = (await initiate(order.id).expect(201)).body.data;
        await prisma.parentOrder.update({ where: { id: order.id }, data: { paymentExpiresAt: new Date(Date.now() + 40 * round) } });
        await Promise.all([resolve(attempt.attemptId, 'SUCCESS').expect(201), expiry.processExpiredPaymentOrders()]);
        await expiry.processExpiredPaymentOrders();

        const final = await orderOf(order.id);
        const payment = await paymentOf(attempt.paymentId);
        expect(await captures(attempt.paymentId)).toHaveLength(1);
        if (final.status === 'PAID') {
          expect(payment.status).toBe('PAID');
          expect(final.paymentStatus).toBe('SUCCEEDED');
          expect(await reservedOf(stockB)).toBe(reservedBefore + 1);
        } else {
          expect(final.status).toBe('PAYMENT_EXPIRED');
          expect(payment.status).toBe('REFUND_REQUIRED');
          expect(final.paymentStatus).toBe('REFUND_REQUIRED');
          expect(await reservedOf(stockB)).toBe(reservedBefore);
          expect(final.vendorOrders.every((vo) => vo.status === 'CANCELLED')).toBe(true);
        }
      }
    });

    it('[24] Kết quả thất bại sau khi đã thành công không hoàn tác giao dịch', async () => {
      const { order, attempt, paymentId } = await paidOrder();
      expect((await resolve(attempt.attemptId, 'FAILURE').expect(201)).body.data).toMatchObject({ outcome: 'IGNORED', attemptStatus: 'SUCCEEDED', paymentStatus: 'PAID', orderStatus: 'PAID' });
      expect((await orderOf(order.id)).status).toBe('PAID');
      expect(await captures(paymentId)).toHaveLength(1);
    });

    it('Attempt hết hạn phía provider không làm hủy đơn; PENDING không đổi trạng thái', async () => {
      const order = await inStockOrder();
      const attempt = (await initiate(order.id).expect(201)).body.data;
      expect((await resolve(attempt.attemptId, 'PENDING').expect(201)).body.data).toMatchObject({ outcome: 'PENDING', attemptStatus: 'PENDING' });
      expect((await resolve(attempt.attemptId, 'EXPIRED').expect(201)).body.data).toMatchObject({ outcome: 'EXPIRED', attemptStatus: 'EXPIRED', orderStatus: 'PENDING_PAYMENT', paymentStatus: 'UNPAID' });
      const next = (await initiate(order.id).expect(201)).body.data;
      expect(next.attemptId).not.toBe(attempt.attemptId);
    });

    it('Hai khoản thu từ hai attempt khác nhau: DB và logic chỉ giữ một, khoản sau bị gắn cờ đối soát', async () => {
      const order = await inStockOrder();
      const first = (await initiate(order.id).expect(201)).body.data;
      await resolve(first.attemptId, 'EXPIRED').expect(201);
      const second = (await initiate(order.id).expect(201)).body.data;
      await resolve(second.attemptId, 'SUCCESS').expect(201);
      const result = (await resolve(first.attemptId, 'SUCCESS').expect(201)).body.data;
      expect(result).toMatchObject({ outcome: 'RECONCILIATION_REQUIRED', requiresReconciliation: true, orderStatus: 'PAID' });
      expect(await captures(first.paymentId)).toHaveLength(1);

      await expect(
        prisma.paymentTransaction.create({
          data: { paymentId: first.paymentId, provider: 'MOCK', providerTransactionId: `forced-${randomUUID()}`, transactionType: 'PAYMENT_CAPTURE', amountVnd: 1n, status: 'SUCCEEDED', occurredAt: new Date() },
        }),
      ).rejects.toThrow();

      await api().post(`/api/v1/admin/payments/${first.paymentId}/reconcile`).set(bearer(adminToken)).send({}).expect(400);
      const reconciled = (await api().post(`/api/v1/admin/payments/${first.paymentId}/reconcile`).set(bearer(adminToken)).send({ reason: 'Đã kiểm tra với provider' }).expect(201)).body.data;
      expect(reconciled).toMatchObject({ requiresReconciliation: false, status: 'PAID' });
      await api().post(`/api/v1/admin/payments/${first.paymentId}/reconcile`).set(bearer(adminToken)).send({ reason: 'lần hai' }).expect(409);
    });

    it('Buyer hủy đơn khi còn attempt đang mở: đóng attempt, Payment CLOSED, tiền về sau đó phải đối soát', async () => {
      const order = await inStockOrder();
      const attempt = (await initiate(order.id).expect(201)).body.data;
      await orders.cancelOrderByBuyer(buyerId, order.id, {});
      expect((await paymentOf(attempt.paymentId)).status).toBe('CLOSED');
      const late = (await resolve(attempt.attemptId, 'SUCCESS').expect(201)).body.data;
      expect(late).toMatchObject({ outcome: 'RECONCILIATION_REQUIRED', orderStatus: 'CANCELLED' });
    });
  });

  describe('12.3 phân bổ theo nhà cung cấp', () => {
    it('[26-32] Scenario F: phân bổ đúng từng Vendor, không tự SETTLED và không đổi theo giá mới', async () => {
      const volatile = await makeProduct(vendorBId, { price: 30_000, stock: 100 });
      const { order, paymentId } = await paidOrder([{ productId: stockA, quantity: 2 }, { productId: volatile, quantity: 1 }]);
      expect(order.vendorOrders).toHaveLength(2);
      expect(await captures(paymentId)).toHaveLength(1);

      const allocations = await prisma.paymentAllocation.findMany({ where: { paymentId }, include: { vendorOrder: true } });
      expect(allocations).toHaveLength(2);
      expect(allocations.reduce((sum, a) => sum + Number(a.totalAllocatedVnd), 0)).toBe(order.totalVnd);

      const ofVendor = (vendorId: string) => allocations.find((a) => a.vendorOrder.vendorId === vendorId)!;
      expect(Number(ofVendor(vendorAId).merchandiseAmountVnd)).toBe(100_000);
      expect(Number(ofVendor(vendorBId).merchandiseAmountVnd)).toBe(30_000);
      for (const allocation of allocations) {
        expect(allocation.shippingAmountVnd).toBe(allocation.vendorOrder.shippingFeeVnd);
        expect(allocation.totalAllocatedVnd).toBe(allocation.merchandiseAmountVnd + allocation.shippingAmountVnd);
      }

      await prisma.productRevision.updateMany({ where: { productId: volatile }, data: { unitPriceVnd: 99_000 } });
      const after = await prisma.paymentAllocation.findMany({ where: { paymentId } });
      expect(after.reduce((sum, a) => sum + Number(a.totalAllocatedVnd), 0)).toBe(order.totalVnd);
      expect(Number((await orderOf(order.id)).totalVnd)).toBe(order.totalVnd);

      const final = await orderOf(order.id);
      expect(final.vendorOrders.every((vo) => vo.status === 'PAID')).toBe(true);
      await expect(prisma.paymentAllocation.create({ data: { paymentId, vendorOrderId: order.vendorOrders[0].id, merchandiseAmountVnd: 1n, shippingAmountVnd: 0n, totalAllocatedVnd: 1n } })).rejects.toThrow();
    });
  });

  describe('12.4 hoàn tiền', () => {
    const adminRefund = (paymentId: string, key: string = randomUUID()) =>
      api().post(`/api/v1/admin/payments/${paymentId}/refunds`).set(bearer(adminToken)).set('Idempotency-Key', key).send({ reason: 'Admin hủy đơn đã thanh toán' });

    it('[33,38,41] Scenario E: Admin hủy đơn đã thanh toán rồi hoàn toàn bộ', async () => {
      const { order, paymentId } = await paidOrder();
      await adminRefund(paymentId).expect(409);
      await orders.cancelOrderByAdmin(adminId, order.id, 'Hết hàng');
      expect((await paymentOf(paymentId)).status).toBe('REFUND_REQUIRED');

      const refund = (await adminRefund(paymentId).expect(201)).body.data;
      expect(refund).toMatchObject({ status: 'SUCCEEDED', amountVnd: order.totalVnd, approvedByUserId: adminId });
      expect(refund.providerRefundReference).toMatch(/^mock-rfd-/);
      expect((await paymentOf(paymentId)).status).toBe('REFUNDED');
      expect((await orderOf(order.id)).paymentStatus).toBe('REFUNDED');

      expect(await prisma.paymentRefundAllocation.count({ where: { refundId: refund.id } })).toBe(1);
      const transactions = await prisma.paymentTransaction.findMany({ where: { paymentId } });
      expect(transactions.map((t) => t.transactionType).sort()).toEqual(['PAYMENT_CAPTURE', 'PAYMENT_REFUND']);
      expect(await prisma.paymentAllocation.count({ where: { paymentId } })).toBe(1);

      const trail = (await api().get(`/api/v1/admin/payments/${paymentId}/audit-trail`).set(bearer(adminToken)).expect(200)).body.data;
      const actions = trail.map((event: any) => event.action);
      for (const action of ['PAYMENT_INITIATED', 'PAYMENT_SUCCEEDED', 'ORDER_CLOSED', 'REFUND_REQUESTED', 'REFUND_SUCCEEDED']) expect(actions).toContain(action);
    });

    it('[34] Hoàn tiền thất bại không ghi REFUNDED và thử lại được', async () => {
      const { order, paymentId } = await paidOrder();
      await orders.cancelOrderByAdmin(adminId, order.id, 'Hết hàng');
      const pending = await refunds.createApprovedRefund({ paymentId, refundReference: `fail-${randomUUID()}`, amountVnd: order.totalVnd, reason: 'Thử lỗi', approvedByUserId: adminId, actor: { type: 'ADMIN', userId: adminId } });

      const failed = (await api().post(`/api/v1/dev/mock-payments/refunds/${pending.id}/execute`).set(bearer(adminToken)).send({ result: 'FAILURE' }).expect(201)).body.data;
      expect(failed).toMatchObject({ status: 'FAILED', failureCode: 'MOCK_REFUND_DECLINED', executionCount: 1 });
      expect((await paymentOf(paymentId)).status).toBe('REFUND_REQUIRED');
      expect((await orderOf(order.id)).paymentStatus).toBe('REFUND_REQUIRED');

      const retried = (await api().post(`/api/v1/admin/payments/refunds/${pending.id}/retry`).set(bearer(adminToken)).expect(201)).body.data;
      expect(retried).toMatchObject({ status: 'SUCCEEDED', executionCount: 2, failureCode: null });
      expect((await paymentOf(paymentId)).status).toBe('REFUNDED');

      const again = (await api().post(`/api/v1/admin/payments/refunds/${pending.id}/retry`).set(bearer(adminToken)).expect(201)).body.data;
      expect(again.executionCount).toBe(2);
      expect(await prisma.paymentTransaction.count({ where: { refundId: pending.id, status: 'SUCCEEDED' } })).toBe(1);
    });

    it('[35] Hoàn trùng và đồng thời không tạo hai lần hoàn', async () => {
      const sameKey = await paidOrder();
      await orders.cancelOrderByAdmin(adminId, sameKey.order.id, 'Hết hàng');
      const key = randomUUID();
      const results = await Promise.all([adminRefund(sameKey.paymentId, key), adminRefund(sameKey.paymentId, key)]);
      expect(results.map((r) => r.status)).toEqual([201, 201]);
      expect(results[0]!.body.data.id).toBe(results[1]!.body.data.id);
      expect(await prisma.paymentTransaction.count({ where: { paymentId: sameKey.paymentId, transactionType: 'PAYMENT_REFUND', status: 'SUCCEEDED' } })).toBe(1);

      const differentKeys = await paidOrder();
      await orders.cancelOrderByAdmin(adminId, differentKeys.order.id, 'Hết hàng');
      const raced = await Promise.all([adminRefund(differentKeys.paymentId), adminRefund(differentKeys.paymentId)]);
      expect(raced.map((r) => r.status).sort()).toEqual([201, 409]);
      expect(await prisma.paymentRefund.count({ where: { paymentId: differentKeys.paymentId } })).toBe(1);
    });

    it('[36,37] Hoàn một phần qua service nội bộ, không vượt quá số đã thu hoặc số đã phân bổ', async () => {
      const volatile = await makeProduct(vendorBId, { price: 30_000, stock: 100 });
      const { order, paymentId } = await paidOrder([{ productId: stockA, quantity: 2 }, { productId: volatile, quantity: 1 }]);
      const actor = { type: 'ADMIN', userId: adminId };
      const [voA, voB] = [order.vendorOrders.find((v: any) => v.vendorId === vendorAId), order.vendorOrders.find((v: any) => v.vendorId === vendorBId)];
      const base = { paymentId, reason: 'Module 8 phê duyệt', approvedByUserId: adminId, actor };

      await expect(refunds.createApprovedRefund({ ...base, refundReference: `p-${randomUUID()}`, amountVnd: 10_000 })).rejects.toThrow(/từng đơn con/);
      await expect(refunds.createApprovedRefund({ ...base, refundReference: `p-${randomUUID()}`, amountVnd: order.totalVnd + 1 })).rejects.toThrow(/vượt quá/);
      await expect(refunds.createApprovedRefund({ ...base, refundReference: `p-${randomUUID()}`, amountVnd: 0 })).rejects.toThrow(/lớn hơn 0/);
      await expect(refunds.createApprovedRefund({ ...base, refundReference: `p-${randomUUID()}`, amountVnd: voB.totalVnd + 1, vendorOrderShares: [{ vendorOrderId: voB.id, amountVnd: voB.totalVnd + 1 }] })).rejects.toThrow(/vượt quá/);

      const partial = await refunds.createApprovedRefund({ ...base, refundReference: `p-${randomUUID()}`, amountVnd: 10_000, vendorOrderShares: [{ vendorOrderId: voA.id, amountVnd: 10_000 }] });
      await refunds.executeRefund(partial.id, actor);
      expect((await paymentOf(paymentId)).status).toBe('PARTIALLY_REFUNDED');
      expect((await orderOf(order.id)).paymentStatus).toBe('SUCCEEDED');

      const detail = (await api().get(`/api/v1/admin/payments/${paymentId}`).set(bearer(adminToken)).expect(200)).body.data;
      expect(detail.financialSummary).toMatchObject({ capturedVnd: order.totalVnd, refundedVnd: 10_000, remainingRefundableVnd: order.totalVnd - 10_000 });

      await expect(refunds.createApprovedRefund({ ...base, refundReference: `p-${randomUUID()}`, amountVnd: order.totalVnd - 9_999 })).rejects.toThrow(/vượt quá/);
      const rest = await refunds.createApprovedRefund({ ...base, refundReference: `p-${randomUUID()}`, amountVnd: order.totalVnd - 10_000 });
      await refunds.executeRefund(rest.id, actor);
      expect((await paymentOf(paymentId)).status).toBe('REFUNDED');
      expect(await prisma.paymentAllocation.count({ where: { paymentId } })).toBe(2);
    });

    it('[39,40] Buyer không tự hoàn được; không hoàn được đơn chưa thanh toán', async () => {
      const { paymentId } = await paidOrder();
      await api().post(`/api/v1/admin/payments/${paymentId}/refunds`).set(bearer(buyerToken)).set('Idempotency-Key', randomUUID()).send({ reason: 'x' }).expect(403);

      const unpaid = await inStockOrder();
      const attempt = (await initiate(unpaid.id).expect(201)).body.data;
      await expect(refunds.createApprovedRefund({ paymentId: attempt.paymentId, refundReference: `u-${randomUUID()}`, amountVnd: 1000, reason: 'x', approvedByUserId: adminId, actor: { type: 'ADMIN', userId: adminId } })).rejects.toThrow(/chưa thanh toán/);
    });
  });

  describe('12.5 bảo mật', () => {
    it('[44,45,46,48] Không xem được thanh toán của người khác, không có API tự đổi trạng thái, không lộ dữ liệu nhạy cảm', async () => {
      const { order, paymentId, attempt } = await paidOrder();
      for (const token of [otherBuyerToken, vendorToken]) {
        await api().get(`/api/v1/payments/orders/${order.id}`).set(bearer(token)).expect(403);
        await api().get(`/api/v1/payments/${paymentId}/attempts`).set(bearer(token)).expect(403);
        await api().get(`/api/v1/payments/${paymentId}/transactions`).set(bearer(token)).expect(403);
      }
      await api().get('/api/v1/admin/payments').set(bearer(vendorToken)).expect(403);
      await api().get(`/api/v1/admin/payments/${paymentId}`).set(bearer(buyerToken)).expect(403);
      await resolve(attempt.attemptId, 'SUCCESS', otherBuyerToken).expect(403);
      await resolve(attempt.attemptId, 'SUCCESS', vendorToken).expect(403);
      await api().patch(`/api/v1/payments/${paymentId}`).set(bearer(buyerToken)).send({ status: 'REFUNDED' }).expect(404);
      await api().post(`/api/v1/orders/${order.id}/mark-paid`).set(bearer(buyerToken)).expect(404);

      const view = (await api().get(`/api/v1/payments/orders/${order.id}`).set(bearer(buyerToken)).expect(200)).body.data;
      expect(view).toMatchObject({ status: 'PAID', amountVnd: order.totalVnd, paymentId, remainingSeconds: 0, refund: { refundedVnd: 0, pendingRefundVnd: 0 } });
      expect((await api().get(`/api/v1/payments/${paymentId}/attempts`).set(bearer(buyerToken)).expect(200)).body.data).toHaveLength(1);
      const transactions = (await api().get(`/api/v1/payments/${paymentId}/transactions`).set(bearer(buyerToken)).expect(200)).body.data;
      expect(transactions[0]).toMatchObject({ transactionType: 'PAYMENT_CAPTURE', status: 'SUCCEEDED' });
      const serialized = JSON.stringify({ view, transactions });
      expect(serialized).not.toMatch(/passwordHash|idempotencyKey|metadata|buyerId/);
    });

    it('[47] Không có phương thức thu tiền mặt khi nhận hàng', () => {
      expect(Object.keys(PaymentProviderCode)).not.toContain('COD');
    });

    it('Tham số không phải UUID trả 400 thay vì lỗi hệ thống', async () => {
      await initiate('not-a-uuid').expect(400);
      await api().get('/api/v1/admin/payments/not-a-uuid').set(bearer(adminToken)).expect(400);
    });

    it('Admin lọc được danh sách thanh toán', async () => {
      const { order, paymentId } = await paidOrder();
      const filtered = (await api().get(`/api/v1/admin/payments?orderNumber=${order.orderNumber}&status=PAID`).set(bearer(adminToken)).expect(200)).body.data;
      expect(filtered.items.map((item: any) => item.id)).toEqual([paymentId]);
      const flagged = (await api().get('/api/v1/admin/payments?requiresReconciliation=true&limit=5').set(bearer(adminToken)).expect(200)).body.data;
      expect(flagged.items.every((item: any) => item.requiresReconciliation)).toBe(true);
    });
  });

  describe('12.6 hồi quy Module 5', () => {
    it('[53] Hủy đơn chưa thanh toán vẫn giải phóng tồn kho đúng một lần', async () => {
      const reservedBefore = await reservedOf(stockB);
      const order = await createOrder([{ productId: stockB, quantity: 4 }]);
      expect(await reservedOf(stockB)).toBe(reservedBefore + 4);
      await orders.cancelOrderByBuyer(buyerId, order.id, {});
      expect(await reservedOf(stockB)).toBe(reservedBefore);
      await expect(orders.cancelOrderByBuyer(buyerId, order.id, {})).rejects.toThrow();
      expect(await reservedOf(stockB)).toBe(reservedBefore);
    });

    it('[53] Hai Vendor xác nhận PREORDER đồng thời vẫn mở thanh toán', async () => {
      const preorderB = await makeProduct(vendorBId, { price: 25_000, stock: 0, preorder: true });
      const order = await createOrder([{ productId: preorderA, quantity: 1 }, { productId: preorderB, quantity: 1 }]);
      const estimatedReadyAt = new Date(Date.now() + 86_400_000).toISOString();
      const byVendor = (vendorId: string) => order.vendorOrders.find((v: any) => v.vendorId === vendorId).id;
      await Promise.all([
        vendorOrders.confirmPreorder(vendorAUserId, byVendor(vendorAId), { estimatedReadyAt }),
        vendorOrders.confirmPreorder(vendorBUserId, byVendor(vendorBId), { estimatedReadyAt }),
      ]);
      expect((await orderOf(order.id)).status).toBe('READY_FOR_PAYMENT');
    });

    it('[53] Vendor từ chối PREORDER: đơn bị hủy, không thanh toán được và không có giao dịch', async () => {
      const order = await createOrder([{ productId: preorderA, quantity: 1 }]);
      await vendorOrders.rejectPreorder(vendorAUserId, order.vendorOrders[0].id, { reason: 'Không đủ nguồn cung' });
      expect((await initiate(order.id).expect(409)).body.error.code).toBe('PAYMENT_NOT_ALLOWED');
      expect(await prisma.payment.count({ where: { parentOrderId: order.id } })).toBe(0);
    });
  });
});
