import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../../database/prisma.service.js';
import { AgreementSignerRole, VendorAgreementStatus } from '../../generated/prisma/enums.js';
import type { FileStorageService } from '../../storage/file-storage.service.js';
import type { DocumentSigningService } from '../signing/document-signing.service.js';
import type { DocumentSignedEvent, SigningOutcomeHandler } from '../signing/signing.types.js';
import { AgreementService } from './agreement.service.js';

const application = {
  id: 'application', vendorId: 'vendor', status: 'APPROVED', legalName: 'HTX Đà Lạt', businessType: 'COOPERATIVE', representativeName: 'Nguyễn Thị Hường',
  registrationNumber: null, vendor: { user: { accountStatus: 'ACTIVE' } },
};

const setup = (options: { agreement?: any; moved?: number } = {}) => {
  const tx: any = {
    vendorAgreement: {
      create: vi.fn(async ({ data }: any) => ({ id: 'agreement', ...data })),
      updateMany: vi.fn(async () => ({ count: options.moved ?? 1 })),
      findUniqueOrThrow: vi.fn(async () => ({ template: { version: '1.0' } })),
    },
    agreementAuditEvent: { create: vi.fn() },
    agreementSigningSession: { updateMany: vi.fn() },
  };
  const db: any = {
    vendorAgreement: { findUnique: vi.fn(async () => options.agreement ?? null), findMany: vi.fn() },
    vendorApplication: { findUnique: vi.fn(async () => application) },
    agreementTemplate: { findUnique: vi.fn(async () => null), create: vi.fn(async ({ data }: any) => ({ id: 'template', ...data })) },
    $transaction: vi.fn(async (work: any) => work(tx)),
  };
  let handler: SigningOutcomeHandler | undefined;
  const signing: any = {
    registerHandler: vi.fn((_kind: string, value: SigningOutcomeHandler) => { handler = value; }),
    render: vi.fn(async () => ({ fileKey: 'agreements/new.pdf', hash: 'b'.repeat(64) })),
    createDocument: vi.fn(), discard: vi.fn(),
  };
  const service = new AgreementService(db as PrismaService, {} as FileStorageService, signing as DocumentSigningService);
  service.onModuleInit();
  return { service, db, tx, signing, handler: handler! };
};
const event = (changes: Partial<DocumentSignedEvent>): DocumentSignedEvent => ({
  documentId: 'document', vendorAgreementId: 'agreement', debtAgreementId: null, signerRole: AgreementSignerRole.VENDOR, signerUserId: 'user',
  documentHash: 'a'.repeat(64), evidence: {}, fileKey: 'signing/1.pdf', fileHash: 'c'.repeat(64), signedAt: new Date('2026-12-26T00:00:00Z'), completed: false, ...changes,
});

