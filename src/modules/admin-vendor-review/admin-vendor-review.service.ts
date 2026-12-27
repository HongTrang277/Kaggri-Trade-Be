import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import {
  AccountStatus,
  ApplicationDecision,
  VendorApplicationStatus,
  VendorApprovalStatus,
} from '../../generated/prisma/enums.js';
import { AppException } from '../../common/errors/app.exception.js';
import { ErrorCode } from '../../common/errors/error-code.js';
import { PrismaService } from '../../database/prisma.service.js';
import { FILE_STORAGE, type FileStorageService } from '../../storage/file-storage.service.js';
import { AgreementService } from '../agreements/agreement.service.js';
import type { ApplicationDecisionDto } from './dto/application-decision.dto.js';
import type { ReviewQueryDto } from './dto/review-query.dto.js';

@Injectable()
export class AdminVendorReviewService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly agreements: AgreementService,
    @Inject(FILE_STORAGE) private readonly storage: FileStorageService,
  ) {}

  async list(query: ReviewQueryDto) {
    const where: any = {
      ...(query.status ? { status: query.status } : {}),
      ...(query.search ? { OR: [{ legalName: { contains: query.search, mode: 'insensitive' } }, { displayName: { contains: query.search, mode: 'insensitive' } }, { vendor: { user: { email: { contains: query.search, mode: 'insensitive' } } } }] } : {}),
      ...(query.submittedFrom || query.submittedTo ? { submittedAt: { ...(query.submittedFrom ? { gte: new Date(query.submittedFrom) } : {}), ...(query.submittedTo ? { lte: new Date(query.submittedTo) } : {}) } } : {}),
    };
    const [items, total] = await this.prisma.$transaction([
      this.prisma.vendorApplication.findMany({
        where, skip: (query.page - 1) * query.limit, take: query.limit,
        // Drafts have no submittedAt; keep them below the applications waiting for a decision.
        orderBy: [{ submittedAt: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }],
        include: {
          vendor: { select: { user: { select: { email: true, fullName: true } } } },
          _count: { select: { documents: true, reviews: true } },
          // Enough for the review list to show and download the documents; storage keys stay private.
          documents: { select: { id: true, documentType: true, originalFileName: true, mimeType: true, sizeBytes: true, verificationStatus: true, expiresAt: true }, orderBy: { uploadedAt: 'asc' } },
          reviews: { select: { decision: true, reason: true, createdAt: true, adminUser: { select: { fullName: true } } }, orderBy: { createdAt: 'desc' }, take: 1 },
        },
      }),
      this.prisma.vendorApplication.count({ where }),
    ]);
    return { items, pagination: { page: query.page, limit: query.limit, total, pages: Math.ceil(total / query.limit) } };
  }

  async detail(applicationId: string) {
    const application = await this.prisma.vendorApplication.findUnique({ where: { id: applicationId }, include: { vendor: { include: { user: { select: { id: true, email: true, fullName: true, accountStatus: true } } } }, documents: true, reviews: { orderBy: { createdAt: 'asc' } }, agreement: { select: { id: true, agreementNumber: true, status: true } } } });
    if (!application) this.notFound();
    return { ...application, documents: application.documents.map(({ storageKey: _key, ...d }) => d) };
  }

  async downloadDocument(applicationId: string, documentId: string) {
    const document = await this.prisma.vendorDocument.findFirst({ where: { id: documentId, applicationId } });
    if (!document) this.notFound();
    return { data: await this.storage.readPrivateFile(document.storageKey), mimeType: document.mimeType, fileName: document.originalFileName };
  }

  async decide(applicationId: string, adminUserId: string, dto: ApplicationDecisionDto) {
    if (dto.decision !== ApplicationDecision.APPROVE && !dto.reason?.trim()) {
      throw new AppException(ErrorCode.VALIDATION_ERROR, 'A reason is required for this decision', HttpStatus.BAD_REQUEST, { field: 'reason' });
    }
    const application = await this.prisma.vendorApplication.findUnique({ where: { id: applicationId }, include: { vendor: { select: { userId: true } } } });
    if (!application) this.notFound();
    if (application.status === VendorApplicationStatus.APPROVED && dto.decision === ApplicationDecision.APPROVE) {
      if (application.displayName) await this.prisma.vendorProfile.update({ where: { id: application.vendorId }, data: { displayName: application.displayName } });
      const agreement = await this.agreements.ensureAgreement(application.id, adminUserId);
      return { application, agreement, idempotent: true };
    }
    if (application.status !== VendorApplicationStatus.PENDING_REVIEW) {
      throw new AppException(ErrorCode.INVALID_APPLICATION_TRANSITION, 'Only pending applications can be decided', HttpStatus.CONFLICT);
    }
    const target = dto.decision === ApplicationDecision.APPROVE ? VendorApplicationStatus.APPROVED : dto.decision === ApplicationDecision.REQUEST_INFORMATION ? VendorApplicationStatus.NEEDS_INFORMATION : VendorApplicationStatus.REJECTED;
    const now = new Date();
    const updated = await this.prisma.$transaction(async (tx) => {
      const transition = await tx.vendorApplication.updateMany({
        where: { id: application.id, status: VendorApplicationStatus.PENDING_REVIEW },
        data: { status: target, ...(target === VendorApplicationStatus.APPROVED ? { approvedAt: now } : {}), ...(target === VendorApplicationStatus.REJECTED ? { rejectedAt: now } : {}) },
      });
      if (transition.count !== 1) throw new AppException(ErrorCode.CONFLICT, 'Application was concurrently reviewed', HttpStatus.CONFLICT);
      await tx.vendorApplicationReview.create({ data: { applicationId, adminUserId, decision: dto.decision, previousStatus: application.status, newStatus: target, ...(dto.reason ? { reason: dto.reason.trim() } : {}), requestedDocumentTypes: dto.requestedDocumentTypes ?? [] } });
      await tx.vendorProfile.update({ where: { id: application.vendorId }, data: { approvalStatus: target === VendorApplicationStatus.APPROVED ? VendorApprovalStatus.APPROVED : target === VendorApplicationStatus.REJECTED ? VendorApprovalStatus.REJECTED : VendorApprovalStatus.NOT_SUBMITTED, ...(target === VendorApplicationStatus.APPROVED && application.displayName ? { displayName: application.displayName } : {}) } });
      await tx.user.updateMany({ where: { id: application.vendor.userId, accountStatus: { not: AccountStatus.SUSPENDED } }, data: { accountStatus: target === VendorApplicationStatus.APPROVED ? AccountStatus.ACTIVE : AccountStatus.ONBOARDING_REQUIRED } });
      return tx.vendorApplication.findUniqueOrThrow({ where: { id: application.id } });
    });
    const agreement = target === VendorApplicationStatus.APPROVED ? await this.agreements.ensureAgreement(application.id, adminUserId) : null;
    return { application: updated, agreement };
  }

  private notFound(): never { throw new AppException(ErrorCode.VENDOR_APPLICATION_NOT_FOUND, 'Vendor application not found', HttpStatus.NOT_FOUND); }
}
