import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as argon2 from 'argon2';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addDays, isoWeekday, toDbDate, vietnamToday } from '../src/common/utils/vietnam-date.js';
import type { PrismaService as PrismaServiceType } from '../src/database/prisma.service.js';
import {
  AccountStatus,
  AgreementDocumentType,
  AgreementTemplateStatus,
  BuyerType,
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

suite('Đơn định kỳ (PostgreSQL E2E)', () => {
  let app: INestApplication;
  let prisma: PrismaServiceType;
  let recurring: any;

  const suffix = Date.now();
  const tag = `recurring-e2e-${suffix}`;
  const password = 'DemoPass123!';
  const email = (name: string) => `${tag}-${name}@example.com`;
  const names = ['buyer', 'other-buyer', 'vendor', 'other-vendor'] as const;
  const tokens = {} as Record<(typeof names)[number], string>;
  let buyerId: string;
  let vendorId: string;
  let productId: string;

  const today = vietnamToday();
  const tomorrow = addDays(today, 1);

  const call = (who: (typeof names)[number], method: 'get' | 'post', path: string, body?: object) =>
    request(app.getHttpServer())[method](`/api/v1${path}`).set({ Authorization: `Bearer ${tokens[who]}` }).send(body);
  const createSchedule = (override: object = {}) =>
    call('buyer', 'post', '/recurring-orders', {
      productId,
      quantity: 10,
      weekdays: [isoWeekday(tomorrow)],
      intervalWeeks: 1,
      startDate: tomorrow,
      endDate: addDays(tomorrow, 14),
      deliveryAddress: ADDRESS,
      ...override,
    });
  const acceptedSchedule = async () => {
    const created = (await createSchedule().expect(201)).body.data;
    return (await call('vendor', 'post', `/vendor/recurring-orders/${created.id}/accept`).expect(201)).body.data;
  };
  const placeOrder = (quoteId: string, key: string = randomUUID()) =>
    call('buyer', 'post', '/orders', { checkoutQuoteId: quoteId }).set('Idempotency-Key', key);
  const quote = async (occurrenceId: string) =>
    (await call('buyer', 'post', `/recurring-orders/occurrences/${occurrenceId}/quote`).expect(201)).body.data;

  beforeAll(async () => {
    Object.assign(process.env, {
      DATABASE_URL: databaseUrl,
      DIRECT_URL: databaseUrl,
      JWT_ACCESS_SECRET: 'e2e-access-secret-at-least-32-characters',
      JWT_REFRESH_SECRET: 'e2e-refresh-secret-at-least-32-characters',
      PRIVATE_STORAGE_DIR: `storage/${tag}`,
      NODE_ENV: 'test',
      PAYMENT_PROVIDER: 'MOCK',
      ENABLE_MOCK_PAYMENT_ENDPOINTS: 'true',
      ORDER_EXPIRY_SWEEP_INTERVAL_SECONDS: '0',
      RECURRING_ORDER_SWEEP_INTERVAL_SECONDS: '0',
    });
    const [{ AppModule }, { PrismaService }, { RecurringOrdersService }] = await Promise.all([
      import('../src/app.module.js'),
      import('../src/database/prisma.service.js'),
      import('../src/modules/recurring-orders/recurring-orders.service.js'),
    ]);
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.getHttpAdapter().getInstance().set('json replacer', (_key: string, value: unknown) =>
      typeof value === 'bigint' ? Number(value) : value);
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    await app.init();
    prisma = app.get(PrismaService);
    recurring = app.get(RecurringOrdersService);

    const passwordHash = await argon2.hash(password);
    const template = await prisma.agreementTemplate.create({
      data: { documentType: AgreementDocumentType.VENDOR_COOPERATION_AGREEMENT, version: tag, templateFileKey: 'e2e', templateHash: 'a'.repeat(64), status: AgreementTemplateStatus.ACTIVE },
    });
    for (const name of names) {
      const isVendor = name.endsWith('vendor');
      const user = await prisma.user.create({
        data: {
          email: email(name),
          passwordHash,
          fullName: name,
          role: isVendor ? UserRole.VENDOR : UserRole.BUYER,
          accountStatus: AccountStatus.ACTIVE,
          ...(isVendor
            ? { vendorProfile: { create: { displayName: `Farm ${name}`, approvalStatus: VendorApprovalStatus.APPROVED } } }
            : { buyerProfile: { create: { buyerType: BuyerType.INDIVIDUAL } } }),
        },
        include: { vendorProfile: true },
      });
      if (name === 'buyer') buyerId = user.id;
      if (user.vendorProfile) {
        const id = user.vendorProfile.id;
        if (name === 'vendor') vendorId = id;
        const application = await prisma.vendorApplication.create({
          data: { vendorId: id, status: VendorApplicationStatus.APPROVED, approvedAt: new Date(), businessType: 'INDIVIDUAL_PRODUCER', legalName: name, displayName: name, province: 'Lâm Đồng' },
        });
        await prisma.vendorAgreement.create({
          data: { vendorId: id, applicationId: application.id, templateId: template.id, status: VendorAgreementStatus.SIGNED, agreementNumber: `${tag}-${name}`, snapshotFileKey: `${tag}-${name}`, snapshotHash: 'b'.repeat(64), effectiveFrom: new Date(Date.now() - 1000) },
        });
      }
      const login = await request(app.getHttpServer()).post('/api/v1/auth/login').send({ email: email(name), password });
      expect(login.status).toBeLessThan(300);
      tokens[name] = login.body.data.accessToken;
    }

    const category = await prisma.category.create({ data: { name: tag, slug: tag } });
    const product = await prisma.product.create({ data: { vendorId, sku: `R${suffix}`, slug: tag, visibility: ProductVisibility.ACTIVE } });
    productId = product.id;
    const revision = await prisma.productRevision.create({
      data: { productId, categoryId: category.id, revisionNumber: 1, status: ProductRevisionStatus.APPROVED, name: 'Cải thìa E2E', description: 'Sản phẩm kiểm thử đơn định kỳ', saleUnit: SaleUnit.KG, unitPriceVnd: 20_000, minimumOrderQuantity: 5, approvedAt: new Date() },
    });
    await prisma.product.update({ where: { id: productId }, data: { publishedRevisionId: revision.id } });
    await prisma.productInventory.create({ data: { productId, onHandQuantity: 1000 } });
  });

  // Chỉ xóa bản ghi do bộ kiểm thử này tạo.
  afterAll(async () => {
    if (prisma) {
      const parentOrder = { buyerId };
      await prisma.recurringOrderOccurrence.updateMany({ where: { recurringOrder: { buyerId } }, data: { parentOrderId: null } });
      await prisma.orderIdempotencyRecord.deleteMany({ where: { buyerId } });
      await prisma.inventoryReservation.deleteMany({ where: { productId } });
      await prisma.orderStatusHistory.deleteMany({ where: { OR: [{ parentOrder }, { vendorOrder: { parentOrder } }] } });
      await prisma.orderItem.deleteMany({ where: { productId } });
      await prisma.vendorOrder.deleteMany({ where: { parentOrder } });
      await prisma.parentOrder.deleteMany({ where: parentOrder });
      await prisma.checkoutQuoteItem.deleteMany({ where: { productId } });
      await prisma.checkoutQuoteVendorGroup.deleteMany({ where: { quote: { buyerId } } });
      await prisma.checkoutQuote.deleteMany({ where: { buyerId } });
      await prisma.recurringOrder.deleteMany({ where: { buyerId } });
      await prisma.cartItem.deleteMany({ where: { cart: { buyerId } } });
      await prisma.cart.deleteMany({ where: { buyerId } });
      await prisma.productInventory.deleteMany({ where: { productId } });
      await prisma.product.updateMany({ where: { id: productId }, data: { publishedRevisionId: null } });
      await prisma.productRevision.deleteMany({ where: { productId } });
      await prisma.product.deleteMany({ where: { id: productId } });
      await prisma.category.deleteMany({ where: { slug: tag } });
      await prisma.vendorAgreement.deleteMany({ where: { agreementNumber: { startsWith: tag } } });
      await prisma.agreementTemplate.deleteMany({ where: { version: tag } });
      const user = { email: { in: names.map(email) } };
      await prisma.vendorApplication.deleteMany({ where: { vendor: { user } } });
      await prisma.user.deleteMany({ where: user });
    }
    if (app) await app.close();
  });

  it('kiểm tra dữ liệu đầu vào khi lập lịch', async () => {
    await createSchedule({ startDate: today }).expect(400);
    await createSchedule({ weekdays: [] }).expect(400);
    await createSchedule({ weekdays: [8] }).expect(400);
    await createSchedule({ intervalWeeks: 3 }).expect(400);
    await createSchedule({ startDate: '2027-02-30' }).expect(400);
    await createSchedule({ quantity: 1.2345 }).expect(400);
    await createSchedule({ quantity: 4 }).expect(400);
    await createSchedule({ productId: randomUUID() }).expect(404);
    await call('vendor', 'post', '/recurring-orders', {}).expect(403);
  });

  it('Buyer lập lịch → Vendor nhận → mở kỳ → báo giá → đơn hàng, giỏ hàng giữ nguyên', async () => {
    await call('buyer', 'post', '/cart/items', { productId, quantity: 7 }).expect(201);
    const created = (await createSchedule().expect(201)).body.data;
    expect(created).toMatchObject({ status: 'PENDING_VENDOR', occurrences: [], nextDeliveryDate: null, referenceUnitPriceVnd: 20_000 });

    // Vendor khác không thấy và không phản hồi được; Vendor nhận lịch không thấy thông tin người nhận.
    expect((await call('other-vendor', 'get', '/vendor/recurring-orders').expect(200)).body.data.items).toEqual([]);
    await call('other-vendor', 'post', `/vendor/recurring-orders/${created.id}/accept`).expect(404);
    const vendorView = (await call('vendor', 'get', '/vendor/recurring-orders').expect(200)).body;
    expect(JSON.stringify(vendorView)).not.toMatch(/Người nhận E2E|0901234567|123 Đường E2E/);

    const accepted = (await call('vendor', 'post', `/vendor/recurring-orders/${created.id}/accept`).expect(201)).body.data;
    expect(accepted).toMatchObject({ status: 'ACTIVE', nextDeliveryDate: addDays(tomorrow, 7) });
    expect(accepted.occurrences).toMatchObject([{ deliveryDate: tomorrow, status: 'AWAITING_BUYER' }]);
    await call('vendor', 'post', `/vendor/recurring-orders/${created.id}/accept`).expect(409);

    // Giá đổi sau khi lập lịch: báo giá của kỳ dùng giá hiện tại.
    await prisma.productRevision.updateMany({ where: { productId }, data: { unitPriceVnd: 22_000 } });
    const occurrenceId = accepted.occurrences[0].id;
    await call('other-buyer', 'post', `/recurring-orders/occurrences/${occurrenceId}/quote`).expect(404);
    const occurrenceQuote = await quote(occurrenceId);
    expect(occurrenceQuote.merchandiseSubtotalVnd).toBe(220_000);
    expect(occurrenceQuote.deliveryAddress.deliveryNote).toContain('Đơn định kỳ, giao ngày');

    const order = (await placeOrder(occurrenceQuote.id).expect(201)).body.data;
    const listed = (await call('buyer', 'get', '/recurring-orders').expect(200)).body.data.items.find((item: any) => item.id === created.id);
    expect(listed).toMatchObject({ currentUnitPriceVnd: 22_000, issue: null });
    expect(listed.occurrences[0]).toMatchObject({ status: 'ORDERED', orderNumber: order.orderNumber });
    const sold = (await call('vendor', 'get', '/vendor/recurring-orders').expect(200)).body.data.items.find((item: any) => item.id === created.id);
    expect(sold.occurrences[0]).toMatchObject({ status: 'ORDERED', orderNumber: order.vendorOrders[0].orderNumber });
    expect(Number((await prisma.cartItem.findFirstOrThrow({ where: { cart: { buyerId } } })).quantity)).toBe(7);
    await prisma.productRevision.updateMany({ where: { productId }, data: { unitPriceVnd: 20_000 } });
  });

  it('hai báo giá đặt song song cho cùng một kỳ chỉ tạo một đơn và giữ kho một lần', async () => {
    const occurrenceId = (await acceptedSchedule()).occurrences[0].id;
    const reserved = async () => Number((await prisma.productInventory.findUniqueOrThrow({ where: { productId } })).reservedQuantity);
    const before = await reserved();
    const quotes = [await quote(occurrenceId), await quote(occurrenceId)];
    const statuses = (await Promise.all(quotes.map(({ id }) => placeOrder(id)))).map((response) => response.status).sort();
    expect(statuses).toEqual([201, 409]);
    expect(await reserved()).toBe(before + 10);
    await call('buyer', 'post', `/recurring-orders/occurrences/${occurrenceId}/quote`).expect(409);
  });

  it('nhiều tiến trình quét cùng lúc không tạo trùng kỳ', async () => {
    const schedule = await acceptedSchedule();
    const nextWeek = new Date(Date.now() + 7 * 86_400_000);
    await Promise.all([1, 2, 3, 4].map(() => recurring.processDue(nextWeek)));
    const occurrences = await prisma.recurringOrderOccurrence.findMany({ where: { recurringOrderId: schedule.id }, orderBy: { deliveryDate: 'asc' } });
    // Kỳ đầu đã qua ngày giao mà chưa xác nhận nên hết hạn; kỳ tuần sau được mở đúng một lần.
    expect(occurrences.map(({ deliveryDate, status }) => [deliveryDate, status])).toEqual([
      [toDbDate(tomorrow), 'EXPIRED'],
      [toDbDate(addDays(tomorrow, 7)), 'AWAITING_BUYER'],
    ]);
  });

  it('tạm dừng, chạy lại, bỏ qua kỳ và hủy lịch', async () => {
    const { id, occurrences } = await acceptedSchedule();
    await call('other-buyer', 'post', `/recurring-orders/${id}/pause`).expect(404);
    expect((await call('buyer', 'post', `/recurring-orders/${id}/pause`).expect(201)).body.data).toMatchObject({ status: 'PAUSED', nextDeliveryDate: null });
    await call('buyer', 'post', `/recurring-orders/${id}/pause`).expect(409);

    const resumed = (await call('buyer', 'post', `/recurring-orders/${id}/resume`).expect(201)).body.data;
    expect(resumed.status).toBe('ACTIVE');
    expect(resumed.occurrences).toHaveLength(1);

    const skipped = (await call('buyer', 'post', `/recurring-orders/occurrences/${occurrences[0].id}/skip`).expect(201)).body.data;
    expect(skipped.occurrences[0].status).toBe('SKIPPED');
    await call('buyer', 'post', `/recurring-orders/occurrences/${occurrences[0].id}/skip`).expect(409);

    const other = await acceptedSchedule();
    const pendingQuote = await quote(other.occurrences[0].id);
    const cancelled = (await call('buyer', 'post', `/recurring-orders/${other.id}/cancel`).expect(201)).body.data;
    expect(cancelled).toMatchObject({ status: 'CANCELLED', occurrences: [{ status: 'SKIPPED' }] });
    // Báo giá lấy trước khi hủy không còn đặt được.
    await placeOrder(pendingQuote.id).expect(409);
  });

  it('Vendor từ chối kèm lý do và Buyer thấy lý do thiếu hàng', async () => {
    const created = (await createSchedule().expect(201)).body.data;
    await call('vendor', 'post', `/vendor/recurring-orders/${created.id}/reject`, {}).expect(400);
    await call('vendor', 'post', `/vendor/recurring-orders/${created.id}/reject`, { reason: 'Không đủ sản lượng' }).expect(201);
    const { id } = await acceptedSchedule();
    await prisma.productInventory.update({ where: { productId }, data: { onHandQuantity: 0, reservedQuantity: 0 } });
    const items = (await call('buyer', 'get', '/recurring-orders').expect(200)).body.data.items;
    expect(items.find((item: any) => item.id === created.id)).toMatchObject({ status: 'REJECTED', rejectionReason: 'Không đủ sản lượng' });
    const waiting = items.find((item: any) => item.id === id);
    expect(waiting.issue).toContain('không đủ tồn kho');
    await call('buyer', 'post', `/recurring-orders/occurrences/${waiting.occurrences[0].id}/quote`).expect(409);
  });
});
