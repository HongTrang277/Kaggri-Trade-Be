import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AppException } from '../../common/errors/app.exception.js';
import { ErrorCode } from '../../common/errors/error-code.js';
import { PrismaService } from '../../database/prisma.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { AgreementSignerRole, SigningDocumentStatus, UserRole } from '../../generated/prisma/enums.js';
import { assembleCms, buildSignedAttributes } from '../../signing-core/cms.js';
import { type DocumentBlock, renderSignableDocument, SIGNATURE_SLOTS } from '../../signing-core/document-pdf.js';
import { type ByteRange, countPages, embedSignature, prepareSignature } from '../../signing-core/pdf-signature.js';
import { type PdfReport, readSignerSerials, verifyPdf } from '../../signing-core/verify-pdf.js';
import { FILE_STORAGE, type FileStorageService } from '../../storage/file-storage.service.js';
import { sha256 } from '../../storage/file-validation.js';
import { AuthService } from '../auth/auth.service.js';
import type { AuthenticatedUser } from '../auth/auth.types.js';
import type { CompleteDocumentSigningDto, SigningDocumentQueryDto } from './dto/signing.dto.js';
import { SigningCertificateService } from './signing-certificate.service.js';
import { SigningServiceClient } from './signing-service.client.js';
import type { RequestEvidence, SigningDocumentKind, SigningEvent, SigningOutcomeHandler } from './signing.types.js';

const VIEW = {
  id: true, title: true, reference: true, status: true, vendorId: true, vendorAgreementId: true, debtAgreementId: true,
  originalHash: true, currentHash: true, completedAt: true, createdAt: true,
  vendor: { select: { userId: true, displayName: true } },
  signatures: {
    orderBy: { createdAt: 'asc' }, // signedAt has whole seconds only, so both parties can share the same value
    select: {
      signerRole: true, signedAt: true, fileHash: true,
      signerUser: { select: { fullName: true } },
      certificate: { select: { commonName: true, organization: true, serialNumber: true } },
    },
  },
} satisfies Prisma.SigningDocumentSelect;
type DocumentRow = Prisma.SigningDocumentGetPayload<{ select: typeof VIEW }>;

/** Who signs in each state, and what comes next. The vendor accepts first; Kaggri countersigns. */
const STEP = {
  [SigningDocumentStatus.PENDING_VENDOR]: { role: AgreementSignerRole.VENDOR, next: SigningDocumentStatus.PENDING_PLATFORM },
  [SigningDocumentStatus.PENDING_PLATFORM]: { role: AgreementSignerRole.PLATFORM, next: SigningDocumentStatus.SIGNED },
  [SigningDocumentStatus.SIGNED]: null,
  [SigningDocumentStatus.CANCELLED]: null,
} as const;

const vietnamTime = (date: Date): string =>
  new Intl.DateTimeFormat('vi-VN', { dateStyle: 'short', timeStyle: 'medium', timeZone: 'Asia/Ho_Chi_Minh' }).format(date);

