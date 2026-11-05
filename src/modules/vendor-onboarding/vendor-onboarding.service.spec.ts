import { ConfigService } from '@nestjs/config';
import { describe, expect, it, vi } from 'vitest';
import { VendorApplicationStatus, VendorBusinessType, VendorDocumentType } from '../../generated/prisma/enums.js';
import type { PrismaService } from '../../database/prisma.service.js';
import type { FileStorageService } from '../../storage/file-storage.service.js';
import { VendorOnboardingService } from './vendor-onboarding.service.js';

const vendor = { id: 'vendor-profile', userId: 'vendor-user' };
const draft = { id: 'application', vendorId: vendor.id, status: VendorApplicationStatus.DRAFT, businessType: VendorBusinessType.INDIVIDUAL_PRODUCER, documents: [], reviews: [] };

const setup = (application: any = draft) => {
  const tx: any = {
    vendorApplication: { updateMany: vi.fn().mockResolvedValue({ count: 1 }), findUniqueOrThrow: vi.fn().mockResolvedValue({ ...application, status: VendorApplicationStatus.PENDING_REVIEW }) },
    vendorProfile: { update: vi.fn() }, user: { update: vi.fn() },
  };
  const db: any = {
    vendorProfile: { findUnique: vi.fn().mockResolvedValue(vendor) },
    vendorApplication: { findFirst: vi.fn().mockResolvedValue(application), create: vi.fn(), update: vi.fn() },
    vendorDocument: { create: vi.fn() },
    $transaction: vi.fn(async (callback: any) => callback(tx)),
  };
  const storage: FileStorageService = { savePrivateFile: vi.fn(), readPrivateFile: vi.fn(), deleteTemporaryFile: vi.fn(), getFileMetadata: vi.fn() } as any;
  return { service: new VendorOnboardingService(db as PrismaService, new ConfigService({ MAX_DOCUMENT_UPLOAD_MB: '10' }), storage), db, tx, storage };
};

describe('VendorOnboardingService', () => {
  it('creates a draft for a Vendor without an application', async () => {
    const { service, db } = setup(null);
    db.vendorApplication.create.mockResolvedValue({ ...draft, legalName: 'Farm', documents: [], reviews: [] });
    const result = await service.upsert(vendor.userId, { legalName: 'Farm' });
    expect(result.legalName).toBe('Farm');
  });

  it('updates an existing DRAFT application', async () => {
    const { service, db } = setup();
    db.vendorApplication.update.mockResolvedValue({ ...draft, displayName: 'New name' });
    await service.upsert(vendor.userId, { displayName: 'New name' });
    expect(db.vendorApplication.update).toHaveBeenCalledOnce();
  });

  it('creates a new application after a rejected application', async () => {
    const { service, db } = setup({ ...draft, status: VendorApplicationStatus.REJECTED });
    db.vendorApplication.create.mockResolvedValue({ ...draft, id: 'new-app' });
    const result = await service.upsert(vendor.userId, { legalName: 'Retry' });
    expect(result.id).toBe('new-app');
  });

  it('prevents edits while PENDING_REVIEW', async () => {
    const { service } = setup({ ...draft, status: VendorApplicationStatus.PENDING_REVIEW });
    await expect(service.upsert(vendor.userId, { displayName: 'Tamper' })).rejects.toMatchObject({ code: 'APPLICATION_NOT_EDITABLE' });
  });

  it('blocks submission with missing information and documents', async () => {
    const { service } = setup();
    await expect(service.submit(vendor.userId)).rejects.toMatchObject({ code: 'VALIDATION_ERROR', status: 422 });
  });

  it('submits a complete application atomically', async () => {
    const complete = { ...draft, legalName: 'Farm', displayName: 'Farm', contactPhone: '+84901234567', businessAddress: 'Da Lat', province: 'Lam Dong', district: 'Da Lat', representativeName: 'Owner', documents: [
      { documentType: VendorDocumentType.REPRESENTATIVE_ID, verificationStatus: 'UPLOADED', expiresAt: null },
      { documentType: VendorDocumentType.FARM_OR_PRODUCER_EVIDENCE, verificationStatus: 'UPLOADED', expiresAt: null },
    ] };
    const { service, tx } = setup(complete);
    await service.submit(vendor.userId);
    expect(tx.vendorApplication.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ status: { in: [VendorApplicationStatus.DRAFT, VendorApplicationStatus.NEEDS_INFORMATION] } }) }));
  });

  it('rejects malformed uploaded files before storage', async () => {
    const { service, storage } = setup();
    const file = { buffer: Buffer.from('not-a-real-pdf'), size: 14, originalname: 'fake.pdf' } as Express.Multer.File;
    await expect(service.uploadDocument(vendor.userId, { documentType: VendorDocumentType.OTHER }, file)).rejects.toMatchObject({ code: 'DOCUMENT_UPLOAD_INVALID' });
    expect(storage.savePrivateFile).not.toHaveBeenCalled();
  });
});
