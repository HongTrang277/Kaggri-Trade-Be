import { describe, expect, it, vi } from 'vitest';
import { ApplicationDecision, VendorApplicationStatus } from '../../generated/prisma/enums.js';
import type { PrismaService } from '../../database/prisma.service.js';
import type { FileStorageService } from '../../storage/file-storage.service.js';
import type { AgreementService } from '../agreements/agreement.service.js';
import { AdminVendorReviewService } from './admin-vendor-review.service.js';

const pending = { id: 'app', vendorId: 'vendor', status: VendorApplicationStatus.PENDING_REVIEW, vendor: { userId: 'vendor-user' } };

const setup = (application: any = pending) => {
  const tx: any = {
    vendorApplication: { updateMany: vi.fn().mockResolvedValue({ count: 1 }), findUniqueOrThrow: vi.fn().mockResolvedValue(application) },
    vendorApplicationReview: { create: vi.fn() }, vendorProfile: { update: vi.fn() }, user: { updateMany: vi.fn() },
  };
  const db: any = { vendorApplication: { findUnique: vi.fn().mockResolvedValue(application) }, $transaction: vi.fn(async (callback: any) => callback(tx)) };
  const agreements = { ensureAgreement: vi.fn().mockResolvedValue({ id: 'agreement' }) } as unknown as AgreementService;
  const storage = {} as FileStorageService;
  return { service: new AdminVendorReviewService(db as PrismaService, agreements, storage), db, tx, agreements };
};

describe('AdminVendorReviewService', () => {
  it('copies only the approved application display name to the public vendor profile', async () => {
    const { service, tx } = setup({ ...pending, displayName: '[DEMO] Approved Farm' });
    await service.decide('app', 'admin', { decision: ApplicationDecision.APPROVE });
    expect(tx.vendorProfile.update).toHaveBeenCalledWith({ where: { id: 'vendor' }, data: { approvalStatus: 'APPROVED', displayName: '[DEMO] Approved Farm' } });
  });
  it('never reactivates suspended accounts when approving an application', async () => {
    const { service, tx } = setup();
    await service.decide('app', 'admin', { decision: ApplicationDecision.APPROVE });
    expect(tx.user.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'vendor-user', accountStatus: { not: 'SUSPENDED' } } }));
  });
  it('requires a reason when requesting information', async () => {
    const { service } = setup();
    await expect(service.decide('app', 'admin', { decision: ApplicationDecision.REQUEST_INFORMATION })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });
  it('requires a reason when rejecting', async () => {
    const { service } = setup();
    await expect(service.decide('app', 'admin', { decision: ApplicationDecision.REJECT })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });
  it('records an immutable review and requests information', async () => {
    const { service, tx } = setup();
    await service.decide('app', 'admin', { decision: ApplicationDecision.REQUEST_INFORMATION, reason: 'Clearer ID required' });
    expect(tx.vendorApplicationReview.create).toHaveBeenCalledWith({ data: expect.objectContaining({ previousStatus: VendorApplicationStatus.PENDING_REVIEW, newStatus: VendorApplicationStatus.NEEDS_INFORMATION }) });
  });
  it('approves atomically and creates one agreement', async () => {
    const { service, agreements } = setup();
    const result = await service.decide('app', 'admin', { decision: ApplicationDecision.APPROVE });
    expect(agreements.ensureAgreement).toHaveBeenCalledWith('app', 'admin');
    expect(result.agreement).toMatchObject({ id: 'agreement' });
  });
  it('rejects invalid lifecycle transitions', async () => {
    const { service } = setup({ ...pending, status: VendorApplicationStatus.DRAFT });
    await expect(service.decide('app', 'admin', { decision: ApplicationDecision.APPROVE })).rejects.toMatchObject({ code: 'INVALID_APPLICATION_TRANSITION' });
  });
});
