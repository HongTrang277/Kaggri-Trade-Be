import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, it } from 'vitest';
import type { PrismaService as PrismaServiceType } from '../src/database/prisma.service.js';
import { AccountStatus } from '../src/generated/prisma/enums.js';

import { testDatabaseUrl } from './test-database.js';
const databaseUrl = testDatabaseUrl();
const suite = databaseUrl ? describe : describe.skip;

suite('Authentication API (PostgreSQL E2E)', () => {
  let app: INestApplication;
  let prisma: PrismaServiceType;
  const email = `e2e-${Date.now()}@example.com`;
  const password = 'DemoPass123!';

  beforeAll(async () => {
    process.env.DATABASE_URL = databaseUrl!;
    process.env.JWT_ACCESS_SECRET = 'e2e-access-secret-at-least-32-characters';
    process.env.JWT_REFRESH_SECRET = 'e2e-refresh-secret-at-least-32-characters';
    process.env.JWT_ACCESS_TTL_SECONDS = '900';
    process.env.JWT_REFRESH_TTL_SECONDS = '604800';
    process.env.PORT = '3001';

    const [{ AppModule }, { PrismaService }] = await Promise.all([
      import('../src/app.module.js'),
      import('../src/database/prisma.service.js'),
    ]);
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }),
    );
    await app.init();
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    if (prisma) await prisma.user.deleteMany({ where: { email } });
    if (app) await app.close();
  });

  it('runs registration, login, me, rotation, reuse detection, suspension, and logout', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({
        role: 'BUYER',
        email,
        password,
        fullName: 'E2E Buyer',
        buyerType: 'INDIVIDUAL',
      })
      .expect(201);

    await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({
        role: 'BUYER',
        email,
        password,
        fullName: 'Duplicate Buyer',
        buyerType: 'INDIVIDUAL',
      })
      .expect(409);

    const login = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email, password })
      .expect(200);
    const firstAccess = login.body.data.accessToken as string;
    const firstRefresh = login.body.data.refreshToken as string;

    await request(app.getHttpServer())
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${firstAccess}`)
      .expect(200);
    await request(app.getHttpServer()).get('/api/v1/auth/me').expect(401);

    const refresh = await request(app.getHttpServer())
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: firstRefresh })
      .expect(200);
    await request(app.getHttpServer())
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: firstRefresh })
      .expect(401);

    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    await prisma.user.update({
      where: { id: user.id },
      data: { accountStatus: AccountStatus.SUSPENDED },
    });
    await request(app.getHttpServer())
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${refresh.body.data.accessToken as string}`)
      .expect(403);

    await prisma.user.update({
      where: { id: user.id },
      data: { accountStatus: AccountStatus.ACTIVE },
    });
    await request(app.getHttpServer())
      .post('/api/v1/auth/logout')
      .set('Authorization', `Bearer ${refresh.body.data.accessToken as string}`)
      .expect(200);
    await request(app.getHttpServer())
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: refresh.body.data.refreshToken })
      .expect(401);
  });
});