describe('AgreementService', () => {
  it('creates the agreement together with its digital signing document', async () => {
    const { service, tx, signing } = setup();
    await service.ensureAgreement('application', 'admin');
    const [, input] = signing.render.mock.calls[0];
    const text = JSON.stringify(input.blocks);
    expect(text).toContain('HTX Đà Lạt');
    expect(text).not.toContain('____'); // handwritten signature lines are replaced by the signature page
    expect(signing.createDocument).toHaveBeenCalledWith(tx, expect.objectContaining({ vendorId: 'vendor', subject: { vendorAgreementId: 'agreement' } }));
  });

  it('renders the Vietnamese template v2.1 with every placeholder filled and whole paragraphs', async () => {
    const { service, db, signing } = setup();
    await service.ensureAgreement('application', 'admin');
    expect(db.agreementTemplate.create).toHaveBeenCalledWith({ data: expect.objectContaining({ version: '2.1', templateFileKey: 'templates/vendor-cooperation-agreement-v2.1.md' }) });
    const text = signing.render.mock.calls[0][1].blocks.map((block: any) => block.text ?? '').join('\n');
    expect(text).toContain('THỎA THUẬN HỢP TÁC NHÀ CUNG CẤP');
    expect(text).toContain('HTX Đà Lạt');
    expect(text).toContain('Loại hình kinh doanh: Hợp tác xã');
    expect(text).toContain('Không áp dụng');
    expect(text).not.toMatch(/MISSING|REQUIRED|\{\{/);
    // A sentence split over two source lines would print as two paragraphs.
    expect(text).toContain('sau khi hồ sơ nhà cung cấp đã được Bên A phê duyệt');
  });

  it('removes the rendered file when saving the agreement fails', async () => {
    const { service, signing } = setup();
    signing.createDocument.mockRejectedValue(new Error('database down'));
    await expect(service.ensureAgreement('application', 'admin')).rejects.toThrow('database down');
    expect(signing.discard).toHaveBeenCalledWith('agreements/new.pdf');
  });

  it('waits for Kaggri after the vendor signs and is not in effect yet', async () => {
    const { handler, tx } = setup();
    await handler.signed(tx, event({}));
    expect(tx.vendorAgreement.updateMany).toHaveBeenCalledWith({
      where: { id: 'agreement', status: VendorAgreementStatus.PENDING_VENDOR_SIGNATURE }, data: { status: VendorAgreementStatus.PENDING_PLATFORM_SIGNATURE },
    });
  });

  it('takes effect at the moment Kaggri countersigns', async () => {
    const { handler, tx } = setup();
    const signed = event({ signerRole: AgreementSignerRole.PLATFORM, completed: true });
    await handler.signed(tx, signed);
    expect(tx.vendorAgreement.updateMany).toHaveBeenCalledWith({
      where: { id: 'agreement', status: VendorAgreementStatus.PENDING_PLATFORM_SIGNATURE },
      data: { status: VendorAgreementStatus.SIGNED, finalFileKey: signed.fileKey, finalFileHash: signed.fileHash, finalizedAt: signed.signedAt, effectiveFrom: signed.signedAt },
    });
    expect(tx.agreementAuditEvent.create.mock.calls.map(([call]: any) => call.data.action)).toEqual(['PLATFORM_SIGNED', 'AGREEMENT_FINALIZED']);
  });

  it('refuses to record a signature when the agreement is in another state', async () => {
    const { handler, tx } = setup({ moved: 0 });
    await expect(handler.signed(tx, event({}))).rejects.toMatchObject({ code: 'AGREEMENT_NOT_SIGNABLE' });
  });

  it('converts a pending image agreement back to the vendor step', async () => {
    const { service, tx, signing } = setup({ agreement: {
      id: 'agreement', vendorId: 'vendor', status: VendorAgreementStatus.PENDING_PLATFORM_SIGNATURE, agreementNumber: 'KAG-1', snapshotHash: 'a'.repeat(64),
      createdAt: new Date(), signingDocument: null, template: { version: '1.0' }, application,
    } });
    await expect(service.convertPendingToDigital('agreement', 'admin')).resolves.toBe(true);
    expect(tx.vendorAgreement.updateMany.mock.calls[0][0].data.status).toBe(VendorAgreementStatus.PENDING_VENDOR_SIGNATURE);
    expect(signing.createDocument).toHaveBeenCalledOnce();
  });

  it('leaves agreements already signed with images untouched', async () => {
    const { service, signing } = setup({ agreement: { id: 'agreement', status: VendorAgreementStatus.SIGNED, signingDocument: null } });
    await expect(service.convertPendingToDigital('agreement', 'admin')).resolves.toBe(false);
    expect(signing.render).not.toHaveBeenCalled();
  });

  it('labels old image agreements and new digital ones', async () => {
    const { service, db } = setup();
    db.vendorAgreement.findMany.mockResolvedValue([
      { id: '1', signatures: [{ signerRole: 'VENDOR', method: 'DRAWN' }], signingDocument: null },
      { id: '2', signatures: [], signingDocument: { id: 'document', signatures: [{ signerRole: 'VENDOR', signedAt: new Date() }] } },
    ]);
    expect(await service.listForVendor('user')).toMatchObject([
      { signatureType: 'IMAGE', signingDocumentId: null, signatures: [{ method: 'DRAWN' }] },
      { signatureType: 'DIGITAL', signingDocumentId: 'document', signatures: [{ method: 'DIGITAL' }] },
    ]);
  });

  it('tells older clients to sign on the web', () => {
    const { service } = setup();
    expect(() => service.rejectImageSigning()).toThrow(expect.objectContaining({ code: 'DIGITAL_SIGNATURE_REQUIRED' }));
  });
});
