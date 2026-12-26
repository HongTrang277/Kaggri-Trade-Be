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

function httpOrigin(key: string, value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${key} must contain valid HTTP(S) origins`);
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
      url.pathname !== '/' || url.search || url.hash || url.hostname.includes('*')) {
    throw new Error(`${key} must contain valid HTTP(S) origins`);
  }
  return url.origin;
}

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
  const recurringSweepInterval = Number(environment.RECURRING_ORDER_SWEEP_INTERVAL_SECONDS ?? (environment.NODE_ENV === 'test' ? 0 : 60));
  if (!Number.isSafeInteger(recurringSweepInterval) || recurringSweepInterval < 0) {
    throw new Error('RECURRING_ORDER_SWEEP_INTERVAL_SECONDS must be a non-negative integer');
  }

  const accessSecret = requireSecret(environment, 'JWT_ACCESS_SECRET');
  const refreshSecret = requireSecret(environment, 'JWT_REFRESH_SECRET');
  if (accessSecret === refreshSecret) {
    throw new Error('JWT_ACCESS_SECRET and JWT_REFRESH_SECRET must be different');
  }

  // Digital signing is optional, but a partial setup is always a mistake.
  const signingKeys = ['SIGNING_SERVICE_URL', 'SIGNING_SERVICE_TOKEN', 'SIGNING_CA_CERTIFICATE'];
  const configuredSigningKeys = signingKeys.filter((key) => environment[key]?.trim());
  if (configuredSigningKeys.length && configuredSigningKeys.length !== signingKeys.length) {
    throw new Error(`${signingKeys.join(', ')} must be set together`);
  }
  if (configuredSigningKeys.length) {
    httpOrigin('SIGNING_SERVICE_URL', environment.SIGNING_SERVICE_URL!.trim());
    requireSecret(environment, 'SIGNING_SERVICE_TOKEN');
  }

  const port = positiveInteger(environment, 'PORT', 3000);
  const isProduction = environment.NODE_ENV === 'production';
  const demoEnabled = !isProduction && environment.DEMO_FIXTURES_ENABLED === 'true';
  const apiUrl = environment.API_PUBLIC_URL?.trim();
  const frontendUrl = environment.FRONTEND_URL?.trim();
  const hasPayosCredentials = ['PAYOS_CLIENT_ID', 'PAYOS_API_KEY', 'PAYOS_CHECKSUM_KEY']
    .every((key) => environment[key]?.trim());
  if (isProduction && hasPayosCredentials && (!apiUrl || !frontendUrl)) {
    throw new Error('API_PUBLIC_URL and FRONTEND_URL are required when PayOS is enabled in production');
  }
  const publicApiOrigin = apiUrl ? httpOrigin('API_PUBLIC_URL', apiUrl) : isProduction ? undefined : `http://localhost:${port}`;
  const frontendOrigin = frontendUrl ? httpOrigin('FRONTEND_URL', frontendUrl) : isProduction ? undefined : `http://localhost:${demoEnabled ? 4300 : 4200}`;
  const corsOrigins = environment.CORS_ORIGINS === undefined
    ? [
      ...(isProduction ? [] : [
        'http://localhost:4200', 'http://127.0.0.1:4200',
        'http://localhost:8081', 'http://127.0.0.1:8081',
      ]),
      ...(demoEnabled ? ['http://localhost:4300', 'http://127.0.0.1:4300'] : []),
      ...(frontendOrigin ? [frontendOrigin] : []),
    ]
    : environment.CORS_ORIGINS.split(',').map((item) => item.trim()).filter(Boolean)
      .map((item) => httpOrigin('CORS_ORIGINS', item));

  return {
    ...environment,
    DATABASE_URL: requireValue(environment, 'DATABASE_URL'),
    JWT_ACCESS_SECRET: accessSecret,
    JWT_REFRESH_SECRET: refreshSecret,
    JWT_ACCESS_TTL_SECONDS: String(positiveInteger(environment, 'JWT_ACCESS_TTL_SECONDS', 900)),
    JWT_REFRESH_TTL_SECONDS: String(positiveInteger(environment, 'JWT_REFRESH_TTL_SECONDS', 604800)),
    PORT: String(port),
    API_PUBLIC_URL: publicApiOrigin,
    FRONTEND_URL: frontendOrigin,
    CORS_ORIGINS: [...new Set(corsOrigins)].join(','),
    PRIVATE_STORAGE_DIR: environment.PRIVATE_STORAGE_DIR ?? 'storage/private',
    AGREEMENT_TEMPLATE_VERSION: environment.AGREEMENT_TEMPLATE_VERSION ?? '1.0',
    SIGNING_SESSION_TTL_MINUTES: String(
      positiveInteger(environment, 'SIGNING_SESSION_TTL_MINUTES', 15),
    ),
    MAX_DOCUMENT_UPLOAD_MB: String(positiveInteger(environment, 'MAX_DOCUMENT_UPLOAD_MB', 10)),
    MAX_PRODUCT_IMAGE_MB: String(positiveInteger(environment, 'MAX_PRODUCT_IMAGE_MB', 5)),
    DEMO_SHIPPING_FEE_PER_VENDOR_VND: String(positiveInteger(environment, 'DEMO_SHIPPING_FEE_PER_VENDOR_VND', 30000)),
    CHECKOUT_QUOTE_TTL_MINUTES: String(positiveInteger(environment, 'CHECKOUT_QUOTE_TTL_MINUTES', 15)),
    ORDER_PAYMENT_TTL_MINUTES: String(positiveInteger(environment, 'ORDER_PAYMENT_TTL_MINUTES', 15)),
    ORDER_CONFIRMATION_TTL_HOURS: String(positiveInteger(environment, 'ORDER_CONFIRMATION_TTL_HOURS', 24)),
    ORDER_EXPIRY_SWEEP_INTERVAL_SECONDS: String(sweepInterval),
    RECURRING_ORDER_SWEEP_INTERVAL_SECONDS: String(recurringSweepInterval),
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
