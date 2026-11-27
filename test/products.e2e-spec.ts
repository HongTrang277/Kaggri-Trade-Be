import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as argon2 from 'argon2';
import request from 'supertest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PrismaService as PrismaServiceType } from '../src/database/prisma.service.js';
import { AccountStatus, AgreementDocumentType, AgreementTemplateStatus, UserRole, VendorAgreementStatus, VendorApplicationStatus, VendorApprovalStatus } from '../src/generated/prisma/enums.js';

import { testDatabaseUrl } from './test-database.js';
const databaseUrl = testDatabaseUrl();
const suite = databaseUrl ? describe : describe.skip;
suite('Products and inventory (PostgreSQL E2E)', () => {
  let app: INestApplication; let prisma: PrismaServiceType; let vendorToken: string; let adminToken: string;
  const suffix = Date.now(); const vendorEmail = `product-vendor-${suffix}@example.com`; const adminEmail = `product-admin-${suffix}@example.com`; const password = 'DemoPass123!';
  beforeAll(async () => {
    process.env.DATABASE_URL = databaseUrl!; process.env.DIRECT_URL = databaseUrl!; process.env.JWT_ACCESS_SECRET = 'e2e-access-secret-at-least-32-characters'; process.env.JWT_REFRESH_SECRET = 'e2e-refresh-secret-at-least-32-characters'; process.env.PRIVATE_STORAGE_DIR = `storage/e2e-products-${suffix}`;
    const [{ AppModule }, { PrismaService }] = await Promise.all([import('../src/app.module.js'), import('../src/database/prisma.service.js')]);
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile(); app = module.createNestApplication(); app.setGlobalPrefix('api/v1'); app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true })); await app.init(); prisma = app.get(PrismaService);
    const hash = await argon2.hash(password);
    await prisma.user.create({ data: { email: adminEmail, passwordHash: hash, fullName: 'Product Admin', role: UserRole.ADMIN, accountStatus: AccountStatus.ACTIVE } });
    const vendor = await prisma.user.create({ data: { email: vendorEmail, passwordHash: hash, fullName: 'Product Vendor', role: UserRole.VENDOR, accountStatus: AccountStatus.ACTIVE, vendorProfile: { create: { displayName: 'E2E Farm', approvalStatus: VendorApprovalStatus.APPROVED } } }, include: { vendorProfile: true } });
    const application = await prisma.vendorApplication.create({ data: { vendorId: vendor.vendorProfile!.id, status: VendorApplicationStatus.APPROVED, approvedAt: new Date(), businessType: 'INDIVIDUAL_PRODUCER', legalName: 'E2E Farm', displayName: 'E2E Farm', province: 'Lâm Đồng' } });
    const template = await prisma.agreementTemplate.create({ data: { documentType: AgreementDocumentType.VENDOR_COOPERATION_AGREEMENT, version: `e2e-product-${suffix}`, templateFileKey: 'e2e', templateHash: 'a'.repeat(64), status: AgreementTemplateStatus.ACTIVE } });
    await prisma.vendorAgreement.create({ data: { vendorId: vendor.vendorProfile!.id, applicationId: application.id, templateId: template.id, status: VendorAgreementStatus.SIGNED, agreementNumber: `E2E-P-${suffix}`, snapshotFileKey: `e2e-${suffix}`, snapshotHash: 'b'.repeat(64), effectiveFrom: new Date(Date.now() - 1000) } });
    adminToken = (await request(app.getHttpServer()).post('/api/v1/auth/login').send({ email: adminEmail, password })).body.data.accessToken; vendorToken = (await request(app.getHttpServer()).post('/api/v1/auth/login').send({ email: vendorEmail, password })).body.data.accessToken;
  });
  afterAll(async () => {
    if (prisma) {
      const vendor = await prisma.user.findUnique({ where: { email: vendorEmail }, select: { id: true } });
      if (vendor) await prisma.debtAuditEvent.deleteMany({ where: { actorUserId: vendor.id } });
      await prisma.salesPaymentPolicyVersion.deleteMany({ where: { vendor: { user: { email: vendorEmail } } } });
    }
    if (prisma) { await prisma.inventoryAdjustment.deleteMany(); await prisma.productReview.deleteMany(); await prisma.productImage.deleteMany(); await prisma.productInventory.deleteMany(); await prisma.product.updateMany({ data: { publishedRevisionId: null } }); await prisma.productRevision.deleteMany(); await prisma.product.deleteMany(); await prisma.category.deleteMany({ where: { slug: `e2e-vegetables-${suffix}` } }); await prisma.vendorAgreement.deleteMany({ where: { agreementNumber: `E2E-P-${suffix}` } }); await prisma.agreementTemplate.deleteMany({ where: { version: `e2e-product-${suffix}` } }); await prisma.vendorApplication.deleteMany({ where: { vendor: { user: { email: vendorEmail } } } }); await prisma.user.deleteMany({ where: { email: { in: [vendorEmail, adminEmail] } } }); } if (app) await app.close();
  });
  it('draft → stock → approval → catalog → approved price revision', async () => {
    const category = (await request(app.getHttpServer()).post('/api/v1/admin/categories').set('Authorization', `Bearer ${adminToken}`).send({ name: 'Rau E2E', slug: `e2e-vegetables-${suffix}` }).expect(201)).body.data;
    const product = (await request(app.getHttpServer()).post('/api/v1/vendor/products').set('Authorization', `Bearer ${vendorToken}`).send({ name: 'Cà chua E2E', categoryId: category.id, description: 'Sản phẩm kiểm thử', saleUnit: 'KG', unitPriceVnd: 32000, minimumOrderQuantity: 5, originProvince: 'Lâm Đồng' }).expect(201)).body.data;
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
    const image = (await request(app.getHttpServer()).post(`/api/v1/vendor/products/${product.id}/images`).set('Authorization', `Bearer ${vendorToken}`).attach('file', png, 'tomato.png').expect(201)).body.data;
    await request(app.getHttpServer()).get(`/api/v1/products/${product.id}/images/${image.id}`).expect(404);
    await request(app.getHttpServer()).patch(`/api/v1/vendor/products/${product.id}/preorder`).set('Authorization', `Bearer ${vendorToken}`).send({ preorderEnabled: true, preorderLeadDays: 3 }).expect(200);
    await request(app.getHttpServer()).patch(`/api/v1/vendor/products/${product.id}/inventory`).set('Authorization', `Bearer ${vendorToken}`).send({ changeQuantity: 100, reason: 'Nhập kho E2E' }).expect(200);
    const pending = (await request(app.getHttpServer()).post(`/api/v1/vendor/products/${product.id}/submit`).set('Authorization', `Bearer ${vendorToken}`).expect(201)).body.data;
    await request(app.getHttpServer()).patch(`/api/v1/vendor/products/${product.id}`).set('Authorization', `Bearer ${vendorToken}`).send({ unitPriceVnd: 1 }).expect(409);
    expect((await request(app.getHttpServer()).get('/api/v1/products').expect(200)).body.data.items).toHaveLength(0);
    await request(app.getHttpServer()).post(`/api/v1/admin/products/${product.id}/decision`).set('Authorization', `Bearer ${adminToken}`).send({ revisionId: pending.id, decision: 'APPROVE' }).expect(409);
    await request(app.getHttpServer()).put('/api/v1/vendor/payment-policy').set('Authorization', `Bearer ${vendorToken}`).send({
      expectedVersion: 0, receiptDepositMinBps: 3000, partialCreditEnabled: false, fullCreditEnabled: false,
    }).expect(200);
    await request(app.getHttpServer()).post(`/api/v1/admin/products/${product.id}/decision`).set('Authorization', `Bearer ${adminToken}`).send({ revisionId: pending.id, decision: 'APPROVE' }).expect(201);
    await request(app.getHttpServer()).get(`/api/v1/products/${product.id}/images/${image.id}`).expect(200).expect('Content-Type', /image\/png/);
    let catalog = (await request(app.getHttpServer()).get('/api/v1/products').expect(200)).body.data.items; expect(catalog[0].unitPriceVnd).toBe(32000); expect(Number(catalog[0].inventory.availableQuantity)).toBe(100);
    await request(app.getHttpServer()).patch(`/api/v1/vendor/products/${product.id}`).set('Authorization', `Bearer ${vendorToken}`).send({ unitPriceVnd: 39000 }).expect(200);
    const proposed = (await request(app.getHttpServer()).post(`/api/v1/vendor/products/${product.id}/submit`).set('Authorization', `Bearer ${vendorToken}`).expect(201)).body.data;
    await request(app.getHttpServer()).get(`/api/v1/products/${product.id}/images/${image.id}`).expect(200);
    catalog = (await request(app.getHttpServer()).get('/api/v1/products').expect(200)).body.data.items; expect(catalog[0].unitPriceVnd).toBe(32000);
    await request(app.getHttpServer()).post(`/api/v1/admin/products/${product.id}/decision`).set('Authorization', `Bearer ${adminToken}`).send({ revisionId: proposed.id, decision: 'APPROVE' }).expect(201);
    catalog = (await request(app.getHttpServer()).get('/api/v1/products').expect(200)).body.data.items; expect(catalog[0].unitPriceVnd).toBe(39000);
    expect(catalog[0].id).toBe(product.id);
    await request(app.getHttpServer()).post('/api/v1/vendor/products').set('Authorization', `Bearer ${adminToken}`).send({}).expect(403);
    await request(app.getHttpServer()).post(`/api/v1/admin/products/${product.id}/decision`).set('Authorization', `Bearer ${vendorToken}`).send({ revisionId: proposed.id, decision: 'APPROVE' }).expect(403);
    await request(app.getHttpServer()).patch(`/api/v1/vendor/products/${product.id}`).set('Authorization', `Bearer ${vendorToken}`).send({ grade: 'A' }).expect(200);
    const gradeRevision = (await request(app.getHttpServer()).post(`/api/v1/vendor/products/${product.id}/submit`).set('Authorization', `Bearer ${vendorToken}`).expect(201)).body.data;
    await request(app.getHttpServer()).post(`/api/v1/admin/products/${product.id}/decision`).set('Authorization', `Bearer ${adminToken}`).send({ revisionId: gradeRevision.id, decision: 'NEEDS_CHANGES' }).expect(400);
    await request(app.getHttpServer()).post(`/api/v1/admin/products/${product.id}/decision`).set('Authorization', `Bearer ${adminToken}`).send({ revisionId: gradeRevision.id, decision: 'NEEDS_CHANGES', reason: 'Clarify grade' }).expect(201);
    await request(app.getHttpServer()).patch(`/api/v1/vendor/products/${product.id}`).set('Authorization', `Bearer ${vendorToken}`).send({ grade: 'A1' }).expect(200);
    await request(app.getHttpServer()).post(`/api/v1/vendor/products/${product.id}/submit`).set('Authorization', `Bearer ${vendorToken}`).expect(201);
    const decisions = await Promise.all([1, 2].map(() => request(app.getHttpServer()).post(`/api/v1/admin/products/${product.id}/decision`).set('Authorization', `Bearer ${adminToken}`).send({ revisionId: gradeRevision.id, decision: 'REJECT', reason: 'Not enough evidence' })));
    expect(decisions.map(r => r.status).sort()).toEqual([201, 409]);
    await request(app.getHttpServer()).patch(`/api/v1/vendor/products/${product.id}`).set('Authorization', `Bearer ${vendorToken}`).send({ grade: 'B' }).expect(200);
    await request(app.getHttpServer()).get(`/api/v1/products/${product.slug}`).expect(200).then(r => expect(r.body.data.unitPriceVnd).toBe(39000));
    const detail = await request(app.getHttpServer()).get(`/api/v1/products/${product.slug}`).expect(200);
    expect(detail.body.data.publicPaymentPolicy).toMatchObject({
      supportedModes: ['FULL_PAYMENT', 'DEPOSIT_ON_RECEIPT'], receiptDepositMinBps: 3000, requiresCreditApproval: true,
    });
    expect(JSON.stringify(catalog[0].vendor)).not.toMatch(/email|phone|representative|businessAddress/);
    await request(app.getHttpServer()).get('/api/v1/products?minPrice=40000').expect(200).then(r => expect(r.body.data.items).toHaveLength(0));
    await request(app.getHttpServer()).get('/api/v1/products?availability=IN_STOCK&sort=priceAsc').expect(200).then(r => expect(r.body.data.items).toHaveLength(1));
    await request(app.getHttpServer()).patch(`/api/v1/vendor/products/${product.id}/inventory`).set('Authorization', `Bearer ${vendorToken}`).send({ reservedQuantity: 99, changeQuantity: 1, reason: 'forged' }).expect(400);
    await request(app.getHttpServer()).patch(`/api/v1/vendor/products/${product.id}/inventory`).set('Authorization', `Bearer ${vendorToken}`).send({ changeQuantity: -101, reason: 'negative' }).expect(409);
    const changes = await Promise.all([1, 2].map(() => request(app.getHttpServer()).patch(`/api/v1/vendor/products/${product.id}/inventory`).set('Authorization', `Bearer ${vendorToken}`).send({ changeQuantity: 0.5, reason: 'concurrent fractional adjustment' })));
    expect(changes.map(r => r.status)).toEqual([200, 200]);
    await request(app.getHttpServer()).get(`/api/v1/vendor/products/${product.id}/inventory`).set('Authorization', `Bearer ${vendorToken}`).expect(200).then(r => expect(Number(r.body.data.onHandQuantity)).toBe(101));
    await request(app.getHttpServer()).patch(`/api/v1/vendor/products/${product.id}/visibility`).set('Authorization', `Bearer ${vendorToken}`).send({ visibility: 'HIDDEN' }).expect(200);
    await request(app.getHttpServer()).get('/api/v1/products').expect(200).then(r => expect(r.body.data.items).toHaveLength(0));
    await request(app.getHttpServer()).patch(`/api/v1/vendor/products/${product.id}/visibility`).set('Authorization', `Bearer ${vendorToken}`).send({ visibility: 'ACTIVE' }).expect(200);
    const temp = await mkdtemp(join(tmpdir(), 'kaggri-product-import-'));
    try {
      const dataFile = join(temp, 'products.json'); const mapFile = join(temp, 'mapping.json');
      await writeFile(dataFile, JSON.stringify([{ importKey: `e2e-import-${suffix}`, vendorLabel: 'farm', name: 'Imported draft', description: 'Fictional fixture', categorySlug: category.slug, saleUnit: 'KG', unitPriceVnd: 12000, minimumOrderQuantity: 0.5 }]));
      await writeFile(mapFile, JSON.stringify({ farm: vendorEmail }));
      const runImport = () => promisify(execFile)(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'prisma/import-products.ts', dataFile, mapFile], { env: { ...process.env, DATABASE_URL: databaseUrl! } });
      expect((await runImport()).stdout).toContain('"created": 1');
      expect((await runImport()).stdout).toContain('"skipped": 1');
      const imported = await prisma.product.findUniqueOrThrow({ where: { importKey: `e2e-import-${suffix}` }, include: { revisions: true } });
      expect(imported.publishedRevisionId).toBeNull(); expect(imported.revisions[0]?.status).toBe('DRAFT');
    } finally { await rm(temp, { recursive: true }); }
    await prisma.user.update({ where: { email: vendorEmail }, data: { accountStatus: AccountStatus.SUSPENDED } });
    await request(app.getHttpServer()).get('/api/v1/products').expect(200).then(r => expect(r.body.data.items).toHaveLength(0));
  });
});
