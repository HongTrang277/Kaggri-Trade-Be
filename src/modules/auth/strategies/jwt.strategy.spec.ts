import { ConfigService } from '@nestjs/config';
import { describe, expect, it, vi } from 'vitest';
import { AccountStatus, UserRole } from '../../../generated/prisma/enums.js';
import type { PrismaService } from '../../../database/prisma.service.js';
import { JwtStrategy } from './jwt.strategy.js';

const payload = {
  sub: '793a3365-9a33-4c4a-91af-3a1d94692420',
  sid: '507198f8-15de-47e7-b3e6-369a24dd5352',
  role: UserRole.BUYER,
  type: 'access' as const,
};

describe('JwtStrategy', () => {
  const config = new ConfigService({ JWT_ACCESS_SECRET: 'a'.repeat(32) });

  it('accepts a live non-suspended user', async () => {
    const database = {
      user: {
        findUnique: vi.fn().mockResolvedValue({
          id: payload.sub,
          email: 'buyer@example.com',
          fullName: 'Buyer',
          phone: null,
          role: UserRole.BUYER,
          accountStatus: AccountStatus.ACTIVE,
        }),
      },
    } as unknown as PrismaService;
    const result = await new JwtStrategy(config, database).validate(payload);
    expect(result.sessionId).toBe(payload.sid);
  });

  it('blocks a suspended user even with a previously issued token', async () => {
    const database = {
      user: {
        findUnique: vi.fn().mockResolvedValue({
          id: payload.sub,
          accountStatus: AccountStatus.SUSPENDED,
        }),
      },
    } as unknown as PrismaService;
    await expect(new JwtStrategy(config, database).validate(payload)).rejects.toMatchObject({
      code: 'ACCOUNT_SUSPENDED',
      status: 403,
    });
  });
});
