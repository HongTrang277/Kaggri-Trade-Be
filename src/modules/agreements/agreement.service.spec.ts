import { ConfigService } from '@nestjs/config';
import { PDFDocument } from 'pdf-lib';
import { describe, expect, it, vi } from 'vitest';
import { AccountStatus, AgreementSignerRole, SignatureMethod, UserRole, VendorAgreementStatus } from '../../generated/prisma/enums.js';
import type { PrismaService } from '../../database/prisma.service.js';
import type { FileStorageService } from '../../storage/file-storage.service.js';
import type { AuthenticatedUser } from '../auth/auth.types.js';
import { AgreementService } from './agreement.service.js';

const vendorUser: AuthenticatedUser = { id: 'vendor-user', sessionId: 's', email: 'v@example.com', fullName: 'Vendor', phone: null, role: UserRole.VENDOR, accountStatus: AccountStatus.ACTIVE };
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');

const setup = (agreement: any) => {
  const tx: any = { agreementSigningSession: { updateMany: vi.fn(), create: vi.fn().mockResolvedValue({ id: 'session', expectedDocumentHash: 'a'.repeat(64) }) }, agreementAuditEvent: { create: vi.fn() } };
  const db: any = { vendorAgreement: { findUnique: vi.fn().mockResolvedValue(agreement) }, agreementSigningSession: { findUnique: vi.fn() }, $transaction: vi.fn(async (callback: any) => callback(tx)) };
  const storage: any = { savePrivateFile: vi.fn(), readPrivateFile: vi.fn(), deleteTemporaryFile: vi.fn(), getFileMetadata: vi.fn() };
  const service = new AgreementService(db as PrismaService, new ConfigService({ AGREEMENT_TEMPLATE_VERSION: '1.0', SIGNING_SESSION_TTL_MINUTES: '15', MAX_SIGNATURE_UPLOAD_MB: '2' }), storage as FileStorageService);
  return { service, db, tx, storage };
};

describe('AgreementService', () => {
  it('creates a Vendor signing session only after platform signature', async () => {
    const agreement = { id: 'agreement', vendor: { userId: vendorUser.id }, template: { version: '1.0' }, status: VendorAgreementStatus.PENDING_VENDOR_SIGNATURE, snapshotHash: 'a'.repeat(64) };
    const { service, tx } = setup(agreement);
    const result = await service.createSigningSession(vendorUser, agreement.id, AgreementSignerRole.VENDOR, {});
    expect(result.signerRole).toBe(AgreementSignerRole.VENDOR);
    expect(tx.agreementSigningSession.updateMany).toHaveBeenCalled();
  });
  it('prevents a Vendor from signing before platform signature', async () => {
    const { service } = setup({ id: 'agreement', vendor: { userId: vendorUser.id }, template: { version: '1.0' }, status: VendorAgreementStatus.PENDING_PLATFORM_SIGNATURE, snapshotHash: 'a'.repeat(64) });
    await expect(service.createSigningSession(vendorUser, 'agreement', AgreementSignerRole.VENDOR, {})).rejects.toMatchObject({ code: 'AGREEMENT_NOT_SIGNABLE' });
  });
  it('requires explicit signature consent', async () => {
    const { service } = setup(null);
    await expect(service.completeSigning(vendorUser, 'session', { method: SignatureMethod.DRAWN, expectedDocumentHash: 'a'.repeat(64), consent: false }, undefined, AgreementSignerRole.VENDOR, {})).rejects.toMatchObject({ code: 'SIGNATURE_CONSENT_REQUIRED' });
  });
  it('rejects an expired signing session', async () => {
    const { service, db } = setup(null);
    db.agreementSigningSession.findUnique.mockResolvedValue({ id: 'session', signerUserId: vendorUser.id, signerRole: AgreementSignerRole.VENDOR, completedAt: null, revokedAt: null, expiresAt: new Date(Date.now() - 1000), expectedDocumentHash: 'a'.repeat(64), agreement: { snapshotHash: 'a'.repeat(64) } });
    const file = { buffer: png, size: png.length, originalname: 'sig.png' } as Express.Multer.File;
    await expect(service.completeSigning(vendorUser, 'session', { method: SignatureMethod.DRAWN, expectedDocumentHash: 'a'.repeat(64), consent: true }, file, AgreementSignerRole.VENDOR, {})).rejects.toMatchObject({ code: 'SIGNING_SESSION_EXPIRED' });
  });
  it('rejects a mismatched document hash', async () => {
    const { service, db } = setup(null);
    db.agreementSigningSession.findUnique.mockResolvedValue({ id: 'session', signerUserId: vendorUser.id, signerRole: AgreementSignerRole.VENDOR, completedAt: null, revokedAt: null, expiresAt: new Date(Date.now() + 10000), expectedDocumentHash: 'a'.repeat(64), agreement: { snapshotHash: 'a'.repeat(64) } });
    const file = { buffer: png, size: png.length, originalname: 'sig.png' } as Express.Multer.File;
    await expect(service.completeSigning(vendorUser, 'session', { method: SignatureMethod.DRAWN, expectedDocumentHash: 'b'.repeat(64), consent: true }, file, AgreementSignerRole.VENDOR, {})).rejects.toMatchObject({ code: 'AGREEMENT_VERSION_MISMATCH' });
  });
  it('generates a final PDF with an appended signature evidence page', async () => {
    const { service } = setup(null);
    const snapshot = Buffer.from(await (service as any).textPdf('Thỏa thuận thử nghiệm'));
    const final = await (service as any).finalPdf(snapshot, png, png, 'KAG-TEST');
    const parsed = await PDFDocument.load(final);
    expect(parsed.getPageCount()).toBe(2);
  });
});
