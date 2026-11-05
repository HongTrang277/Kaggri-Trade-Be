import { describe, expect, it, vi } from 'vitest';
import { AccountStatus } from '../../generated/prisma/enums.js';
import type { PrismaService } from '../../database/prisma.service.js';
import { VendorEligibilityService } from './vendor-eligibility.service.js';

const serviceWith = (value: any) => new VendorEligibilityService({ vendorProfile: { findUnique: vi.fn().mockResolvedValue(value) } } as unknown as PrismaService);

describe('VendorEligibilityService', () => {
  it('denies a newly registered Vendor', async () => {
    const result = await serviceWith({ user: { accountStatus: AccountStatus.ONBOARDING_REQUIRED }, applications: [], agreements: [] }).getEligibility('vendor');
    expect(result.eligible).toBe(false);
    expect(result.reasons).toContain('APPLICATION_NOT_APPROVED');
  });
  it('does not grant eligibility from approval alone', async () => {
    const result = await serviceWith({ user: { accountStatus: AccountStatus.ACTIVE }, applications: [{ id: 'a' }], agreements: [] }).getEligibility('vendor');
    expect(result.eligible).toBe(false);
    expect(result.reasons).toContain('AGREEMENT_NOT_SIGNED_OR_ACTIVE');
  });
  it('grants eligibility after approval and an active signed agreement', async () => {
    const result = await serviceWith({ user: { accountStatus: AccountStatus.ACTIVE }, applications: [{ id: 'a' }], agreements: [{ id: 'g' }] }).getEligibility('vendor');
    expect(result.eligible).toBe(true);
  });
  it('suspension removes eligibility', async () => {
    const result = await serviceWith({ user: { accountStatus: AccountStatus.SUSPENDED }, applications: [{ id: 'a' }], agreements: [{ id: 'g' }] }).getEligibility('vendor');
    expect(result.eligible).toBe(false);
    await expect(serviceWith({ user: { accountStatus: AccountStatus.SUSPENDED }, applications: [{ id: 'a' }], agreements: [{ id: 'g' }] }).assertCanSell('vendor')).rejects.toMatchObject({ code: 'VENDOR_NOT_ELIGIBLE' });
  });
});