@Injectable()
export class DocumentSigningService {
  private readonly logger = new Logger(DocumentSigningService.name);
  private readonly handlers = new Map<SigningDocumentKind, SigningOutcomeHandler>();
  private readonly sessionTtlMinutes: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: AuthService,
    private readonly certificates: SigningCertificateService,
    private readonly client: SigningServiceClient,
    @Inject(FILE_STORAGE) private readonly storage: FileStorageService,
    config: ConfigService,
  ) {
    this.sessionTtlMinutes = Number(config.get<string>('SIGNING_SESSION_TTL_MINUTES') ?? '15');
  }

  registerHandler(kind: SigningDocumentKind, handler: SigningOutcomeHandler): void {
    this.handlers.set(kind, handler);
  }

  // --- Used by the modules that own the business records ---

  /** Renders and stores the PDF. Call `discard` if the surrounding transaction fails. */
  async render(namespace: string, input: { title: string; reference: string; blocks: DocumentBlock[] }): Promise<{ fileKey: string; hash: string }> {
    const pdf = await renderSignableDocument(input);
    return { fileKey: (await this.storage.savePrivateFile(namespace, pdf, 'pdf')).key, hash: sha256(pdf) };
  }

  discard(fileKey: string): Promise<void> {
    return this.storage.deleteTemporaryFile(fileKey);
  }

  createDocument(tx: Prisma.TransactionClient, input: {
    id?: string; vendorId: string; title: string; reference: string; file: { fileKey: string; hash: string };
    subject: { vendorAgreementId: string } | { debtAgreementId: string };
  }) {
    const { fileKey, hash } = input.file;
    return tx.signingDocument.create({ data: {
      ...(input.id ? { id: input.id } : {}), ...input.subject, vendorId: input.vendorId, title: input.title, reference: input.reference,
      originalFileKey: fileKey, originalHash: hash, currentFileKey: fileKey, currentHash: hash,
    } });
  }

  // --- Reading ---

  async list(user: AuthenticatedUser, query: SigningDocumentQueryDto) {
    const where: Prisma.SigningDocumentWhereInput = { ...this.scope(user), ...(query.status ? { status: query.status } : {}) };
    const [rows, total] = await Promise.all([
      this.prisma.signingDocument.findMany({ where, select: VIEW, orderBy: { createdAt: 'desc' }, skip: (query.page - 1) * query.limit, take: query.limit }),
      this.prisma.signingDocument.count({ where }),
    ]);
    return { items: rows.map((row) => this.view(user, row)), page: query.page, limit: query.limit, total, totalPages: Math.ceil(total / query.limit) };
  }

  async detail(user: AuthenticatedUser, id: string) {
    return this.view(user, await this.require(user, id));
  }

  async file(user: AuthenticatedUser, id: string) {
    const document = await this.require(user, id);
    return { data: await this.currentFile(document), fileName: `${document.reference}.pdf` };
  }

  async verification(user: AuthenticatedUser, id: string) {
    const document = await this.require(user, id);
    const pdf = await this.storage.readPrivateFile((await this.prisma.signingDocument.findUniqueOrThrow({ where: { id }, select: { currentFileKey: true } })).currentFileKey);
    return this.verify(pdf, sha256(pdf) === document.currentHash ? document : null);
  }

  /** Checks any PDF. The answer names the matching record so a genuine but outdated copy is recognised too. */
  async verifyUpload(pdf: Buffer) {
    const hash = sha256(pdf);
    const document = await this.prisma.signingDocument.findFirst({
      where: { OR: [{ currentHash: hash }, { signatures: { some: { fileHash: hash } } }] }, select: VIEW,
    });
    return this.verify(pdf, document);
  }

  // --- Signing ---

  async createSession(user: AuthenticatedUser, id: string, evidence: RequestEvidence) {
    const document = await this.require(user, id);
    const step = STEP[document.status];
    if (!step) this.notReady('Tài liệu này không còn chờ ký');
    if (step.role !== this.roleOf(user)) {
      this.notReady(step.role === AgreementSignerRole.VENDOR ? 'Nhà cung cấp phải ký trước. Kaggri chỉ ký sau khi nhà cung cấp đã ký.' : 'Bạn đã ký tài liệu này. Đang chờ Kaggri ký xác nhận.');
    }
    const certificate = step.role === AgreementSignerRole.VENDOR ? await this.certificates.requireActive(user.id) : await this.certificates.platform();
    const current = await this.currentFile(document);
    if (document.signatures.length) await this.assertGenuine(current, document.signatures.length);

    const certificateDer = Buffer.from(certificate.certificateDer);
    const signingTime = new Date(Math.floor(Date.now() / 1000) * 1000);
    const slot = SIGNATURE_SLOTS[step.role];
    const prepared = await prepareSignature({
      pdf: current, fieldName: slot.fieldName, rectangle: slot.rectangle, pageIndex: await countPages(current) - 1, signerName: certificate.commonName,
      reason: `Đồng ý ký ${document.title} ${document.reference}`, signingTime,
      appearance: [
        'ĐÃ KÝ SỐ',
        step.role === AgreementSignerRole.VENDOR ? certificate.commonName : `Đại diện: ${user.fullName}`,
        `Đơn vị: ${certificate.organization}`,
        `Thời gian: ${vietnamTime(signingTime)}`,
        `Số chứng thư: ${certificate.serialNumber}`,
      ],
    });
    const signedAttributes = buildSignedAttributes(prepared.digest, certificateDer);
    const stored = await this.storage.savePrivateFile(`signing/${id}`, prepared.pdf, 'pdf');
    const expiresAt = new Date(Date.now() + this.sessionTtlMinutes * 60_000);
    try {
      const { session, abandoned } = await this.prisma.$transaction(async (tx) => {
        const open = { documentId: id, signerRole: step.role, completedAt: null, revokedAt: null };
        const abandoned = await tx.documentSigningSession.findMany({ where: open, select: { preparedFileKey: true } });
        await tx.documentSigningSession.updateMany({ where: open, data: { revokedAt: new Date() } });
        const session = await tx.documentSigningSession.create({ data: {
          documentId: id, signerUserId: user.id, signerRole: step.role, certificateId: certificate.id, documentHash: document.currentHash,
          preparedFileKey: stored.key, byteRange: prepared.byteRange, signedAttributes: new Uint8Array(signedAttributes), signingTime, expiresAt,
        } });
        await this.handler(document).sessionCreated?.(tx, this.event(document, step.role, user.id, evidence));
        return { session, abandoned };
      });
      for (const item of abandoned) await this.cleanUp(item.preparedFileKey);
      return {
        id: session.id, documentId: id, signerRole: step.role, documentHash: session.documentHash, expiresAt,
        byteRange: prepared.byteRange, signedAttributes: signedAttributes.toString('base64'), certificateFingerprint: certificate.fingerprint,
      };
    } catch (error) {
      await this.cleanUp(stored.key);
      throw error;
    }
  }

  /** The exact file being signed, so the signer's browser can recompute the hash itself. */
  async sessionFile(user: AuthenticatedUser, sessionId: string) {
    const session = await this.openSession(user, sessionId);
    return { data: await this.storage.readPrivateFile(session.preparedFileKey), fileName: `${session.document.reference}.pdf` };
  }

  async complete(user: AuthenticatedUser, sessionId: string, dto: CompleteDocumentSigningDto, evidence: RequestEvidence) {
    const session = await this.openSession(user, sessionId);
    const { document, certificate } = session;
    const step = STEP[document.status];
    if (!step || step.role !== session.signerRole || document.currentHash !== session.documentHash) this.notReady('Tài liệu đã thay đổi trạng thái. Vui lòng mở lại và ký lại.');

    const signedAttributes = Buffer.from(session.signedAttributes);
    let signature: Buffer;
    if (session.signerRole === AgreementSignerRole.PLATFORM) {
      await this.auth.confirmPassword(user.id, dto.password ?? '');
      signature = await this.client.signAsPlatform(signedAttributes, user.id, document.id);
    } else {
      if (!dto.signature) throw new AppException(ErrorCode.VALIDATION_ERROR, 'Thiếu giá trị chữ ký', HttpStatus.BAD_REQUEST);
      signature = Buffer.from(dto.signature, 'base64');
    }

    const [prepared, current, root] = await Promise.all([this.storage.readPrivateFile(session.preparedFileKey), this.currentFile(document), this.client.trustedRoot()]);
    let signed: Buffer;
    try {
      const cms = assembleCms({ signedAttributes, signature, signerCertificate: Buffer.from(certificate.certificateDer), chain: [root] });
      signed = embedSignature(prepared, session.byteRange as ByteRange, cms);
    } catch {
      this.verificationFailed();
    }
    // Never trust the signer's side: the new file must extend the current one and verify from scratch.
    if (!signed.subarray(0, current.length).equals(current)) this.verificationFailed();
    const report = await this.assertGenuine(signed, document.signatures.length + 1);
    if (report.signatures.at(-1)?.fingerprint !== certificate.fingerprint) this.verificationFailed();

    const fileHash = sha256(signed);
    const file = await this.storage.savePrivateFile(`signing/${document.id}`, signed, 'pdf');
    try {
      await this.prisma.$transaction(async (tx) => {
        const now = new Date();
        const consumed = await tx.documentSigningSession.updateMany({ where: { id: session.id, completedAt: null, revokedAt: null, expiresAt: { gt: now } }, data: { completedAt: now } });
        if (consumed.count !== 1) this.sessionUsed();
        const completed = step.next === SigningDocumentStatus.SIGNED;
        const moved = await tx.signingDocument.updateMany({
          where: { id: document.id, status: document.status, currentHash: session.documentHash },
          data: { status: step.next, currentFileKey: file.key, currentHash: fileHash, ...(completed ? { completedAt: session.signingTime } : {}) },
        });
        if (moved.count !== 1) this.sessionUsed();
        await tx.documentSignature.create({ data: {
          documentId: document.id, sessionId: session.id, signerUserId: user.id, signerRole: session.signerRole, certificateId: certificate.id,
          inputHash: session.documentHash, fileKey: file.key, fileHash, signedAt: session.signingTime,
          ...(evidence.ipAddress ? { ipAddress: evidence.ipAddress.slice(0, 64) } : {}),
          ...(evidence.userAgent ? { userAgent: evidence.userAgent.slice(0, 500) } : {}),
          ...(evidence.requestId ? { requestId: evidence.requestId.slice(0, 128) } : {}),
        } });
        await this.handler(document).signed(tx, {
          ...this.event(document, session.signerRole, user.id, evidence), fileKey: file.key, fileHash, signedAt: session.signingTime, completed,
        });
      });
    } catch (error) {
      await this.cleanUp(file.key);
      throw error;
    }
    await this.cleanUp(session.preparedFileKey);
    return this.detail(user, document.id);
  }

  // --- Helpers ---

  private async openSession(user: AuthenticatedUser, sessionId: string) {
    const session = await this.prisma.documentSigningSession.findUnique({ where: { id: sessionId }, include: { certificate: true, document: { select: VIEW } } });
    if (!session || session.signerUserId !== user.id) throw new AppException(ErrorCode.SIGNING_SESSION_NOT_FOUND, 'Không tìm thấy phiên ký', HttpStatus.NOT_FOUND);
    if (session.completedAt || session.revokedAt) this.sessionUsed();
    if (session.expiresAt <= new Date()) throw new AppException(ErrorCode.SIGNING_SESSION_EXPIRED, 'Phiên ký đã hết hạn. Vui lòng ký lại.', HttpStatus.GONE);
    return session;
  }

  private async currentFile(document: DocumentRow): Promise<Buffer> {
    const { currentFileKey } = await this.prisma.signingDocument.findUniqueOrThrow({ where: { id: document.id }, select: { currentFileKey: true } });
    const pdf = await this.storage.readPrivateFile(currentFileKey);
    if (sha256(pdf) !== document.currentHash) {
      this.logger.error(`Stored file of signing document ${document.id} does not match its recorded hash`);
      this.verificationFailed();
    }
    return pdf;
  }

  private async assertGenuine(pdf: Buffer, expectedSignatures: number): Promise<PdfReport> {
    const report = await this.report(pdf, true);
    if (report.status !== 'VALID' || report.signatures.length !== expectedSignatures) this.verificationFailed();
    return report;
  }

  private async report(pdf: Buffer, recorded: boolean): Promise<PdfReport> {
    const revocations = await this.certificates.revocations(await readSignerSerials(pdf));
    return verifyPdf(pdf, {
      trustedRoots: [await this.client.trustedRoot()],
      // Without an independent timestamp, only our own record proves that a signature predates a revocation.
      revokedAt: (serial) => (revocations.has(serial) && !recorded ? new Date(0) : revocations.get(serial)),
    });
  }

  private async verify(pdf: Buffer, document: DocumentRow | null) {
    const report = await this.report(pdf, document !== null);
    const hash = sha256(pdf);
    return {
      ...report,
      fileHash: hash,
      signatures: report.signatures.map((item) => ({
        ...item, signerRole: Object.entries(SIGNATURE_SLOTS).find(([, slot]) => slot.fieldName === item.fieldName)?.[0] ?? null,
      })),
      record: document ? { reference: document.reference, title: document.title, status: document.status, latest: document.currentHash === hash } : null,
    };
  }

  private async require(user: AuthenticatedUser, id: string): Promise<DocumentRow> {
    const document = await this.prisma.signingDocument.findFirst({ where: { id, ...this.scope(user) }, select: VIEW });
    if (!document) throw new AppException(ErrorCode.SIGNING_DOCUMENT_NOT_FOUND, 'Không tìm thấy tài liệu', HttpStatus.NOT_FOUND);
    return document;
  }

  private scope(user: AuthenticatedUser): Prisma.SigningDocumentWhereInput {
    return user.role === UserRole.ADMIN ? {} : { vendor: { userId: user.id } };
  }

  private roleOf(user: AuthenticatedUser): AgreementSignerRole {
    return user.role === UserRole.ADMIN ? AgreementSignerRole.PLATFORM : AgreementSignerRole.VENDOR;
  }

  private handler(document: DocumentRow): SigningOutcomeHandler {
    const handler = this.handlers.get(document.vendorAgreementId ? 'VENDOR_AGREEMENT' : 'DEBT_AGREEMENT');
    if (!handler) throw new Error('No signing handler is registered for this document');
    return handler;
  }

  private event(document: DocumentRow, signerRole: AgreementSignerRole, signerUserId: string, evidence: RequestEvidence): SigningEvent {
    return {
      documentId: document.id, vendorAgreementId: document.vendorAgreementId, debtAgreementId: document.debtAgreementId,
      documentHash: document.currentHash, signerRole, signerUserId, evidence,
    };
  }

  private view(user: AuthenticatedUser, row: DocumentRow) {
    const { vendor, vendorId, vendorAgreementId, debtAgreementId, signatures, ...rest } = row;
    return {
      ...rest,
      kind: (vendorAgreementId ? 'VENDOR_AGREEMENT' : 'DEBT_AGREEMENT') satisfies SigningDocumentKind,
      subjectId: vendorAgreementId ?? debtAgreementId,
      vendor: { id: vendorId, displayName: vendor.displayName },
      canSign: STEP[row.status]?.role === this.roleOf(user),
      signatures: signatures.map((item) => ({
        signerRole: item.signerRole, signedAt: item.signedAt, fileHash: item.fileHash, signerName: item.certificate.commonName,
        organization: item.certificate.organization, serialNumber: item.certificate.serialNumber,
        // Kaggri signs with one organisation certificate; the admin who approved it is recorded here.
        authorizedBy: item.signerRole === AgreementSignerRole.PLATFORM ? item.signerUser.fullName : null,
      })),
    };
  }

  /** Leftover temporary files are harmless, so failing to delete one must not fail the request. */
  private async cleanUp(fileKey: string): Promise<void> {
    await this.storage.deleteTemporaryFile(fileKey).catch((error: unknown) =>
      this.logger.warn(`Could not delete temporary signing file: ${error instanceof Error ? error.message : 'unknown error'}`));
  }

  private notReady(message: string): never {
    throw new AppException(ErrorCode.SIGNING_DOCUMENT_NOT_READY, message, HttpStatus.CONFLICT);
  }

  private sessionUsed(): never {
    throw new AppException(ErrorCode.SIGNING_SESSION_ALREADY_USED, 'Phiên ký đã được dùng hoặc đã bị thay bằng phiên mới', HttpStatus.CONFLICT);
  }

  private verificationFailed(): never {
    throw new AppException(ErrorCode.SIGNATURE_VERIFICATION_FAILED, 'Chữ ký hoặc tệp không vượt qua bước xác minh nên không được lưu', HttpStatus.UNPROCESSABLE_ENTITY);
  }
}
