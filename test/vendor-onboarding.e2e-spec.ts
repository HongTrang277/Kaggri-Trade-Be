import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as argon2 from 'argon2';
import { PDFDocument } from 'pdf-lib';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PrismaService as PrismaServiceType } from '../src/database/prisma.service.js';
import { AccountStatus, UserRole } from '../src/generated/prisma/enums.js';

import { signAsKaggri, startSigningService, VendorSigner } from './signing-helper.js';
import { testDatabaseUrl } from './test-database.js';
const databaseUrl = testDatabaseUrl();
const suite = databaseUrl ? describe : describe.skip;

suite('Vendor onboarding and Kaggri Sign (PostgreSQL E2E)', () => {
  let app: INestApplication;
  let prisma: PrismaServiceType;
  let vendorToken: string;
  let adminToken: string;
  let vendorId: string;
  let signingService: Awaited<ReturnType<typeof startSigningService>>;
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
    signingService = await startSigningService();
    const [{ AppModule }, { PrismaService }] = await Promise.all([import('../src/app.module.js'), import('../src/database/prisma.service.js')]);
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    await app.init();
    prisma = app.get(PrismaService);
    const passwordHash = await argon2.hash(password);
    await prisma.user.create({ data: { email: adminEmail, passwordHash, fullName: 'E2E Admin', role: UserRole.ADMIN, accountStatus: AccountStatus.ACTIVE } });
    ({ id: vendorId } = await prisma.user.create({ data: { email: vendorEmail, passwordHash, fullName: 'E2E Vendor', role: UserRole.VENDOR, accountStatus: AccountStatus.ONBOARDING_REQUIRED, vendorProfile: { create: {} } } }));
    adminToken = (await request(app.getHttpServer()).post('/api/v1/auth/login').send({ email: adminEmail, password }).expect(200)).body.data.accessToken;
    vendorToken = (await request(app.getHttpServer()).post('/api/v1/auth/login').send({ email: vendorEmail, password }).expect(200)).body.data.accessToken;
  });

  afterAll(async () => {
    if (prisma) {
      await prisma.documentSignature.deleteMany();
      await prisma.documentSigningSession.deleteMany();
      await prisma.signingDocument.deleteMany();
      await prisma.signingCertificate.deleteMany();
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
    await signingService?.stop();
  });

  it('completes draft → review → approval → vendor signs → Kaggri countersigns → eligibility', async () => {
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
    const listed = await request(app.getHttpServer()).get('/api/v1/vendor/agreements').set('Authorization', `Bearer ${vendorToken}`).expect(200);
    expect(listed.body.data[0]).toMatchObject({ id: agreementId, status: 'PENDING_VENDOR_SIGNATURE', signatureType: 'DIGITAL' });
    const documentId = listed.body.data[0].signingDocumentId as string;
    // Older clients that still send a signature image are told what to do instead.
    const legacy = await request(app.getHttpServer()).post(`/api/v1/vendor/agreements/${agreementId}/signing-sessions`).set('Authorization', `Bearer ${vendorToken}`).expect(409);
    expect(legacy.body.error.code).toBe('DIGITAL_SIGNATURE_REQUIRED');

    const signer = new VendorSigner(app, vendorToken, vendorId, password);
    await signer.enrol().expect(201);
    await signer.complete(await signer.openSession(documentId)).expect(200);
    const waiting = await request(app.getHttpServer()).get('/api/v1/vendor/selling-eligibility').set('Authorization', `Bearer ${vendorToken}`).expect(200);
    expect(waiting.body.data.eligible).toBe(false);
    expect((await signAsKaggri(app, adminToken, password, documentId)).status).toBe(200);
    const eligibility = await request(app.getHttpServer()).get('/api/v1/vendor/selling-eligibility').set('Authorization', `Bearer ${vendorToken}`).expect(200);
    expect(eligibility.body.data.eligible).toBe(true);
    const download = await request(app.getHttpServer()).get(`/api/v1/vendor/agreements/${agreementId}/document`).set('Authorization', `Bearer ${vendorToken}`).expect(200).expect('Content-Type', /pdf/);
    expect((await PDFDocument.load(download.body)).getPageCount()).toBeGreaterThan(1);
  });
});
