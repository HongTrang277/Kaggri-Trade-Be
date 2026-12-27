import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  AccountStatus,
  DocumentVerificationStatus,
  VendorApplicationStatus,
  VendorApprovalStatus,
  VendorBusinessType,
  VendorDocumentType,
} from '../../generated/prisma/enums.js';
import { AppException } from '../../common/errors/app.exception.js';
import { ErrorCode } from '../../common/errors/error-code.js';
import { PrismaService } from '../../database/prisma.service.js';
import { detectAllowedFile, sha256, validateDetectedFileContent } from '../../storage/file-validation.js';
import { FILE_STORAGE, type FileStorageService } from '../../storage/file-storage.service.js';
import type { UpsertVendorApplicationDto } from './dto/upsert-application.dto.js';
import type { UploadVendorDocumentDto } from './dto/upload-document.dto.js';

const editableStatuses: VendorApplicationStatus[] = [VendorApplicationStatus.DRAFT, VendorApplicationStatus.NEEDS_INFORMATION];

const requirements: Record<VendorBusinessType, VendorDocumentType[]> = {
  INDIVIDUAL_PRODUCER: [VendorDocumentType.REPRESENTATIVE_ID, VendorDocumentType.FARM_OR_PRODUCER_EVIDENCE],
  HOUSEHOLD_BUSINESS: [VendorDocumentType.BUSINESS_REGISTRATION, VendorDocumentType.TAX_REGISTRATION, VendorDocumentType.REPRESENTATIVE_ID],
  COOPERATIVE: [VendorDocumentType.BUSINESS_REGISTRATION, VendorDocumentType.TAX_REGISTRATION, VendorDocumentType.REPRESENTATIVE_ID],
  ENTERPRISE: [VendorDocumentType.BUSINESS_REGISTRATION, VendorDocumentType.TAX_REGISTRATION, VendorDocumentType.REPRESENTATIVE_ID],
};

@Injectable()
export class VendorOnboardingService {
  private readonly maxDocumentBytes: number;

  constructor(
    private readonly prisma: PrismaService,
    config: ConfigService,
    @Inject(FILE_STORAGE) private readonly storage: FileStorageService,
  ) {
    this.maxDocumentBytes = Number(config.get<string>('MAX_DOCUMENT_UPLOAD_MB') ?? '10') * 1024 * 1024;
  }

  async getProgress(userId: string) {
    const vendor = await this.getVendor(userId);
    const application = await this.currentApplication(vendor.id);
    if (!application) return { application: null, requiredDocuments: [], missingDocuments: [], nextActions: ['CREATE_DRAFT'] };
    const required = application.businessType ? requirements[application.businessType] : [];
    // Same rule as submit: rejected or expired documents do not count.
    const present = new Set(application.documents.filter((d) => this.usableDocument(d)).map((d) => d.documentType));
    const missing = required.filter((type) => !present.has(type));
    return {
      application: this.safeApplication(application),
      requiredDocuments: required,
      missingDocuments: missing,
      nextActions: editableStatuses.includes(application.status)
        ? ['UPDATE_DRAFT', 'UPLOAD_DOCUMENT', ...(missing.length ? [] : ['SUBMIT'])]
        : application.status === VendorApplicationStatus.PENDING_REVIEW ? ['WAIT_FOR_REVIEW'] : [],
    };
  }

  async upsert(userId: string, dto: UpsertVendorApplicationDto) {
    const vendor = await this.getVendor(userId);
    const current = await this.currentApplication(vendor.id);
    if (current && current.status !== VendorApplicationStatus.REJECTED && !editableStatuses.includes(current.status)) this.notEditable();
    const application = current && current.status !== VendorApplicationStatus.REJECTED
      ? await this.prisma.vendorApplication.update({ where: { id: current.id }, data: dto, include: { documents: true, reviews: true } })
      : await this.prisma.vendorApplication.create({ data: { vendorId: vendor.id, ...dto }, include: { documents: true, reviews: true } });
    return this.safeApplication(application);
  }

  async uploadDocument(userId: string, dto: UploadVendorDocumentDto, file?: Express.Multer.File) {
    if (!file?.buffer?.length || file.size > this.maxDocumentBytes) this.invalidUpload('Missing or oversized file');
    const detected = detectAllowedFile(file.buffer);
    if (!detected) this.invalidUpload('Only valid PDF, PNG, and JPEG files are accepted');
    if (!(await validateDetectedFileContent(file.buffer, detected))) this.invalidUpload('File contents are malformed');
    const vendor = await this.getVendor(userId);
    const application = await this.currentApplication(vendor.id);
    if (!application) this.applicationNotFound();
    if (!editableStatuses.includes(application.status)) this.notEditable();
    if (dto.expiresAt && new Date(dto.expiresAt) <= new Date()) this.invalidUpload('Document is already expired');

    const stored = await this.storage.savePrivateFile(`onboarding/${application.id}`, file.buffer, detected.extension);
    try {
      const document = await this.prisma.vendorDocument.create({
        data: {
          applicationId: application.id,
          documentType: dto.documentType,
          originalFileName: file.originalname.slice(0, 255),
          storageKey: stored.key,
          mimeType: detected.mimeType,
          sizeBytes: stored.sizeBytes,
          sha256Hash: sha256(file.buffer),
          ...(dto.issuedAt ? { issuedAt: new Date(dto.issuedAt) } : {}),
          ...(dto.expiresAt ? { expiresAt: new Date(dto.expiresAt) } : {}),
        },
      });
      return this.safeDocument(document);
    } catch (error) {
      await this.storage.deleteTemporaryFile(stored.key);
      throw error;
    }
  }

