import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import fontkit from '@pdf-lib/fontkit';
import { PDFDocument, rgb, type PDFFont } from 'pdf-lib';
import {
  AccountStatus,
  AgreementAuditAction,
  AgreementDocumentType,
  AgreementSignerRole,
  AgreementTemplateStatus,
  UserRole,
  VendorAgreementStatus,
  VendorApplicationStatus,
} from '../../generated/prisma/enums.js';
import { AppException } from '../../common/errors/app.exception.js';
import { ErrorCode } from '../../common/errors/error-code.js';
import { PrismaService } from '../../database/prisma.service.js';
import { detectAllowedFile, sha256, validateDetectedFileContent } from '../../storage/file-validation.js';
import { FILE_STORAGE, type FileStorageService } from '../../storage/file-storage.service.js';
import type { AuthenticatedUser } from '../auth/auth.types.js';
import type { CompleteSigningDto } from './dto/complete-signing.dto.js';
import type { RequestEvidence } from './agreement.types.js';

@Injectable()
export class AgreementService {
  private readonly templateVersion: string;
  private readonly sessionTtlMinutes: number;
  private readonly maxSignatureBytes: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    @Inject(FILE_STORAGE) private readonly storage: FileStorageService,
  ) {
    this.templateVersion = config.get<string>('AGREEMENT_TEMPLATE_VERSION') ?? '1.0';
    this.sessionTtlMinutes = Number(config.get<string>('SIGNING_SESSION_TTL_MINUTES') ?? '15');
    this.maxSignatureBytes = Number(config.get<string>('MAX_SIGNATURE_UPLOAD_MB') ?? '2') * 1024 * 1024;
  }

  async ensureAgreement(applicationId: string, actorUserId: string) {
    const existing = await this.prisma.vendorAgreement.findUnique({ where: { applicationId } });
    if (existing) return existing;
    const application = await this.prisma.vendorApplication.findUnique({
      where: { id: applicationId }, include: { vendor: { include: { user: true } } },
    });
    if (!application || application.status !== VendorApplicationStatus.APPROVED) {
      throw new AppException(ErrorCode.APPLICATION_NOT_APPROVED, 'Application must be approved first', HttpStatus.CONFLICT);
    }
    if (application.vendor.user.accountStatus === AccountStatus.SUSPENDED) {
      throw new AppException(ErrorCode.ACCOUNT_SUSPENDED, 'Vendor is suspended', HttpStatus.FORBIDDEN);
    }
    const template = await this.ensureTemplate();
    const agreementNumber = `KAG-${new Date().getUTCFullYear()}-${randomBytes(6).toString('hex').toUpperCase()}`;
    const rendered = this.renderTemplate(await readFile(resolve('templates/vendor-cooperation-agreement-v1.md'), 'utf8'), {
      AGREEMENT_NUMBER: agreementNumber,
      TEMPLATE_VERSION: template.version,
      CREATED_DATE: new Date().toISOString().slice(0, 10),
      KAGGRI_LEGAL_NAME: 'Kaggri [LEGAL ENTITY NAME - CONFIGURATION REQUIRED]',
      VENDOR_LEGAL_NAME: application.legalName ?? '',
      VENDOR_BUSINESS_TYPE: application.businessType ?? '',
      VENDOR_REPRESENTATIVE: application.representativeName ?? '',
      VENDOR_REGISTRATION_INFO: application.registrationNumber ?? 'Not applicable',
      COMMISSION_POLICY_REFERENCE: '[APPROVED POLICY REFERENCE REQUIRED]',
      EFFECTIVE_TERM: '[AUTHORIZED BUSINESS CONFIGURATION REQUIRED]',
    });
    const pdf = await this.textPdf(rendered);
    const stored = await this.storage.savePrivateFile(`agreements/${application.vendorId}`, Buffer.from(pdf), 'pdf');
    try {
      return await this.prisma.$transaction(async (tx) => {
        const agreement = await tx.vendorAgreement.create({
          data: { vendorId: application.vendorId, applicationId, templateId: template.id, agreementNumber, snapshotFileKey: stored.key, snapshotHash: sha256(Buffer.from(pdf)) },
        });
        await tx.agreementAuditEvent.create({ data: { agreementId: agreement.id, actorUserId, action: AgreementAuditAction.AGREEMENT_CREATED, documentHash: agreement.snapshotHash, agreementVersion: template.version } });
        return agreement;
      });
    } catch (error: unknown) {
      await this.storage.deleteTemporaryFile(stored.key);
      if (typeof error === 'object' && error && 'code' in error && error.code === 'P2002') return this.prisma.vendorAgreement.findUniqueOrThrow({ where: { applicationId } });
      throw error;
    }
  }

  async listForVendor(userId: string) {
    return this.prisma.vendorAgreement.findMany({ where: { vendor: { userId } }, select: this.publicSelect(), orderBy: { createdAt: 'desc' } });
  }

  async detailForVendor(userId: string, agreementId: string) {
    const agreement = await this.prisma.vendorAgreement.findFirst({ where: { id: agreementId, vendor: { userId } }, select: this.publicSelect() });
    if (!agreement) this.notFound();
    return agreement;
  }

  async detailForAdmin(agreementId: string) {
    const agreement = await this.prisma.vendorAgreement.findUnique({ where: { id: agreementId }, include: { signatures: true, signingSessions: true, auditEvents: true, application: true, template: true } });
    if (!agreement) this.notFound();
    return this.stripKeys(agreement);
  }

  async document(user: AuthenticatedUser, agreementId: string) {
    const agreement = await this.prisma.vendorAgreement.findUnique({ where: { id: agreementId }, include: { vendor: true } });
    if (!agreement || (user.role !== UserRole.ADMIN && agreement.vendor.userId !== user.id)) this.notFound();
    const key = agreement.status === VendorAgreementStatus.SIGNED && agreement.finalFileKey ? agreement.finalFileKey : agreement.snapshotFileKey;
    return { data: await this.storage.readPrivateFile(key), fileName: `${agreement.agreementNumber}.pdf` };
  }

  async createSigningSession(user: AuthenticatedUser, agreementId: string, signerRole: AgreementSignerRole, evidence: RequestEvidence) {
    const agreement = await this.prisma.vendorAgreement.findUnique({ where: { id: agreementId }, include: { vendor: true, template: true } });
    if (!agreement) this.notFound();
    if (signerRole === AgreementSignerRole.PLATFORM) {
      if (user.role !== UserRole.ADMIN || agreement.status !== VendorAgreementStatus.PENDING_PLATFORM_SIGNATURE) this.notSignable();
    } else if (user.role !== UserRole.VENDOR || agreement.vendor.userId !== user.id || agreement.status !== VendorAgreementStatus.PENDING_VENDOR_SIGNATURE) this.notSignable();
    const expiresAt = new Date(Date.now() + this.sessionTtlMinutes * 60_000);
    return this.prisma.$transaction(async (tx) => {
      await tx.agreementSigningSession.updateMany({ where: { agreementId, signerRole, completedAt: null, revokedAt: null }, data: { revokedAt: new Date() } });
      const session = await tx.agreementSigningSession.create({ data: { agreementId, signerUserId: user.id, signerRole, expectedDocumentHash: agreement.snapshotHash, expiresAt } });
      await tx.agreementAuditEvent.create({ data: { agreementId, signingSessionId: session.id, actorUserId: user.id, action: AgreementAuditAction.SIGNING_SESSION_CREATED, documentHash: agreement.snapshotHash, agreementVersion: agreement.template.version, ...this.evidenceData(evidence) } });
      return { id: session.id, agreementId, expectedDocumentHash: session.expectedDocumentHash, expiresAt, signerRole };
    });
  }

  async completeSigning(user: AuthenticatedUser, sessionId: string, dto: CompleteSigningDto, file: Express.Multer.File | undefined, expectedRole: AgreementSignerRole, evidence: RequestEvidence) {
    if (!dto.consent) throw new AppException(ErrorCode.SIGNATURE_CONSENT_REQUIRED, 'Explicit signing consent is required', HttpStatus.BAD_REQUEST);
    if (!file?.buffer?.length || file.size > this.maxSignatureBytes) this.invalidSignature();
    const detected = detectAllowedFile(file.buffer);
    if (!detected || detected.mimeType === 'application/pdf') this.invalidSignature();
    if (!(await validateDetectedFileContent(file.buffer, detected))) this.invalidSignature();
    const session = await this.prisma.agreementSigningSession.findUnique({ where: { id: sessionId }, include: { agreement: { include: { vendor: true, template: true, signatures: true } } } });
    if (!session || session.signerUserId !== user.id || session.signerRole !== expectedRole) this.notSignable();
    if (session.completedAt || session.revokedAt) throw new AppException(ErrorCode.SIGNING_SESSION_ALREADY_USED, 'Signing session already used or revoked', HttpStatus.CONFLICT);
    if (session.expiresAt <= new Date()) throw new AppException(ErrorCode.SIGNING_SESSION_EXPIRED, 'Signing session expired', HttpStatus.GONE);
    if (dto.expectedDocumentHash !== session.expectedDocumentHash || dto.expectedDocumentHash !== session.agreement.snapshotHash) throw new AppException(ErrorCode.AGREEMENT_VERSION_MISMATCH, 'Agreement document hash does not match', HttpStatus.CONFLICT);
    const expectedStatus = expectedRole === AgreementSignerRole.PLATFORM ? VendorAgreementStatus.PENDING_PLATFORM_SIGNATURE : VendorAgreementStatus.PENDING_VENDOR_SIGNATURE;
    if (session.agreement.status !== expectedStatus) this.notSignable();

    const signatureFile = await this.storage.savePrivateFile(`signatures/${session.agreementId}`, file.buffer, detected.extension);
    let finalFile: { key: string } | undefined;
    try {
      if (expectedRole === AgreementSignerRole.VENDOR) {
        const platform = session.agreement.signatures.find((s) => s.signerRole === AgreementSignerRole.PLATFORM);
        if (!platform) this.notSignable();
        const finalPdf = await this.finalPdf(
          await this.storage.readPrivateFile(session.agreement.snapshotFileKey),
          await this.storage.readPrivateFile(platform.signatureAssetKey),
          file.buffer,
          session.agreement.agreementNumber,
        );
        finalFile = await this.storage.savePrivateFile(`agreements/${session.agreement.vendorId}`, Buffer.from(finalPdf), 'pdf');
      }
      const now = new Date();
      return await this.prisma.$transaction(async (tx) => {
        const consumed = await tx.agreementSigningSession.updateMany({ where: { id: session.id, completedAt: null, revokedAt: null, expiresAt: { gt: now } }, data: { completedAt: now } });
        if (consumed.count !== 1) throw new AppException(ErrorCode.SIGNING_SESSION_ALREADY_USED, 'Signing session was concurrently used', HttpStatus.CONFLICT);
        await tx.agreementSignature.create({ data: { agreementId: session.agreementId, signingSessionId: session.id, signerUserId: user.id, signerRole: expectedRole, method: dto.method, signatureAssetKey: signatureFile.key, signedAt: now } });
        const action = expectedRole === AgreementSignerRole.PLATFORM ? AgreementAuditAction.PLATFORM_SIGNED : AgreementAuditAction.VENDOR_SIGNED;
        await tx.agreementAuditEvent.create({ data: { agreementId: session.agreementId, signingSessionId: session.id, actorUserId: user.id, action, documentHash: session.agreement.snapshotHash, agreementVersion: session.agreement.template.version, signatureAssetKey: signatureFile.key, ...this.evidenceData(evidence) } });
        if (expectedRole === AgreementSignerRole.PLATFORM) {
          return tx.vendorAgreement.update({ where: { id: session.agreementId }, data: { status: VendorAgreementStatus.PENDING_VENDOR_SIGNATURE } });
        }
        const finalBuffer = await this.storage.readPrivateFile(finalFile!.key);
        const agreement = await tx.vendorAgreement.update({ where: { id: session.agreementId }, data: { status: VendorAgreementStatus.SIGNED, finalFileKey: finalFile!.key, finalFileHash: sha256(finalBuffer), finalizedAt: now, effectiveFrom: now } });
        await tx.agreementAuditEvent.create({ data: { agreementId: agreement.id, actorUserId: user.id, action: AgreementAuditAction.AGREEMENT_FINALIZED, documentHash: agreement.finalFileHash!, agreementVersion: session.agreement.template.version, ...this.evidenceData(evidence) } });
        return agreement;
      });
    } catch (error) {
      await this.storage.deleteTemporaryFile(signatureFile.key);
      if (finalFile) await this.storage.deleteTemporaryFile(finalFile.key);
      throw error;
    }
  }

  async auditForVendor(userId: string, agreementId: string) {
    const agreement = await this.prisma.vendorAgreement.findFirst({ where: { id: agreementId, vendor: { userId } }, select: { id: true } });
    if (!agreement) this.notFound();
    return this.prisma.agreementAuditEvent.findMany({ where: { agreementId }, select: { id: true, action: true, agreementVersion: true, documentHash: true, createdAt: true, metadata: true } });
  }

  private async ensureTemplate() {
    const path = 'templates/vendor-cooperation-agreement-v1.md';
    const raw = await readFile(resolve(path), 'utf8');
    const content = Buffer.from(raw.replace(/\r\n/g, '\n'), 'utf8');
    const templateHash = sha256(content);
    const existing = await this.prisma.agreementTemplate.findUnique({ where: { documentType_version: { documentType: AgreementDocumentType.VENDOR_COOPERATION_AGREEMENT, version: this.templateVersion } } });
    if (existing) {
      if (existing.templateHash !== templateHash) throw new AppException(ErrorCode.CONFLICT, 'Template content changed without a version increment', HttpStatus.CONFLICT);
      return existing;
    }
    return this.prisma.agreementTemplate.create({ data: { documentType: AgreementDocumentType.VENDOR_COOPERATION_AGREEMENT, version: this.templateVersion, templateFileKey: path, templateHash, status: AgreementTemplateStatus.ACTIVE } });
  }

  private renderTemplate(template: string, values: Record<string, string>) { return template.replace(/\{\{([A-Z_]+)\}\}/g, (_match, key: string) => values[key] ?? `[MISSING:${key}]`); }

  private async unicodeFont(document: PDFDocument): Promise<PDFFont> {
    document.registerFontkit(fontkit);
    const bytes = await readFile(resolve('node_modules/@fontsource/noto-sans/files/noto-sans-vietnamese-400-normal.woff'));
    return document.embedFont(bytes, { subset: true });
  }

  private async textPdf(content: string): Promise<Uint8Array> {
    const pdf = await PDFDocument.create();
    const font = await this.unicodeFont(pdf);
    let page = pdf.addPage([595, 842]); let y = 800;
    for (const raw of content.split('\n')) {
      for (const line of this.wrap(raw, 90)) {
        if (y < 50) { page = pdf.addPage([595, 842]); y = 800; }
        page.drawText(line, { x: 45, y, size: 10, font, color: rgb(0.1, 0.1, 0.1) }); y -= 15;
      }
      y -= 3;
    }
    return pdf.save();
  }

  private async finalPdf(snapshot: Buffer, platformSignature: Buffer, vendorSignature: Buffer, reference: string): Promise<Uint8Array> {
    const pdf = await PDFDocument.load(snapshot); const font = await this.unicodeFont(pdf);
    const page = pdf.addPage([595, 842]);
    page.drawText(`Kaggri Sign - Signature Evidence`, { x: 45, y: 790, size: 16, font });
    page.drawText(`Agreement: ${reference}`, { x: 45, y: 760, size: 10, font });
    const embed = async (data: Buffer) => data[0] === 0x89 ? pdf.embedPng(data) : pdf.embedJpg(data);
    const p = await embed(platformSignature); const v = await embed(vendorSignature);
    page.drawText('Kaggri authorized representative', { x: 45, y: 700, size: 10, font });
    page.drawImage(p, { x: 45, y: 570, width: 200, height: 100 });
    page.drawText('Vendor authorized representative', { x: 320, y: 700, size: 10, font });
    page.drawImage(v, { x: 320, y: 570, width: 200, height: 100 });
    page.drawText(`Finalized UTC: ${new Date().toISOString()}`, { x: 45, y: 520, size: 9, font });
    page.drawText('Electronic image signatures; not a PKI certificate-backed digital signature.', { x: 45, y: 495, size: 8, font });
    return pdf.save();
  }

  private wrap(text: string, length: number): string[] { if (!text) return ['']; const words = text.split(/\s+/); const lines: string[] = []; let line = ''; for (const word of words) { if (`${line} ${word}`.trim().length > length && line) { lines.push(line); line = word; } else line = `${line} ${word}`.trim(); } if (line) lines.push(line); return lines; }
  private publicSelect() { return { id: true, agreementNumber: true, status: true, snapshotHash: true, finalFileHash: true, effectiveFrom: true, effectiveUntil: true, finalizedAt: true, createdAt: true, updatedAt: true, template: { select: { version: true, documentType: true } }, signatures: { select: { signerRole: true, method: true, signedAt: true } } } as const; }
  private stripKeys(value: any): any { if (Array.isArray(value)) return value.map((v) => this.stripKeys(v)); if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).filter(([key]) => !key.toLowerCase().includes('filekey') && !key.toLowerCase().includes('assetkey')).map(([key, item]) => [key, this.stripKeys(item)])); return value; }
  private evidenceData(e: RequestEvidence) { return { ...(e.requestId ? { requestId: e.requestId } : {}), ...(e.ipAddress ? { ipAddress: e.ipAddress } : {}), ...(e.userAgent ? { userAgent: e.userAgent.slice(0, 500) } : {}) }; }
  private notFound(): never { throw new AppException(ErrorCode.AGREEMENT_NOT_FOUND, 'Agreement not found', HttpStatus.NOT_FOUND); }
  private notSignable(): never { throw new AppException(ErrorCode.AGREEMENT_NOT_SIGNABLE, 'Agreement is not signable by this user in its current state', HttpStatus.CONFLICT); }
  private invalidSignature(): never { throw new AppException(ErrorCode.DOCUMENT_UPLOAD_INVALID, 'A valid PNG/JPEG signature image within the configured limit is required', HttpStatus.BAD_REQUEST); }
}
