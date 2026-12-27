import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import {
  BuyerKycStatus,
  BuyerType,
  UserRole,
} from '../../generated/prisma/enums.js';
import { PrismaService } from '../../database/prisma.service.js';
import { AppException } from '../../common/errors/app.exception.js';
import { ErrorCode } from '../../common/errors/error-code.js';
import {
  FILE_STORAGE,
  type FileStorageService,
} from '../../storage/file-storage.service.js';
import {
  detectAllowedFile,
  sha256,
  validateDetectedFileContent,
} from '../../storage/file-validation.js';
import type { UploadBuyerDocumentDto } from './dto/buyer-document.dto.js';
import type { UpdateProfileDto } from './dto/update-profile.dto.js';

const buyerDocumentSelect = {
  id: true,
  documentType: true,
  originalFileName: true,
  mimeType: true,
  sizeBytes: true,
  verificationStatus: true,
  issuedAt: true,
  expiresAt: true,
  uploadedAt: true,
} as const;

const profileSelect = {
  id: true,
  email: true,
  fullName: true,
  phone: true,
  role: true,
  accountStatus: true,
  createdAt: true,
  updatedAt: true,
  buyerProfile: {
    select: {
      id: true,
      buyerType: true,
      businessType: true,
      companyName: true,
      taxCode: true,
      registrationNumber: true,
      headquartersAddress: true,
      province: true,
      district: true,
      representativePosition: true,
      invoiceEmail: true,
      invoiceAddress: true,
      bankName: true,
      bankAccountNumber: true,
      bankAccountHolder: true,
      kycStatus: true,
      createdAt: true,
      updatedAt: true,
      documents: {
        select: buyerDocumentSelect,
        orderBy: { uploadedAt: 'desc' as const },
      },
    },
  },
  vendorProfile: {
    select: {
      id: true,
      displayName: true,
      approvalStatus: true,
      createdAt: true,
      updatedAt: true,
    },
  },
} as const;

