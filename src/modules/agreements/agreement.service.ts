import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { HttpStatus, Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client.js';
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
import { markdownBlocks } from '../../signing-core/document-pdf.js';
import { sha256 } from '../../storage/file-validation.js';
import { vietnamToday } from '../../common/utils/vietnam-date.js';
import { FILE_STORAGE, type FileStorageService } from '../../storage/file-storage.service.js';
import type { AuthenticatedUser } from '../auth/auth.types.js';
import { DocumentSigningService } from '../signing/document-signing.service.js';
import type { DocumentSignedEvent, RequestEvidence, SigningEvent } from '../signing/signing.types.js';

const DOCUMENT_TITLE = 'Thỏa thuận hợp tác nhà cung cấp';
/**
 * The template file and its version change together. A changed file needs a new file name and version, and the old
 * file must stay: the database stores each version's hash (and agreements point at it), and the team shares one
 * database while working on different commits. Each paragraph is one line: every line becomes its own PDF paragraph.
 */
const TEMPLATE = { path: 'templates/vendor-cooperation-agreement-v2.1.md', version: '2.1' } as const;
/** DD/MM/YYYY on the Vietnamese calendar. */
const formatVietnamDate = (date: Date): string => vietnamToday(date).split('-').reverse().join('/');
const BUSINESS_TYPE_LABELS: Record<string, string> = {
  INDIVIDUAL_PRODUCER: 'Cá nhân sản xuất',
  HOUSEHOLD_BUSINESS: 'Hộ kinh doanh',
  COOPERATIVE: 'Hợp tác xã',
  ENTERPRISE: 'Doanh nghiệp',
};

@Injectable()
export class AgreementService implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(FILE_STORAGE) private readonly storage: FileStorageService,
    private readonly signing: DocumentSigningService,
  ) {}

  onModuleInit(): void {
    this.signing.registerHandler('VENDOR_AGREEMENT', {
      sessionCreated: (tx, event) => this.recordAudit(tx, event, AgreementAuditAction.SIGNING_SESSION_CREATED, event.documentHash),
      signed: (tx, event) => this.applySignature(tx, event),
    });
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
    const file = await this.renderAgreement(application, agreementNumber, template.version, new Date());
    try {
      return await this.prisma.$transaction(async (tx) => {
        const agreement = await tx.vendorAgreement.create({
          data: { vendorId: application.vendorId, applicationId, templateId: template.id, agreementNumber, snapshotFileKey: file.fileKey, snapshotHash: file.hash },
        });
        await this.signing.createDocument(tx, { vendorId: application.vendorId, title: DOCUMENT_TITLE, reference: agreementNumber, file, subject: { vendorAgreementId: agreement.id } });
        await tx.agreementAuditEvent.create({ data: { agreementId: agreement.id, actorUserId, action: AgreementAuditAction.AGREEMENT_CREATED, documentHash: agreement.snapshotHash, agreementVersion: template.version } });
        return agreement;
      });
    } catch (error: unknown) {
      await this.signing.discard(file.fileKey);
      if (typeof error === 'object' && error && 'code' in error && error.code === 'P2002') return this.prisma.vendorAgreement.findUniqueOrThrow({ where: { applicationId } });
      throw error;
    }
  }

  /**
   * Moves an unsigned agreement from the old image flow to digital signing. The file is rendered again because
   * the old one has no signature page. Images already collected stay on record but no longer count.
   */
  async convertPendingToDigital(agreementId: string, actorUserId: string): Promise<boolean> {
    const agreement = await this.prisma.vendorAgreement.findUnique({
      where: { id: agreementId }, include: { signingDocument: { select: { id: true } }, template: true, application: true },
    });
    if (!agreement) this.notFound();
    const pending: VendorAgreementStatus[] = [VendorAgreementStatus.PENDING_PLATFORM_SIGNATURE, VendorAgreementStatus.PENDING_VENDOR_SIGNATURE];
    if (agreement.signingDocument || !pending.includes(agreement.status)) return false;
    const file = await this.renderAgreement(agreement.application, agreement.agreementNumber, agreement.template.version, agreement.createdAt);
    try {
      await this.prisma.$transaction(async (tx) => {
        const moved = await tx.vendorAgreement.updateMany({
          where: { id: agreementId, status: agreement.status },
          data: { status: VendorAgreementStatus.PENDING_VENDOR_SIGNATURE, snapshotFileKey: file.fileKey, snapshotHash: file.hash },
        });
        if (moved.count !== 1) throw new AppException(ErrorCode.CONFLICT, 'Agreement changed while it was being converted', HttpStatus.CONFLICT);
        await tx.agreementSigningSession.updateMany({ where: { agreementId, completedAt: null, revokedAt: null }, data: { revokedAt: new Date() } });
        await this.signing.createDocument(tx, { vendorId: agreement.vendorId, title: DOCUMENT_TITLE, reference: agreement.agreementNumber, file, subject: { vendorAgreementId: agreementId } });
        await tx.agreementAuditEvent.create({ data: {
          agreementId, actorUserId, action: AgreementAuditAction.AGREEMENT_CREATED, documentHash: file.hash, agreementVersion: agreement.template.version,
          metadata: { reason: 'CONVERTED_TO_DIGITAL_SIGNATURE', previousStatus: agreement.status, previousDocumentHash: agreement.snapshotHash },
        } });
      });
    } catch (error) {
      await this.signing.discard(file.fileKey);
      throw error;
    }
    return true;
  }

  async listForVendor(userId: string) {
    const agreements = await this.prisma.vendorAgreement.findMany({ where: { vendor: { userId } }, select: this.publicSelect(), orderBy: { createdAt: 'desc' } });
    return agreements.map((agreement) => this.publicView(agreement));
  }

  async detailForVendor(userId: string, agreementId: string) {
    const agreement = await this.prisma.vendorAgreement.findFirst({ where: { id: agreementId, vendor: { userId } }, select: this.publicSelect() });
    if (!agreement) this.notFound();
    return this.publicView(agreement);
  }

  async detailForAdmin(agreementId: string) {
    const agreement = await this.prisma.vendorAgreement.findUnique({ where: { id: agreementId }, include: { signatures: true, signingSessions: true, auditEvents: true, application: true, template: true } });
    if (!agreement) this.notFound();
    return this.stripKeys(agreement);
  }

  async document(user: AuthenticatedUser, agreementId: string) {
    const agreement = await this.prisma.vendorAgreement.findUnique({ where: { id: agreementId }, include: { vendor: true, signingDocument: { select: { currentFileKey: true } } } });
    if (!agreement || (user.role !== UserRole.ADMIN && agreement.vendor.userId !== user.id)) this.notFound();
    const key = agreement.signingDocument?.currentFileKey ?? (agreement.status === VendorAgreementStatus.SIGNED && agreement.finalFileKey ? agreement.finalFileKey : agreement.snapshotFileKey);
    return { data: await this.storage.readPrivateFile(key), fileName: `${agreement.agreementNumber}.pdf` };
  }

  /** The image-signature endpoints stay only to tell older clients, such as the mobile app, where to sign now. */
  rejectImageSigning(): never {
    throw new AppException(ErrorCode.DIGITAL_SIGNATURE_REQUIRED, 'Thỏa thuận này cần ký số trên trang web Kaggri-Trade, không dùng ảnh chữ ký.', HttpStatus.CONFLICT);
  }

  async auditForVendor(userId: string, agreementId: string) {
    const agreement = await this.prisma.vendorAgreement.findFirst({ where: { id: agreementId, vendor: { userId } }, select: { id: true } });
    if (!agreement) this.notFound();
    return this.prisma.agreementAuditEvent.findMany({ where: { agreementId }, select: { id: true, action: true, agreementVersion: true, documentHash: true, createdAt: true, metadata: true } });
  }

  private async ensureTemplate() {
    const { path, version } = TEMPLATE;
    const raw = await readFile(resolve(path), 'utf8');
    const content = Buffer.from(raw.replace(/\r\n/g, '\n'), 'utf8');
    const templateHash = sha256(content);
    const existing = await this.prisma.agreementTemplate.findUnique({ where: { documentType_version: { documentType: AgreementDocumentType.VENDOR_COOPERATION_AGREEMENT, version } } });
    if (existing) {
      if (existing.templateHash !== templateHash) throw new AppException(ErrorCode.CONFLICT, 'Template content changed without a version increment', HttpStatus.CONFLICT);
      return existing;
    }
    return this.prisma.agreementTemplate.create({ data: { documentType: AgreementDocumentType.VENDOR_COOPERATION_AGREEMENT, version, templateFileKey: path, templateHash, status: AgreementTemplateStatus.ACTIVE } });
  }

  private renderTemplate(template: string, values: Record<string, string>) { return template.replace(/\{\{([A-Z_]+)\}\}/g, (_match, key: string) => values[key] ?? `[MISSING:${key}]`); }

  private async renderAgreement(
    application: { vendorId: string; legalName: string | null; businessType: string | null; representativeName: string | null; registrationNumber: string | null },
    agreementNumber: string, templateVersion: string, createdAt: Date,
  ) {
    const template = await readFile(resolve(TEMPLATE.path), 'utf8');
    const rendered = this.renderTemplate(template, {
      AGREEMENT_NUMBER: agreementNumber,
      TEMPLATE_VERSION: templateVersion,
      CREATED_DATE: formatVietnamDate(createdAt),
      KAGGRI_LEGAL_NAME: 'Sàn giao dịch nông sản Kaggri Trade (bản demo PBL6)',
      VENDOR_LEGAL_NAME: application.legalName ?? '',
      VENDOR_BUSINESS_TYPE: (application.businessType && BUSINESS_TYPE_LABELS[application.businessType]) ?? application.businessType ?? '',
      VENDOR_REPRESENTATIVE: application.representativeName ?? '',
      VENDOR_REGISTRATION_INFO: application.registrationNumber || 'Không áp dụng (cá nhân sản xuất)',
      COMMISSION_POLICY_REFERENCE: 'theo Chính sách phí dịch vụ đang công bố trên Kaggri Trade tại thời điểm phát sinh đơn hàng.',
      EFFECTIVE_TERM: 'có hiệu lực từ khi Bên A ký xác nhận, thời hạn 12 tháng và tự động gia hạn từng 12 tháng nếu không bên nào thông báo chấm dứt trước ít nhất 30 ngày.',
    });
    // Older templates end with blank lines for handwritten signatures; the digital signature page replaces them.
    const body = rendered.split(/^## Signatures\s*$/m)[0]!;
    return this.signing.render(`agreements/${application.vendorId}`, { title: DOCUMENT_TITLE, reference: agreementNumber, blocks: markdownBlocks(body) });
  }

  private async applySignature(tx: Prisma.TransactionClient, event: DocumentSignedEvent): Promise<void> {
    const vendorSigned = event.signerRole === AgreementSignerRole.VENDOR;
    const moved = await tx.vendorAgreement.updateMany({
      where: { id: event.vendorAgreementId!, status: vendorSigned ? VendorAgreementStatus.PENDING_VENDOR_SIGNATURE : VendorAgreementStatus.PENDING_PLATFORM_SIGNATURE },
      data: event.completed
        ? { status: VendorAgreementStatus.SIGNED, finalFileKey: event.fileKey, finalFileHash: event.fileHash, finalizedAt: event.signedAt, effectiveFrom: event.signedAt }
        : { status: VendorAgreementStatus.PENDING_PLATFORM_SIGNATURE },
    });
    if (moved.count !== 1) throw new AppException(ErrorCode.AGREEMENT_NOT_SIGNABLE, 'Thỏa thuận không còn ở trạng thái chờ ký', HttpStatus.CONFLICT);
    await this.recordAudit(tx, event, vendorSigned ? AgreementAuditAction.VENDOR_SIGNED : AgreementAuditAction.PLATFORM_SIGNED, event.fileHash);
    if (event.completed) await this.recordAudit(tx, event, AgreementAuditAction.AGREEMENT_FINALIZED, event.fileHash);
  }

  private async recordAudit(tx: Prisma.TransactionClient, event: SigningEvent, action: AgreementAuditAction, documentHash: string): Promise<void> {
    const { template } = await tx.vendorAgreement.findUniqueOrThrow({ where: { id: event.vendorAgreementId! }, select: { template: { select: { version: true } } } });
    await tx.agreementAuditEvent.create({ data: {
      agreementId: event.vendorAgreementId!, actorUserId: event.signerUserId, action, documentHash, agreementVersion: template.version,
      metadata: { method: 'DIGITAL', signerRole: event.signerRole }, ...this.evidenceData(event.evidence),
    } });
  }

  private publicSelect() { return { id: true, agreementNumber: true, status: true, snapshotHash: true, finalFileHash: true, effectiveFrom: true, effectiveUntil: true, finalizedAt: true, createdAt: true, updatedAt: true, template: { select: { version: true, documentType: true } }, signatures: { select: { signerRole: true, method: true, signedAt: true } }, signingDocument: { select: { id: true, signatures: { select: { signerRole: true, signedAt: true }, orderBy: { createdAt: 'asc' } } } } } as const; }
  private publicView<T extends { signatures: unknown[]; signingDocument: { id: string; signatures: { signerRole: AgreementSignerRole; signedAt: Date }[] } | null }>(agreement: T) {
    const { signingDocument, ...rest } = agreement;
    return {
      ...rest, signatureType: signingDocument ? 'DIGITAL' as const : 'IMAGE' as const, signingDocumentId: signingDocument?.id ?? null,
      signatures: signingDocument ? signingDocument.signatures.map((item) => ({ ...item, method: 'DIGITAL' as const })) : rest.signatures,
    };
  }
  private stripKeys(value: any): any { if (Array.isArray(value)) return value.map((v) => this.stripKeys(v)); if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).filter(([key]) => !key.toLowerCase().includes('filekey') && !key.toLowerCase().includes('assetkey')).map(([key, item]) => [key, this.stripKeys(item)])); return value; }
  private evidenceData(e: RequestEvidence) { return { ...(e.requestId ? { requestId: e.requestId } : {}), ...(e.ipAddress ? { ipAddress: e.ipAddress } : {}), ...(e.userAgent ? { userAgent: e.userAgent.slice(0, 500) } : {}) }; }
  private notFound(): never { throw new AppException(ErrorCode.AGREEMENT_NOT_FOUND, 'Agreement not found', HttpStatus.NOT_FOUND); }
}
