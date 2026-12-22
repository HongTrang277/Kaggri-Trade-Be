import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'dotenv';
import pg from 'pg';

export const EXPECTED_HOST = '127.0.0.1:55436';
export const EXPECTED_DB = 'kaggri_pbl6_demo';
export const EXPECTED_PRIVATE_DIR = 'storage/pbl6/private';
export const ADVISORY_LOCK_KEY = 5543602;

export function loadValidatedDemoEnv(baseDir = process.cwd()) {
  const envPath = resolve(baseDir, '.env.pbl6-demo');
  if (!existsSync(envPath)) {
    throw new Error('Missing .env.pbl6-demo — refusing to operate on unknown environment');
  }
  const config = parse(readFileSync(envPath, 'utf8'));
  const required = ['DATABASE_URL', 'DIRECT_URL', 'PAYMENT_PROVIDER', 'NODE_ENV', 'DEMO_FIXTURES_ENABLED', 'PRIVATE_STORAGE_DIR'];
  for (const key of required) {
    if (!config[key]) {
      throw new Error(`Missing required config key: ${key}`);
    }
  }
  const dbUrl = new URL(config.DATABASE_URL);
  const directUrl = new URL(config.DIRECT_URL);
  if (
    dbUrl.host !== EXPECTED_HOST ||
    dbUrl.pathname !== `/${EXPECTED_DB}` ||
    dbUrl.search ||
    directUrl.href !== dbUrl.href
  ) {
    throw new Error(`Safety guard blocked: expected ${EXPECTED_HOST}/${EXPECTED_DB} for both DATABASE_URL and DIRECT_URL`);
  }
  if (config.PAYMENT_PROVIDER !== 'MOCK') {
    throw new Error(`Safety guard blocked: PAYMENT_PROVIDER must be MOCK (got ${config.PAYMENT_PROVIDER})`);
  }
  if (config.NODE_ENV !== 'development' || config.DEMO_FIXTURES_ENABLED !== 'true') {
    throw new Error('Safety guard blocked: NODE_ENV=development and DEMO_FIXTURES_ENABLED=true required');
  }
  if (config.PRIVATE_STORAGE_DIR !== EXPECTED_PRIVATE_DIR) {
    throw new Error(`Safety guard blocked: PRIVATE_STORAGE_DIR must be ${EXPECTED_PRIVATE_DIR}`);
  }
  return {
    baseDir,
    envPath,
    clusterDir: resolve(baseDir, 'storage/pbl6/postgres'),
    privateStorageDir: resolve(baseDir, config.PRIVATE_STORAGE_DIR),
    reportsDir: resolve(baseDir, 'storage/pbl6/v2-reports'),
    backupsDir: resolve(baseDir, '..', '_backups'),
    database: EXPECTED_DB,
    host: dbUrl.hostname,
    port: Number(dbUrl.port),
    user: decodeURIComponent(dbUrl.username),
    // Keep config object internal; never serialize password/secrets to logs
    _config: config,
    _dbUrl: dbUrl,
  };
}

export function buildChildProcessEnv(envInfo) {
  return {
    ...process.env,
    ...envInfo._config,
    DEMO_SHIPPING_MODE: 'REGIONAL',
  };
}

export async function connectVerifiedDemoDb(envInfo, { readonly = false } = {}) {
  const client = new pg.Client({ connectionString: envInfo._config.DATABASE_URL });
  await client.connect();
  try {
    const [{ rows: dirRows }, { rows: dbRows }] = await Promise.all([
      client.query('SHOW data_directory'),
      client.query('SELECT current_database() AS db, inet_server_port() AS port'),
    ]);
    const actualCluster = resolve(dirRows[0].data_directory);
    if (actualCluster !== envInfo.clusterDir) {
      throw new Error(`Safety guard blocked: unexpected PostgreSQL cluster directory (${actualCluster})`);
    }
    if (dbRows[0].db !== EXPECTED_DB || Number(dbRows[0].port) !== 55436) {
      throw new Error(`Safety guard blocked: connected to ${dbRows[0].db}:${dbRows[0].port} instead of ${EXPECTED_DB}:55436`);
    }
    if (readonly) {
      await client.query('SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY');
    }
    return client;
  } catch (err) {
    await client.end().catch(() => {});
    throw err;
  }
}

export async function acquireV2Lock(client) {
  const { rows } = await client.query('SELECT pg_try_advisory_lock($1) AS locked', [ADVISORY_LOCK_KEY]);
  if (!rows[0]?.locked) {
    throw new Error('Another PBL6 Data V2 write process currently holds the advisory lock');
  }
}

export async function releaseV2Lock(client) {
  await client.query('SELECT pg_advisory_unlock($1)', [ADVISORY_LOCK_KEY]).catch(() => {});
}

export function writeJsonReport(envInfo, filename, payload) {
  mkdirSync(envInfo.reportsDir, { recursive: true });
  const filePath = resolve(envInfo.reportsDir, filename);
  writeFileSync(filePath, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  return filePath;
}

export function safeSummary(envInfo) {
  return {
    host: `${envInfo.host}:${envInfo.port}`,
    database: envInfo.database,
    clusterDir: envInfo.clusterDir,
    privateStorageDir: envInfo.privateStorageDir,
    paymentProvider: envInfo._config.PAYMENT_PROVIDER,
    nodeEnv: envInfo._config.NODE_ENV,
  };
}