  async listDocuments(userId: string) {
    const vendor = await this.getVendor(userId);
    const application = await this.currentApplication(vendor.id);
    if (!application) return [];
    return application.documents.map((document) => this.safeDocument(document));
  }

  async downloadDocument(userId: string, documentId: string) {
    const document = await this.prisma.vendorDocument.findUnique({
      where: { id: documentId },
      include: { application: { include: { vendor: true } } },
    });
    if (!document || document.application.vendor.userId !== userId) this.applicationNotFound();
    return { data: await this.storage.readPrivateFile(document.storageKey), mimeType: document.mimeType, fileName: document.originalFileName };
  }

  async deleteDocument(userId: string, documentId: string) {
    const document = await this.prisma.vendorDocument.findUnique({ where: { id: documentId }, include: { application: { include: { vendor: true } } } });
    if (!document || document.application.vendor.userId !== userId) this.applicationNotFound();
    if (!editableStatuses.includes(document.application.status)) this.notEditable();
    await this.prisma.vendorDocument.delete({ where: { id: document.id } });
    await this.storage.deleteTemporaryFile(document.storageKey);
    return { message: 'Document removed' };
  }

  async submit(userId: string) {
    const vendor = await this.getVendor(userId);
    const application = await this.currentApplication(vendor.id);
    if (!application) this.applicationNotFound();
    if (!editableStatuses.includes(application.status)) {
      throw new AppException(ErrorCode.APPLICATION_ALREADY_SUBMITTED, 'Application cannot be submitted in its current state', HttpStatus.CONFLICT);
    }
    const errors = this.validateSubmission(application);
    if (errors.length) throw new AppException(ErrorCode.VALIDATION_ERROR, 'Application is incomplete', HttpStatus.UNPROCESSABLE_ENTITY, { errors });
    const now = new Date();
    const updated = await this.prisma.$transaction(async (tx) => {
      const transition = await tx.vendorApplication.updateMany({
        where: { id: application.id, status: { in: editableStatuses } },
        data: { status: VendorApplicationStatus.PENDING_REVIEW, submittedAt: now },
      });
      if (transition.count !== 1) throw new AppException(ErrorCode.CONFLICT, 'Application was concurrently submitted', HttpStatus.CONFLICT);
      await tx.vendorProfile.update({ where: { id: vendor.id }, data: { approvalStatus: VendorApprovalStatus.PENDING_REVIEW } });
      await tx.user.update({ where: { id: userId }, data: { accountStatus: AccountStatus.PENDING_REVIEW } });
      return tx.vendorApplication.findUniqueOrThrow({ where: { id: application.id }, include: { documents: true, reviews: true } });
    });
    return this.safeApplication(updated);
  }

  async history(userId: string) {
    const vendor = await this.getVendor(userId);
    const application = await this.currentApplication(vendor.id);
    if (!application) return [];
    return application.reviews.map(({ adminUserId: _admin, ...review }) => review);
  }

  requiredDocuments(type: VendorBusinessType): VendorDocumentType[] { return requirements[type]; }

  private validateSubmission(application: any): string[] {
    const fields = ['businessType', 'legalName', 'displayName', 'contactPhone', 'businessAddress', 'province', 'district', 'representativeName'];
    const errors = fields.filter((field) => !application[field]).map((field) => `MISSING_FIELD:${field}`);
    if (application.businessType && application.businessType !== VendorBusinessType.INDIVIDUAL_PRODUCER) {
      if (!application.registrationNumber) errors.push('MISSING_FIELD:registrationNumber');
      if (!application.taxCode) errors.push('MISSING_FIELD:taxCode');
    }
    if (application.businessType) {
      const valid = new Set(application.documents.filter((d: any) => this.usableDocument(d)).map((d: any) => d.documentType));
      for (const type of requirements[application.businessType as VendorBusinessType]) if (!valid.has(type)) errors.push(`REQUIRED_DOCUMENT_MISSING:${type}`);
    }
    return errors;
  }

  private usableDocument(document: { verificationStatus: DocumentVerificationStatus; expiresAt: Date | null }): boolean {
    return document.verificationStatus !== DocumentVerificationStatus.REJECTED && (!document.expiresAt || document.expiresAt > new Date());
  }

  private async getVendor(userId: string) {
    const vendor = await this.prisma.vendorProfile.findUnique({ where: { userId } });
    if (!vendor) this.applicationNotFound();
    return vendor;
  }

  private currentApplication(vendorId: string) {
    return this.prisma.vendorApplication.findFirst({ where: { vendorId }, orderBy: { createdAt: 'desc' }, include: { documents: true, reviews: { orderBy: { createdAt: 'asc' } } } });
  }

  private safeApplication(application: any) { return { ...application, documents: application.documents.map((d: any) => this.safeDocument(d)) }; }
  private safeDocument({ storageKey: _storageKey, ...document }: any) { return document; }
  private applicationNotFound(): never { throw new AppException(ErrorCode.VENDOR_APPLICATION_NOT_FOUND, 'Vendor application not found', HttpStatus.NOT_FOUND); }
  private notEditable(): never { throw new AppException(ErrorCode.APPLICATION_NOT_EDITABLE, 'Application is not editable', HttpStatus.CONFLICT); }
  private invalidUpload(message: string): never { throw new AppException(ErrorCode.DOCUMENT_UPLOAD_INVALID, message, HttpStatus.BAD_REQUEST); }
}
