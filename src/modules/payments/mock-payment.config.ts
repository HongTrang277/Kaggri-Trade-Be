type Environment = Record<string, string | undefined>;

const ALLOWED_NODE_ENVS = ['development', 'test'];
const ALLOWED_DATABASE_NAME = /(^|[_-])(dev|test|demo)([_-]|$)/i;

/**
 * Điều kiện để mở các API mô phỏng thanh toán. Thiếu hoặc sai bất kỳ điều kiện nào đều đóng (fail closed):
 * bật tường minh, provider MOCK, môi trường development/test và database được đặt tên cho dev/test/demo.
 */
export function isMockPaymentEnabled(environment: Environment): boolean {
  if (environment.ENABLE_MOCK_PAYMENT_ENDPOINTS !== 'true') return false;
  if ((environment.PAYMENT_PROVIDER ?? 'MOCK') !== 'MOCK') return false;
  if (!ALLOWED_NODE_ENVS.includes(environment.NODE_ENV ?? '')) return false;
  try {
    const database = decodeURIComponent(new URL(environment.DATABASE_URL ?? '').pathname.slice(1));
    return ALLOWED_DATABASE_NAME.test(database);
  } catch {
    return false;
  }
}
