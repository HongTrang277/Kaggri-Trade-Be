type Environment = Record<string, string | undefined>;

const requireValue = (environment: Environment, key: string): string => {
  const value = environment[key]?.trim();
  if (!value) throw new Error(`${key} is required`);
  return value;
};

const requireSecret = (environment: Environment, key: string): string => {
  const value = requireValue(environment, key);
  if (value.length < 32) throw new Error(`${key} must contain at least 32 characters`);
  if (value.startsWith('replace_')) throw new Error(`${key} must not use the example placeholder`);
  return value;
};

const positiveInteger = (environment: Environment, key: string, fallback: number): number => {
  const raw = environment[key];
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${key} must be a positive integer`);
  }
  return value;
};

const SUPPORTED_PAYMENT_PROVIDERS = ['MOCK'];

export function validateEnvironment(environment: Environment): Environment {
  const paymentProvider = environment.PAYMENT_PROVIDER ?? 'MOCK';
  if (!SUPPORTED_PAYMENT_PROVIDERS.includes(paymentProvider)) {
    throw new Error(`PAYMENT_PROVIDER "${paymentProvider}" is not supported`);
  }
  if (environment.ENABLE_MOCK_PAYMENT_ENDPOINTS === 'true' && environment.NODE_ENV === 'production') {
    throw new Error('ENABLE_MOCK_PAYMENT_ENDPOINTS must not be enabled in production');
  }
  const sweepInterval = Number(environment.ORDER_EXPIRY_SWEEP_INTERVAL_SECONDS ?? (environment.NODE_ENV === 'test' ? 0 : 60));
  if (!Number.isSafeInteger(sweepInterval) || sweepInterval < 0) {
    throw new Error('ORDER_EXPIRY_SWEEP_INTERVAL_SECONDS must be a non-negative integer');
  }

  const accessSecret = requireSecret(environment, 'JWT_ACCESS_SECRET');
  const refreshSecret = requireSecret(environment, 'JWT_REFRESH_SECRET');
  if (accessSecret === refreshSecret) {
    throw new Error('JWT_ACCESS_SECRET and JWT_REFRESH_SECRET must be different');
  }

  return {
    ...environment,
    DATABASE_URL: requireValue(environment, 'DATABASE_URL'),
    JWT_ACCESS_SECRET: accessSecret,
    JWT_REFRESH_SECRET: refreshSecret,
    JWT_ACCESS_TTL_SECONDS: String(positiveInteger(environment, 'JWT_ACCESS_TTL_SECONDS', 900)),
    JWT_REFRESH_TTL_SECONDS: String(positiveInteger(environment, 'JWT_REFRESH_TTL_SECONDS', 604800)),
    PORT: String(positiveInteger(environment, 'PORT', 3000)),
    PRIVATE_STORAGE_DIR: environment.PRIVATE_STORAGE_DIR ?? 'storage/private',
    AGREEMENT_TEMPLATE_VERSION: environment.AGREEMENT_TEMPLATE_VERSION ?? '1.0',
    SIGNING_SESSION_TTL_MINUTES: String(
      positiveInteger(environment, 'SIGNING_SESSION_TTL_MINUTES', 15),
    ),
    MAX_DOCUMENT_UPLOAD_MB: String(positiveInteger(environment, 'MAX_DOCUMENT_UPLOAD_MB', 10)),
    MAX_SIGNATURE_UPLOAD_MB: String(positiveInteger(environment, 'MAX_SIGNATURE_UPLOAD_MB', 2)),
    MAX_PRODUCT_IMAGE_MB: String(positiveInteger(environment, 'MAX_PRODUCT_IMAGE_MB', 5)),
    DEMO_SHIPPING_FEE_PER_VENDOR_VND: String(positiveInteger(environment, 'DEMO_SHIPPING_FEE_PER_VENDOR_VND', 30000)),
    CHECKOUT_QUOTE_TTL_MINUTES: String(positiveInteger(environment, 'CHECKOUT_QUOTE_TTL_MINUTES', 15)),
    ORDER_PAYMENT_TTL_MINUTES: String(positiveInteger(environment, 'ORDER_PAYMENT_TTL_MINUTES', 15)),
    ORDER_CONFIRMATION_TTL_HOURS: String(positiveInteger(environment, 'ORDER_CONFIRMATION_TTL_HOURS', 24)),
    ORDER_EXPIRY_SWEEP_INTERVAL_SECONDS: String(sweepInterval),
    PAYMENT_PROVIDER: paymentProvider,
    ENABLE_MOCK_PAYMENT_ENDPOINTS: environment.ENABLE_MOCK_PAYMENT_ENDPOINTS === 'true' ? 'true' : 'false',
    PAYMENT_ATTEMPT_TTL_MINUTES: String(positiveInteger(environment, 'PAYMENT_ATTEMPT_TTL_MINUTES', 15)),
    DEFAULT_PLATFORM_CREDIT_BUDGET_VND: String(positiveInteger(environment, 'DEFAULT_PLATFORM_CREDIT_BUDGET_VND', 100000000)),
    DEFAULT_VENDOR_COMMISSION_BPS: String(
      Number.isSafeInteger(Number(environment.DEFAULT_VENDOR_COMMISSION_BPS ?? 500)) && Number(environment.DEFAULT_VENDOR_COMMISSION_BPS ?? 500) >= 0
        ? Number(environment.DEFAULT_VENDOR_COMMISSION_BPS ?? 500)
        : 500,
    ),
    DEFAULT_VENDOR_PAYABLE_TERM_DAYS: String(positiveInteger(environment, 'DEFAULT_VENDOR_PAYABLE_TERM_DAYS', 7)),
    DEBT_SWEEP_INTERVAL_SECONDS: String(
      Number.isSafeInteger(Number(environment.DEBT_SWEEP_INTERVAL_SECONDS ?? (environment.NODE_ENV === 'test' ? 0 : 60))) &&
      Number(environment.DEBT_SWEEP_INTERVAL_SECONDS ?? (environment.NODE_ENV === 'test' ? 0 : 60)) >= 0
        ? Number(environment.DEBT_SWEEP_INTERVAL_SECONDS ?? (environment.NODE_ENV === 'test' ? 0 : 60))
        : 60,
    ),
  };
}
