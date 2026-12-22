import { describe, expect, it } from 'vitest';
import { validateEnvironment } from './environment.js';

describe('validateEnvironment', () => {
  const webEnv = {
    DATABASE_URL: 'postgresql://user:pass@localhost:5432/kaggri',
    JWT_ACCESS_SECRET: 'a'.repeat(32),
    JWT_REFRESH_SECRET: 'b'.repeat(32),
  };

  it('uses the demo frontend and API port locally and allows Expo Web during development', () => {
    expect(validateEnvironment({ ...webEnv, PORT: '3100', DEMO_FIXTURES_ENABLED: 'true' })).toMatchObject({
      API_PUBLIC_URL: 'http://localhost:3100',
      FRONTEND_URL: 'http://localhost:4300',
      CORS_ORIGINS: expect.stringContaining('http://localhost:8081'),
    });
  });

  it('normalizes configured origins and does not inherit development CORS origins in production', () => {
    expect(validateEnvironment({
      ...webEnv, NODE_ENV: 'production',
      API_PUBLIC_URL: 'https://api.example.com/',
      FRONTEND_URL: 'https://trade.example.com/',
      CORS_ORIGINS: ' https://trade.example.com/, https://mobile.example.com, https://trade.example.com',
    })).toMatchObject({
      API_PUBLIC_URL: 'https://api.example.com',
      FRONTEND_URL: 'https://trade.example.com',
      CORS_ORIGINS: 'https://trade.example.com,https://mobile.example.com',
    });
  });

  it('rejects wildcard CORS and requires callback origins for production PayOS', () => {
    expect(() => validateEnvironment({ ...webEnv, CORS_ORIGINS: '*' })).toThrow(/CORS_ORIGINS/);
    expect(() => validateEnvironment({
      ...webEnv, NODE_ENV: 'production', PAYOS_CLIENT_ID: 'test', PAYOS_API_KEY: 'test', PAYOS_CHECKSUM_KEY: 'test',
    })).toThrow(/API_PUBLIC_URL and FRONTEND_URL/);
  });
  it('applies safe token lifetime defaults', () => {
    const result = validateEnvironment({
      DATABASE_URL: 'postgresql://user:pass@localhost:5432/kaggri',
      JWT_ACCESS_SECRET: 'a'.repeat(32),
      JWT_REFRESH_SECRET: 'b'.repeat(32),
    });
    expect(result.JWT_ACCESS_TTL_SECONDS).toBe('900');
    expect(result.JWT_REFRESH_TTL_SECONDS).toBe('604800');
  });

  it('rejects missing or shared JWT secrets', () => {
    expect(() =>
      validateEnvironment({
        DATABASE_URL: 'postgresql://user:pass@localhost:5432/kaggri',
        JWT_ACCESS_SECRET: 'a'.repeat(32),
        JWT_REFRESH_SECRET: 'a'.repeat(32),
      }),
    ).toThrow(/must be different/);
  });

  describe('thanh toán', () => {
    const base = {
      DATABASE_URL: 'postgresql://user:pass@localhost:5432/kaggri',
      JWT_ACCESS_SECRET: 'a'.repeat(32),
      JWT_REFRESH_SECRET: 'b'.repeat(32),
    };

    it('mặc định dùng provider MOCK và tắt API mô phỏng', () => {
      const result = validateEnvironment(base);
      expect(result.PAYMENT_PROVIDER).toBe('MOCK');
      expect(result.ENABLE_MOCK_PAYMENT_ENDPOINTS).toBe('false');
    });

    it('từ chối khởi động khi bật API mô phỏng trong production', () => {
      expect(() => validateEnvironment({ ...base, NODE_ENV: 'production', ENABLE_MOCK_PAYMENT_ENDPOINTS: 'true' })).toThrow(/must not be enabled in production/);
    });

    it('từ chối provider không được hỗ trợ', () => {
      expect(() => validateEnvironment({ ...base, PAYMENT_PROVIDER: 'VNPAY' })).toThrow(/not supported/);
    });

    it('tắt quét hết hạn trong môi trường test, mặc định 60 giây ở môi trường khác', () => {
      expect(validateEnvironment({ ...base, NODE_ENV: 'test' }).ORDER_EXPIRY_SWEEP_INTERVAL_SECONDS).toBe('0');
      expect(validateEnvironment({ ...base, NODE_ENV: 'development' }).ORDER_EXPIRY_SWEEP_INTERVAL_SECONDS).toBe('60');
    });
  });
});
