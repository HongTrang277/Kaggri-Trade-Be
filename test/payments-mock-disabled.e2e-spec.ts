import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, it } from 'vitest';
import { testDatabaseUrl } from './test-database.js';

const databaseUrl = testDatabaseUrl();
const suite = databaseUrl ? describe : describe.skip;

suite('Mock payment routes in a production configuration', () => {
  let app: INestApplication;
  const previousNodeEnv = process.env.NODE_ENV;

  beforeAll(async () => {
    process.env.NODE_ENV = 'production';
    process.env.DATABASE_URL = databaseUrl!;
    process.env.JWT_ACCESS_SECRET = 'e2e-access-secret-at-least-32-characters';
    process.env.JWT_REFRESH_SECRET = 'e2e-refresh-secret-at-least-32-characters';
    process.env.ORDER_EXPIRY_SWEEP_INTERVAL_SECONDS = '0';
    delete process.env.ENABLE_MOCK_PAYMENT_ENDPOINTS;

    const { AppModule } = await import('../src/app.module.js');
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    await app.init();
  });

  afterAll(async () => {
    process.env.NODE_ENV = previousNodeEnv;
    if (app) await app.close();
  });

  it('không đăng ký route mô phỏng, trong khi API thanh toán thật vẫn tồn tại', async () => {
    const server = app.getHttpServer();
    await request(server).post(`/api/v1/dev/mock-payments/${randomUUID()}/resolve`).send({ result: 'SUCCESS' }).expect(404);
    await request(server).post(`/api/v1/dev/mock-payments/orders/${randomUUID()}/expire-now`).expect(404);
    await request(server).post(`/api/v1/dev/mock-payments/refunds/${randomUUID()}/execute`).send({ result: 'SUCCESS' }).expect(404);
    await request(server).post(`/api/v1/payments/orders/${randomUUID()}/initiate`).expect(401);
  });
});
