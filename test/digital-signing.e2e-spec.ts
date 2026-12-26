import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ThrottlerStorage } from '@nestjs/throttler';
import * as argon2 from 'argon2';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PrismaService as PrismaServiceType } from '../src/database/prisma.service.js';
import { AccountStatus, UserRole } from '../src/generated/prisma/enums.js';
import { signAsKaggri, startSigningService, VendorSigner } from './signing-helper.js';
import { testDatabaseUrl } from './test-database.js';

const databaseUrl = testDatabaseUrl();
const suite = databaseUrl ? describe : describe.skip;

suite('Digital signing (PostgreSQL E2E)', () => {
  let app: INestApplication;
  let prisma: PrismaServiceType;
  let signingService: Awaited<ReturnType<typeof startSigningService>>;
  const password = 'DemoPass123!';
  const suffix = Date.now();
  const people: Record<'admin' | 'vendor' | 'other', { id: string; token: string }> = {} as never;
  const signers: Record<'vendor' | 'other', VendorSigner> = {} as never;
  const documents: Record<'vendor' | 'other', { agreementId: string; id: string }> = {} as never;

  const api = (method: 'get' | 'post', path: string, who: keyof typeof people) =>
    request(app.getHttpServer())[method](`/api/v1/${path}`).set('Authorization', `Bearer ${people[who].token}`);
  const code = async (call: PromiseLike<request.Response>) => { const { status, body } = await call; return [status, body.error?.code]; };
  const pdf = async (path: string, who: keyof typeof people): Promise<Buffer> => {
    const response = await api('get', path, who).buffer(true).parse((res, done) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => done(null, Buffer.concat(chunks)));
    }).expect(200);
    return response.body as Buffer;
  };
  const verifyFile = async (file: Buffer) => (await api('post', 'signing/verify', 'other').attach('file', file, { filename: 'a.pdf', contentType: 'application/pdf' }).expect(200)).body.data;

  beforeAll(async () => {
    Object.assign(process.env, {
      DATABASE_URL: databaseUrl!, DIRECT_URL: databaseUrl!, JWT_ACCESS_SECRET: 'e2e-access-secret-at-least-32-characters', JWT_REFRESH_SECRET: 'e2e-refresh-secret-at-least-32-characters',
      JWT_ACCESS_TTL_SECONDS: '900', JWT_REFRESH_TTL_SECONDS: '604800', PRIVATE_STORAGE_DIR: `storage/e2e-${suffix}`,
    });
    signingService = await startSigningService();
    const [{ AppModule }, { PrismaService }, { AgreementService }] = await Promise.all([
      import('../src/app.module.js'), import('../src/database/prisma.service.js'), import('../src/modules/agreements/agreement.service.js'),
    ]);
    // The suite signs far more often per minute than the rate limit allows a person to.
    const unlimited = { increment: async () => ({ totalHits: 1, timeToExpire: 0, isBlocked: false, timeToBlockExpire: 0 }) };
    const module = await Test.createTestingModule({ imports: [AppModule] }).overrideProvider(ThrottlerStorage).useValue(unlimited).compile();
    app = module.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    await app.init();
    prisma = app.get(PrismaService);
    const passwordHash = await argon2.hash(password);
    const login = async (email: string) => (await request(app.getHttpServer()).post('/api/v1/auth/login').send({ email, password }).expect(200)).body.data.accessToken as string;

    const adminEmail = `sign-admin-${suffix}@example.com`;
    const admin = await prisma.user.create({ data: { email: adminEmail, passwordHash, fullName: 'Quản trị Kaggri', role: UserRole.ADMIN, accountStatus: AccountStatus.ACTIVE } });
    people.admin = { id: admin.id, token: await login(adminEmail) };
    for (const who of ['vendor', 'other'] as const) {
      const email = `sign-${who}-${suffix}@example.com`;
      const user = await prisma.user.create({
        data: { email, passwordHash, fullName: who, role: UserRole.VENDOR, accountStatus: AccountStatus.ACTIVE, vendorProfile: { create: { displayName: who, applications: { create: {
          status: 'APPROVED', legalName: `HTX ${who}`, representativeName: who === 'vendor' ? 'Nguyễn Thị Hường' : 'Lê Văn Bình', businessType: 'COOPERATIVE',
        } } } } },
        include: { vendorProfile: { include: { applications: true } } },
      });
      people[who] = { id: user.id, token: await login(email) };
      const agreement = await app.get(AgreementService).ensureAgreement(user.vendorProfile!.applications[0]!.id, admin.id);
      const document = await prisma.signingDocument.findUniqueOrThrow({ where: { vendorAgreementId: agreement.id } });
      documents[who] = { agreementId: agreement.id, id: document.id };
      signers[who] = new VendorSigner(app, people[who].token, user.id, password);
    }
  });

  afterAll(async () => {
    if (prisma) {
      await prisma.documentSignature.deleteMany();
      await prisma.documentSigningSession.deleteMany();
      await prisma.signingDocument.deleteMany();
      await prisma.signingCertificate.deleteMany();
      await prisma.debtAuditEvent.deleteMany({ where: { actorUserId: { in: Object.values(people).map((person) => person.id) } } });
      await prisma.debtAgreement.deleteMany();
      await prisma.settlement.deleteMany();
      await prisma.agreementAuditEvent.deleteMany();
      await prisma.vendorAgreement.deleteMany();
      await prisma.vendorApplication.deleteMany();
      await prisma.user.deleteMany({ where: { id: { in: Object.values(people).map((person) => person.id) } } });
    }
    if (app) await app.close();
    await signingService?.stop();
  });

  it('enrols only with the right password and a proven key', async () => {
    expect(await code(api('post', `signing/documents/${documents.vendor.id}/sessions`, 'vendor'))).toEqual([409, 'SIGNING_CERTIFICATE_REQUIRED']);
    expect(await code(signers.vendor.enrol({ password: 'wrong' }))).toEqual([403, 'INVALID_CREDENTIALS']);
    expect(await code(signers.vendor.enrol({ proof: signers.other.sign(Buffer.from('x')) }))).toEqual([400, 'VALIDATION_ERROR']);
    expect(await code(signers.vendor.enrol({ publicKey: signers.other.publicKey.toString('base64') }))).toEqual([400, 'VALIDATION_ERROR']);
    expect(await code(signers.vendor.enrol({ issuedAt: new Date(Date.now() - 3_600_000).toISOString() }))).toEqual([400, 'VALIDATION_ERROR']);
    const enrolled = await signers.vendor.enrol().expect(201);
    expect(enrolled.body.data).toMatchObject({ commonName: 'Nguyễn Thị Hường', organization: 'HTX vendor', status: 'ACTIVE' });
    await signers.other.enrol().expect(201);
    expect(await code(api('get', 'signing/certificate', 'admin'))).toEqual([403, 'FORBIDDEN']);
  });

  it('hides documents and sessions from everyone but their owner', async () => {
    const { id } = documents.vendor;
    for (const path of [`signing/documents/${id}`, `signing/documents/${id}/file`, `signing/documents/${id}/verification`]) {
      expect(await code(api('get', path, 'other'))).toEqual([404, 'SIGNING_DOCUMENT_NOT_FOUND']);
    }
    expect(await code(api('post', `signing/documents/${id}/sessions`, 'other'))).toEqual([404, 'SIGNING_DOCUMENT_NOT_FOUND']);
    const session = await signers.vendor.openSession(id);
    expect(await code(api('get', `signing/sessions/${session.id}/file`, 'other'))).toEqual([404, 'SIGNING_SESSION_NOT_FOUND']);
    expect(await code(signers.other.complete(session))).toEqual([404, 'SIGNING_SESSION_NOT_FOUND']);
    expect((await api('get', 'signing/documents', 'other').expect(200)).body.data).toMatchObject({ total: 1, items: [{ id: documents.other.id }] });
    expect((await api('get', 'signing/documents?status=PENDING_VENDOR', 'admin').expect(200)).body.data.total).toBe(2);
  });

  it('does not let Kaggri sign before the vendor', async () => {
    expect(await code(api('post', `signing/documents/${documents.vendor.id}/sessions`, 'admin'))).toEqual([409, 'SIGNING_DOCUMENT_NOT_READY']);
  });

  it('rejects foreign signatures, missing consent, replaced and expired sessions', async () => {
    const { id } = documents.vendor;
    const replaced = await signers.vendor.openSession(id);
    const session = await signers.vendor.openSession(id);
    expect(await code(signers.vendor.complete(replaced))).toEqual([409, 'SIGNING_SESSION_ALREADY_USED']);
    const post = (body: object) => api('post', `signing/sessions/${session.id}/complete`, 'vendor').send(body);
    expect(await code(post({ consent: false, signature: 'AAAA' }))).toEqual([400, 'VALIDATION_ERROR']);
    expect(await code(post({ consent: true }))).toEqual([400, 'VALIDATION_ERROR']);
    // A genuine signature by somebody else's key must not be accepted as the vendor's.
    expect(await code(post({ consent: true, signature: signers.other.sign(Buffer.from(session.signedAttributes, 'base64')) }))).toEqual([422, 'SIGNATURE_VERIFICATION_FAILED']);
    await prisma.documentSigningSession.update({ where: { id: session.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect(await code(signers.vendor.complete(session))).toEqual([410, 'SIGNING_SESSION_EXPIRED']);
    expect((await api('get', `signing/documents/${id}`, 'vendor').expect(200)).body.data).toMatchObject({ status: 'PENDING_VENDOR', signatures: [] });
  });

  it('accepts exactly one of two simultaneous completions', async () => {
    const { id, agreementId } = documents.vendor;
    const session = await signers.vendor.openSession(id);
    const results = await Promise.all([signers.vendor.complete(session), signers.vendor.complete(session)]);
    expect(results.map((item) => item.status).sort()).toEqual([200, 409]);
    expect(await prisma.documentSignature.count({ where: { documentId: id } })).toBe(1);
    expect(await prisma.vendorAgreement.findUnique({ where: { id: agreementId } })).toMatchObject({ status: 'PENDING_PLATFORM_SIGNATURE', effectiveFrom: null });
    expect(await code(api('post', `signing/documents/${id}/sessions`, 'vendor'))).toEqual([409, 'SIGNING_DOCUMENT_NOT_READY']);
  });

  it('needs the admin password for the Kaggri key and takes effect when Kaggri signs', async () => {
    const { id, agreementId } = documents.vendor;
    const wrong = await signAsKaggri(app, people.admin.token, 'wrong', id);
    expect([wrong.status, wrong.body.error.code]).toEqual([403, 'INVALID_CREDENTIALS']);
    const signed = await signAsKaggri(app, people.admin.token, password, id);
    expect(signed.status).toBe(200);
    expect(signed.body.data).toMatchObject({ status: 'SIGNED', signatures: [
      { signerRole: 'VENDOR', signerName: 'Nguyễn Thị Hường', authorizedBy: null }, { signerRole: 'PLATFORM', signerName: 'Kaggri', authorizedBy: 'Quản trị Kaggri' },
    ] });
    const agreement = await prisma.vendorAgreement.findUniqueOrThrow({ where: { id: agreementId } });
    expect(agreement).toMatchObject({ status: 'SIGNED', finalFileHash: signed.body.data.currentHash });
    expect(agreement.effectiveFrom).not.toBeNull();
    const actions = (await api('get', `vendor/agreements/${agreementId}/audit-trail`, 'vendor').expect(200)).body.data.map((item: { action: string }) => item.action);
    expect(actions.filter((item: string) => item !== 'SIGNING_SESSION_CREATED')).toEqual(['AGREEMENT_CREATED', 'VENDOR_SIGNED', 'PLATFORM_SIGNED', 'AGREEMENT_FINALIZED']);
  });

  it('verifies the stored file and exposes tampering in an uploaded copy', async () => {
    const { id } = documents.vendor;
    expect((await api('get', `signing/documents/${id}/verification`, 'vendor').expect(200)).body.data).toMatchObject({
      status: 'VALID', signatures: [{ signerRole: 'VENDOR', valid: true }, { signerRole: 'PLATFORM', valid: true }], record: { latest: true },
    });
    const file = await pdf(`signing/documents/${id}/file`, 'vendor');
    expect(await verifyFile(file)).toMatchObject({ status: 'VALID', record: { status: 'SIGNED', latest: true } });
    const tampered = Buffer.from(file);
    tampered[300]! ^= 1;
    expect(await verifyFile(tampered)).toMatchObject({ status: 'INVALID', record: null });
    expect(await verifyFile(await pdf(`signing/documents/${documents.other.id}/file`, 'other'))).toMatchObject({ status: 'UNSIGNED' });
    expect(await code(api('post', 'signing/verify', 'vendor').attach('file', Buffer.from('hello'), 'a.pdf'))).toEqual([400, 'DOCUMENT_UPLOAD_INVALID']);
  });

  it('stops a revoked certificate but keeps documents signed before', async () => {
    await api('post', 'signing/certificate/revoke', 'vendor').send({ password, reason: 'Đổi máy' }).expect(200);
    expect((await api('get', `signing/documents/${documents.vendor.id}/verification`, 'vendor').expect(200)).body.data.status).toBe('VALID');

    const session = await signers.other.openSession(documents.other.id);
    const replacement = new VendorSigner(app, people.other.token, people.other.id, password);
    await replacement.enrol().expect(201);
    expect(await code(signers.other.complete(session))).toEqual([409, 'SIGNING_SESSION_ALREADY_USED']);
    await replacement.complete(await replacement.openSession(documents.other.id)).expect(200);
    expect(await prisma.signingCertificate.count({ where: { userId: people.other.id, status: 'ACTIVE' } })).toBe(1);
  });

  it('refuses to sign on top of a stored file that was altered', async () => {
    const row = await prisma.signingDocument.findUniqueOrThrow({ where: { id: documents.other.id } });
    await prisma.signingDocument.update({ where: { id: row.id }, data: { currentFileKey: row.originalFileKey } });
    expect(await code(api('post', `signing/documents/${row.id}/sessions`, 'admin'))).toEqual([422, 'SIGNATURE_VERIFICATION_FAILED']);
    await prisma.signingDocument.update({ where: { id: row.id }, data: { currentFileKey: row.currentFileKey } });
  });

  it('makes a G3 debt agreement effective only after both signatures', async () => {
    const vendor = await prisma.vendorProfile.findUniqueOrThrow({ where: { userId: people.vendor.id } });
    const settlement = await prisma.settlement.create({ data: { vendorId: vendor.id, periodStart: new Date('2026-12-01'), periodEnd: new Date('2026-12-15'), netPayableVnd: 1_250_000n } });
    expect(await code(api('post', `admin/settlements/${settlement.id}/agreement`, 'admin').send({ revision: 9, type: 'G3_A', reason: 'Sai phiên bản' }))).toEqual([409, 'STALE_VERSION']);
    const created = (await api('post', `admin/settlements/${settlement.id}/agreement`, 'admin').send({ revision: 1, type: 'G3_A', reason: 'Thống nhất số liệu kỳ 1' }).expect(201)).body.data;
    const status = async () => (await prisma.debtAgreement.findUniqueOrThrow({ where: { id: created.id } })).status;

    const signer = new VendorSigner(app, people.vendor.token, people.vendor.id, password);
    await signer.enrol().expect(201);
    await signer.complete(await signer.openSession(created.documentId)).expect(200);
    expect(await status()).toBe('PENDING_SIGNATURE');
    const signed = await signAsKaggri(app, people.admin.token, password, created.documentId);
    expect(signed.body.data).toMatchObject({ kind: 'DEBT_AGREEMENT', status: 'SIGNED' });
    expect(await status()).toBe('EFFECTIVE');
    expect(await prisma.debtAuditEvent.count({ where: { objectId: created.id, action: 'DEBT_AGREEMENT_EFFECTIVE' } })).toBe(1);
  });
});
