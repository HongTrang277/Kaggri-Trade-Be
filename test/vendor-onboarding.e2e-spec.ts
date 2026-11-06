import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as argon2 from 'argon2';
import { PDFDocument } from 'pdf-lib';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PrismaService as PrismaServiceType } from '../src/database/prisma.service.js';
import { AccountStatus, UserRole } from '../src/generated/prisma/enums.js';

import { testDatabaseUrl } from './test-database.js';
const databaseUrl = testDatabaseUrl();
const suite = databaseUrl ? describe : describe.skip;
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');

suite('Vendor onboarding and Kaggri Sign (PostgreSQL E2E)', () => {
  let app: INestApplication;
  let prisma: PrismaServiceType;
  let vendorToken: string;
  let adminToken: string;
  const suffix = Date.now();
  const vendorEmail = `vendor-${suffix}@example.com`;
  const adminEmail = `admin-${suffix}@example.com`;
  const password = 'DemoPass123!';

  beforeAll(async () => {
    process.env.DATABASE_URL = databaseUrl!;
    process.env.DIRECT_URL = databaseUrl!;
    process.env.JWT_ACCESS_SECRET = 'e2e-access-secret-at-least-32-characters';
    process.env.JWT_REFRESH_SECRET = 'e2e-refresh-secret-at-least-32-characters';
    process.env.JWT_ACCESS_TTL_SECONDS = '900';
    process.env.JWT_REFRESH_TTL_SECONDS = '604800';
    process.env.PRIVATE_STORAGE_DIR = `storage/e2e-${suffix}`;
    const [{ AppModule }, { PrismaService }] = await Promise.all([import('../src/app.module.js'), import('../src/database/prisma.service.js')]);
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    await app.init();
    prisma = app.get(PrismaService);
    const passwordHash = await argon2.hash(password);
    await prisma.user.create({ data: { email: adminEmail, passwordHash, fullName: 'E2E Admin', role: UserRole.ADMIN, accountStatus: AccountStatus.ACTIVE } });
    await prisma.user.create({ data: { email: vendorEmail, passwordHash, fullName: 'E2E Vendor', role: UserRole.VENDOR, accountStatus: AccountStatus.ONBOARDING_REQUIRED, vendorProfile: { create: {} } } });
    adminToken = (await request(app.getHttpServer()).post('/api/v1/auth/login').send({ email: adminEmail, password }).expect(200)).body.data.accessToken;
    vendorToken = (await request(app.getHttpServer()).post('/api/v1/auth/login').send({ email: vendorEmail, password }).expect(200)).body.data.accessToken;
  });

  afterAll(async () => {
    if (prisma) {
      await prisma.agreementAuditEvent.deleteMany();
      await prisma.agreementSignature.deleteMany();
      await prisma.agreementSigningSession.deleteMany();
      await prisma.vendorAgreement.deleteMany();
      await prisma.agreementTemplate.deleteMany();
      await prisma.vendorApplicationReview.deleteMany();
      await prisma.vendorDocument.deleteMany();
      await prisma.vendorApplication.deleteMany();
      await prisma.user.deleteMany({ where: { email: { in: [vendorEmail, adminEmail] } } });
    }
    if (app) await app.close();
  });

  it('completes draft → review → approval → both signatures → eligibility', async () => {
    await request(app.getHttpServer()).patch('/api/v1/vendor/onboarding').set('Authorization', `Bearer ${vendorToken}`).send({
      businessType: 'INDIVIDUAL_PRODUCER', legalName: 'E2E Farm', displayName: 'E2E Farm', contactPhone: '+84901234567',
      businessAddress: 'Da Lat', province: 'Lam Dong', district: 'Da Lat', representativeName: 'Vendor Owner',
    }).expect(200);
    const pdf = await PDFDocument.create(); pdf.addPage(); const document = Buffer.from(await pdf.save());
    for (const type of ['REPRESENTATIVE_ID', 'FARM_OR_PRODUCER_EVIDENCE']) {
      await request(app.getHttpServer()).post('/api/v1/vendor/onboarding/documents').set('Authorization', `Bearer ${vendorToken}`).field('documentType', type).attach('file', document, { filename: `${type}.pdf`, contentType: 'application/pdf' }).expect(201);
    }
    const submitted = await request(app.getHttpServer()).post('/api/v1/vendor/onboarding/submit').set('Authorization', `Bearer ${vendorToken}`).expect(201);
    const applicationId = submitted.body.data.id as string;
    const approved = await request(app.getHttpServer()).post(`/api/v1/admin/vendor-applications/${applicationId}/decision`).set('Authorization', `Bearer ${adminToken}`).send({ decision: 'APPROVE' }).expect(201);
    const agreementId = approved.body.data.agreement.id as string;
    const adminIntent = await request(app.getHttpServer()).post(`/api/v1/admin/vendor-agreements/${agreementId}/signing-sessions`).set('Authorization', `Bearer ${adminToken}`).expect(201);
    await request(app.getHttpServer()).post(`/api/v1/admin/signing-sessions/${adminIntent.body.data.id}/complete`).set('Authorization', `Bearer ${adminToken}`).field('method', 'DRAWN').field('expectedDocumentHash', adminIntent.body.data.expectedDocumentHash).field('consent', 'true').attach('file', png, { filename: 'admin.png', contentType: 'image/png' }).expect(201);
    const vendorIntent = await request(app.getHttpServer()).post(`/api/v1/vendor/agreements/${agreementId}/signing-sessions`).set('Authorization', `Bearer ${vendorToken}`).expect(201);
    await request(app.getHttpServer()).post(`/api/v1/vendor/signing-sessions/${vendorIntent.body.data.id}/complete`).set('Authorization', `Bearer ${vendorToken}`).field('method', 'DRAWN').field('expectedDocumentHash', vendorIntent.body.data.expectedDocumentHash).field('consent', 'true').attach('file', png, { filename: 'vendor.png', contentType: 'image/png' }).expect(201);
    const eligibility = await request(app.getHttpServer()).get('/api/v1/vendor/selling-eligibility').set('Authorization', `Bearer ${vendorToken}`).expect(200);
    expect(eligibility.body.data.eligible).toBe(true);
    const download = await request(app.getHttpServer()).get(`/api/v1/vendor/agreements/${agreementId}/document`).set('Authorization', `Bearer ${vendorToken}`).expect(200).expect('Content-Type', /pdf/);
    expect((await PDFDocument.load(download.body)).getPageCount()).toBeGreaterThan(1);
  });
});