@Injectable()
export class UsersService {
  private readonly maxDocumentBytes = 10 * 1024 * 1024;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(FILE_STORAGE) private readonly storage?: FileStorageService,
  ) {}

  async getMyProfile(userId: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: profileSelect });
    if (!user) {
      throw new AppException(ErrorCode.RESOURCE_NOT_FOUND, 'User not found', HttpStatus.NOT_FOUND);
    }
    return user;
  }

  async updateMyProfile(userId: string, dto: UpdateProfileDto) {
    const current = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        role: true,
        buyerProfile: { select: { id: true, buyerType: true, kycStatus: true } },
      },
    });
    if (!current) {
      throw new AppException(ErrorCode.RESOURCE_NOT_FOUND, 'User not found', HttpStatus.NOT_FOUND);
    }

    const updatesBusinessIdentity =
      dto.companyName !== undefined ||
      dto.taxCode !== undefined ||
      dto.businessType !== undefined ||
      dto.registrationNumber !== undefined ||
      dto.representativePosition !== undefined;

    if (
      updatesBusinessIdentity &&
      (current.role !== UserRole.BUYER || current.buyerProfile?.buyerType !== BuyerType.BUSINESS)
    ) {
      throw new AppException(
        ErrorCode.FORBIDDEN,
        'Company name and tax code can only be updated by business Buyers',
        HttpStatus.FORBIDDEN,
      );
    }

    if (
      current.buyerProfile?.kycStatus === BuyerKycStatus.VERIFIED &&
      (dto.companyName !== undefined || dto.taxCode !== undefined || dto.registrationNumber !== undefined)
    ) {
      throw new AppException(
        ErrorCode.FORBIDDEN,
        'Legal identity fields are locked after verification',
        HttpStatus.FORBIDDEN,
      );
    }

    const updatesBuyerProfile =
      updatesBusinessIdentity ||
      dto.headquartersAddress !== undefined ||
      dto.province !== undefined ||
      dto.district !== undefined ||
      dto.invoiceEmail !== undefined ||
      dto.invoiceAddress !== undefined ||
      dto.bankName !== undefined ||
      dto.bankAccountNumber !== undefined ||
      dto.bankAccountHolder !== undefined;

    if (updatesBuyerProfile && (current.role !== UserRole.BUYER || !current.buyerProfile)) {
      throw new AppException(
        ErrorCode.FORBIDDEN,
        'Buyer profile fields can only be updated by Buyers',
        HttpStatus.FORBIDDEN,
      );
    }

    await this.prisma.$transaction(async (transaction) => {
      if (dto.fullName !== undefined || dto.phone !== undefined) {
        await transaction.user.update({
          where: { id: userId },
          data: {
            ...(dto.fullName !== undefined ? { fullName: dto.fullName } : {}),
            ...(dto.phone !== undefined ? { phone: dto.phone } : {}),
          },
        });
      }
      if (updatesBuyerProfile) {
        await transaction.buyerProfile.update({
          where: { userId },
          data: {
            ...(dto.businessType !== undefined ? { businessType: dto.businessType } : {}),
            ...(dto.companyName !== undefined ? { companyName: dto.companyName } : {}),
            ...(dto.taxCode !== undefined ? { taxCode: dto.taxCode } : {}),
            ...(dto.registrationNumber !== undefined ? { registrationNumber: dto.registrationNumber } : {}),
            ...(dto.headquartersAddress !== undefined ? { headquartersAddress: dto.headquartersAddress } : {}),
            ...(dto.province !== undefined ? { province: dto.province } : {}),
            ...(dto.district !== undefined ? { district: dto.district } : {}),
            ...(dto.representativePosition !== undefined ? { representativePosition: dto.representativePosition } : {}),
            ...(dto.invoiceEmail !== undefined ? { invoiceEmail: dto.invoiceEmail } : {}),
            ...(dto.invoiceAddress !== undefined ? { invoiceAddress: dto.invoiceAddress } : {}),
            ...(dto.bankName !== undefined ? { bankName: dto.bankName } : {}),
            ...(dto.bankAccountNumber !== undefined ? { bankAccountNumber: dto.bankAccountNumber } : {}),
            ...(dto.bankAccountHolder !== undefined ? { bankAccountHolder: dto.bankAccountHolder } : {}),
          },
        });
      }
    });

    return this.getMyProfile(userId);
  }

  async listBuyerDocuments(userId: string) {
    const profile = await this.requireBuyerProfile(userId);
    return this.prisma.buyerDocument.findMany({
      where: { buyerProfileId: profile.id },
      select: buyerDocumentSelect,
      orderBy: { uploadedAt: 'desc' },
    });
  }

  async uploadBuyerDocument(
    userId: string,
    dto: UploadBuyerDocumentDto,
    file?: Express.Multer.File,
  ) {
    const storage = this.requireStorage();
    if (!file?.buffer?.length || file.size > this.maxDocumentBytes) {
      throw new AppException(ErrorCode.VALIDATION_ERROR, 'Missing or oversized file (max 10MB)', HttpStatus.BAD_REQUEST);
    }
    const detected = detectAllowedFile(file.buffer);
    if (!detected) {
      throw new AppException(ErrorCode.VALIDATION_ERROR, 'Only valid PDF, PNG, and JPEG files are accepted', HttpStatus.BAD_REQUEST);
    }
    if (!(await validateDetectedFileContent(file.buffer, detected))) {
      throw new AppException(ErrorCode.VALIDATION_ERROR, 'File contents are malformed', HttpStatus.BAD_REQUEST);
    }
    if (dto.expiresAt && new Date(dto.expiresAt) <= new Date()) {
      throw new AppException(ErrorCode.VALIDATION_ERROR, 'Document is already expired', HttpStatus.BAD_REQUEST);
    }

    const profile = await this.requireBuyerProfile(userId);
    const stored = await storage.savePrivateFile(`buyer-kyc/${profile.id}`, file.buffer, detected.extension);

    try {
      return await this.prisma.buyerDocument.create({
        data: {
          buyerProfileId: profile.id,
          documentType: dto.documentType,
          originalFileName: file.originalname.slice(0, 255),
          storageKey: stored.key,
          mimeType: detected.mimeType,
          sizeBytes: stored.sizeBytes,
          sha256Hash: sha256(file.buffer),
          ...(dto.issuedAt ? { issuedAt: new Date(dto.issuedAt) } : {}),
          ...(dto.expiresAt ? { expiresAt: new Date(dto.expiresAt) } : {}),
        },
        select: buyerDocumentSelect,
      });
    } catch (error) {
      await storage.deleteTemporaryFile(stored.key);
      throw error;
    }
  }

  async downloadBuyerDocument(userId: string, documentId: string) {
    const storage = this.requireStorage();
    const document = await this.prisma.buyerDocument.findUnique({
      where: { id: documentId },
      include: { buyerProfile: { select: { userId: true } } },
    });
    if (!document || document.buyerProfile.userId !== userId) {
      throw new AppException(ErrorCode.RESOURCE_NOT_FOUND, 'Document not found', HttpStatus.NOT_FOUND);
    }
    return {
      data: await storage.readPrivateFile(document.storageKey),
      mimeType: document.mimeType,
      fileName: document.originalFileName,
    };
  }

  async deleteBuyerDocument(userId: string, documentId: string) {
    const storage = this.requireStorage();
    const document = await this.prisma.buyerDocument.findUnique({
      where: { id: documentId },
      include: { buyerProfile: { select: { userId: true, kycStatus: true } } },
    });
    if (!document || document.buyerProfile.userId !== userId) {
      throw new AppException(ErrorCode.RESOURCE_NOT_FOUND, 'Document not found', HttpStatus.NOT_FOUND);
    }
    if (document.buyerProfile.kycStatus === BuyerKycStatus.VERIFIED) {
      throw new AppException(
        ErrorCode.FORBIDDEN,
        'Cannot delete verified KYC documents',
        HttpStatus.FORBIDDEN,
      );
    }
    await this.prisma.buyerDocument.delete({ where: { id: document.id } });
    await storage.deleteTemporaryFile(document.storageKey);
    return { message: 'Document removed' };
  }

  async submitBuyerKyc(userId: string) {
    const profile = await this.prisma.buyerProfile.findUnique({
      where: { userId },
      include: { documents: { select: { id: true } } },
    });
    if (!profile) {
      throw new AppException(ErrorCode.FORBIDDEN, 'Only Buyers can submit KYC', HttpStatus.FORBIDDEN);
    }
    if (profile.kycStatus === BuyerKycStatus.VERIFIED) {
      throw new AppException(ErrorCode.APPLICATION_ALREADY_SUBMITTED, 'Buyer KYC is already verified', HttpStatus.CONFLICT);
    }
    if (profile.documents.length === 0) {
      throw new AppException(
        ErrorCode.VALIDATION_ERROR,
        'Please upload at least one legal document before submitting for verification',
        HttpStatus.BAD_REQUEST,
      );
    }
    if (profile.buyerType === BuyerType.BUSINESS && (!profile.companyName || !profile.taxCode)) {
      throw new AppException(
        ErrorCode.VALIDATION_ERROR,
        'Company name and tax code are required before submitting business KYC',
        HttpStatus.BAD_REQUEST,
      );
    }

    await this.prisma.buyerProfile.update({
      where: { id: profile.id },
      data: { kycStatus: BuyerKycStatus.PENDING_REVIEW },
    });
    return this.getMyProfile(userId);
  }

  private async requireBuyerProfile(userId: string) {
    const profile = await this.prisma.buyerProfile.findUnique({
      where: { userId },
      select: { id: true, buyerType: true, kycStatus: true },
    });
    if (!profile) {
      throw new AppException(ErrorCode.FORBIDDEN, 'Only Buyers can manage buyer KYC documents', HttpStatus.FORBIDDEN);
    }
    return profile;
  }

  private requireStorage(): FileStorageService {
    if (!this.storage) {
      throw new AppException(
        ErrorCode.INTERNAL_SERVER_ERROR,
        'File storage service is unavailable',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
    return this.storage;
  }
}
