import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as argon2 from 'argon2';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AccountStatus, BuyerType, UserRole } from '../../generated/prisma/enums.js';
import type { PrismaService } from '../../database/prisma.service.js';
import { AppException } from '../../common/errors/app.exception.js';
import { AuthService } from './auth.service.js';

const baseUser = {
  id: '793a3365-9a33-4c4a-91af-3a1d94692420',
  email: 'buyer@example.com',
  passwordHash: '',
  fullName: 'Buyer One',
  phone: null,
  role: UserRole.BUYER,
  accountStatus: AccountStatus.ACTIVE,
  createdAt: new Date(),
  updatedAt: new Date(),
};

describe('AuthService', () => {
  let service: AuthService;
  let database: any;

  beforeEach(() => {
    database = {
      user: {
        findUnique: vi.fn(),
        create: vi.fn(),
      },
      refreshSession: {
        create: vi.fn().mockResolvedValue({}),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };
    database.$transaction = vi.fn(async (callback: (transaction: typeof database) => unknown) =>
      callback(database),
    );
    const config = new ConfigService({
      JWT_ACCESS_SECRET: 'a'.repeat(32),
      JWT_REFRESH_SECRET: 'b'.repeat(32),
      JWT_ACCESS_TTL_SECONDS: '900',
      JWT_REFRESH_TTL_SECONDS: '604800',
    });
    service = new AuthService(database as PrismaService, new JwtService(), config);
  });

  it('registers a Buyer as ACTIVE with a BuyerProfile', async () => {
    database.user.findUnique.mockResolvedValue(null);
    database.user.create.mockImplementation(async ({ data }: any) => ({ ...baseUser, ...data }));

    const result = await service.register({
      role: UserRole.BUYER,
      email: 'BUYER@example.com ',
      password: 'DemoPass123!',
      fullName: 'Buyer One',
      buyerType: BuyerType.INDIVIDUAL,
    });

    expect(result.email).toBe('buyer@example.com');
    expect(result.accountStatus).toBe(AccountStatus.ACTIVE);
    expect(database.user.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          buyerProfile: { create: { buyerType: BuyerType.INDIVIDUAL } },
        }),
      }),
    );
    expect(result).not.toHaveProperty('passwordHash');
  });

  it('registers a Vendor as ONBOARDING_REQUIRED', async () => {
    database.user.findUnique.mockResolvedValue(null);
    database.user.create.mockImplementation(async ({ data }: any) => ({
      ...baseUser,
      ...data,
      role: UserRole.VENDOR,
    }));

    const result = await service.register({
      role: UserRole.VENDOR,
      email: 'vendor@example.com',
      password: 'DemoPass123!',
      fullName: 'Vendor One',
    });

    expect(result.accountStatus).toBe(AccountStatus.ONBOARDING_REQUIRED);
    expect(database.user.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ vendorProfile: { create: {} } }) }),
    );
  });

  it('rejects public Admin registration in the service layer', async () => {
    await expect(
      service.register({
        role: UserRole.ADMIN,
        email: 'admin@example.com',
        password: 'DemoPass123!',
        fullName: 'Admin',
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  it('rejects a duplicate email', async () => {
    database.user.findUnique.mockResolvedValue({ id: baseUser.id });
    await expect(
      service.register({
        role: UserRole.BUYER,
        email: baseUser.email,
        password: 'DemoPass123!',
        fullName: 'Buyer One',
        buyerType: BuyerType.INDIVIDUAL,
      }),
    ).rejects.toMatchObject({ code: 'EMAIL_ALREADY_EXISTS', status: 409 });
  });

  it('logs in with a valid password and persists only a token hash', async () => {
    const passwordHash = await argon2.hash('DemoPass123!');
    database.user.findUnique.mockResolvedValue({ ...baseUser, passwordHash });

    const result = await service.login({ email: baseUser.email, password: 'DemoPass123!' });

    expect(result.accessToken).toBeTruthy();
    expect(result.refreshToken).toBeTruthy();
    expect(database.refreshSession.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ tokenHash: expect.stringMatching(/^[a-f0-9]{64}$/) }),
    });
    expect(database.refreshSession.create.mock.calls[0][0].data.tokenHash).not.toBe(
      result.refreshToken,
    );
  });

  it('rejects an invalid password', async () => {
    const passwordHash = await argon2.hash('DemoPass123!');
    database.user.findUnique.mockResolvedValue({ ...baseUser, passwordHash });

    await expect(
      service.login({ email: baseUser.email, password: 'WrongPassword!' }),
    ).rejects.toMatchObject({ code: 'INVALID_CREDENTIALS', status: 401 });
  });

  it('rejects login for a suspended account', async () => {
    const passwordHash = await argon2.hash('DemoPass123!');
    database.user.findUnique.mockResolvedValue({
      ...baseUser,
      passwordHash,
      accountStatus: AccountStatus.SUSPENDED,
    });
    await expect(
      service.login({ email: baseUser.email, password: 'DemoPass123!' }),
    ).rejects.toMatchObject({ code: 'ACCOUNT_SUSPENDED', status: 403 });
  });

  it('rotates a refresh token and rejects reuse', async () => {
    const passwordHash = await argon2.hash('DemoPass123!');
    database.user.findUnique.mockResolvedValue({ ...baseUser, passwordHash });
    const login = await service.login({ email: baseUser.email, password: 'DemoPass123!' });
    database.refreshSession.create.mockClear();

    const rotated = await service.refresh({ refreshToken: login.refreshToken });
    expect(rotated.refreshToken).not.toBe(login.refreshToken);
    expect(database.refreshSession.updateMany).toHaveBeenCalledOnce();

    database.refreshSession.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(service.refresh({ refreshToken: login.refreshToken })).rejects.toMatchObject({
      code: 'INVALID_REFRESH_TOKEN',
      status: 401,
    });
  });

  it('revokes the refresh session on logout', async () => {
    await service.logout({
      id: baseUser.id,
      sessionId: '507198f8-15de-47e7-b3e6-369a24dd5352',
      email: baseUser.email,
      fullName: baseUser.fullName,
      phone: null,
      role: baseUser.role,
      accountStatus: baseUser.accountStatus,
    });
    expect(database.refreshSession.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: '507198f8-15de-47e7-b3e6-369a24dd5352' }),
      data: { revokedAt: expect.any(Date) },
    });
  });

  it('uses structured application errors', async () => {
    database.user.findUnique.mockResolvedValue(null);
    try {
      await service.login({ email: baseUser.email, password: 'anything' });
      throw new Error('Expected login to fail');
    } catch (error) {
      expect(error).toBeInstanceOf(AppException);
    }
  });
});
