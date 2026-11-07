import { describe, expect, it } from 'vitest';
import { isMockPaymentEnabled } from './mock-payment.config.js';

describe('isMockPaymentEnabled', () => {
  const allowed = {
    ENABLE_MOCK_PAYMENT_ENDPOINTS: 'true',
    PAYMENT_PROVIDER: 'MOCK',
    NODE_ENV: 'development',
    DATABASE_URL: 'postgresql://u:p@host/kaggri_dev_module6?sslmode=require',
  };

  it('chỉ mở khi đủ mọi điều kiện', () => {
    expect(isMockPaymentEnabled(allowed)).toBe(true);
    expect(isMockPaymentEnabled({ ...allowed, NODE_ENV: 'test', DATABASE_URL: 'postgresql://u:p@host/kaggri_test' })).toBe(true);
  });

  it.each([
    ['chưa bật tường minh', { ENABLE_MOCK_PAYMENT_ENDPOINTS: undefined }],
    ['giá trị bật không hợp lệ', { ENABLE_MOCK_PAYMENT_ENDPOINTS: '1' }],
    ['production', { NODE_ENV: 'production' }],
    ['thiếu NODE_ENV', { NODE_ENV: undefined }],
    ['provider khác MOCK', { PAYMENT_PROVIDER: 'VNPAY' }],
    ['database chính', { DATABASE_URL: 'postgresql://u:p@host/neondb' }],
    ['tên database chỉ chứa chuỗi con dev', { DATABASE_URL: 'postgresql://u:p@host/kaggri_devices' }],
    ['thiếu DATABASE_URL', { DATABASE_URL: undefined }],
    ['DATABASE_URL không hợp lệ', { DATABASE_URL: 'not a url' }],
  ])('đóng khi %s', (_name, override) => {
    expect(isMockPaymentEnabled({ ...allowed, ...override })).toBe(false);
  });
});
