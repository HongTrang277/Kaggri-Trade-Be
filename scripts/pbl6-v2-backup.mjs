import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import pg from 'pg';
import {
  connectVerifiedDemoDb,
  loadValidatedDemoEnv,
  safeSummary,
  writeJsonReport,
} from './lib/pbl6-v2-env.mjs';

const envInfo = loadValidatedDemoEnv();
const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const backupDir = resolve(envInfo.backupsDir, `pbl6-v2-${timestamp}`);
mkdirSync(backupDir, { recursive: true });

const pgEnv = {
  ...process.env,
  PGPASSWORD: decodeURIComponent(envInfo._dbUrl.password),
};

const runPg = (bin, args) =>
  execFileSync(bin, args, { env: pgEnv, stdio: 'pipe', encoding: 'utf8', windowsHide: true });

// 1. Verify source DB and collect baseline counts
const srcDb = await connectVerifiedDemoDb(envInfo, { readonly: true });
let sourceCounts;
try {
  const { rows } = await srcDb.query(`
    SELECT
      (SELECT COUNT(*)::int FROM users) AS users,
      (SELECT COUNT(*)::int FROM products) AS products,
      (SELECT COUNT(*)::int FROM product_revisions) AS revisions,
      (SELECT COUNT(*)::int FROM parent_orders) AS parent_orders,
      (SELECT COUNT(*)::int FROM vendor_orders) AS vendor_orders,
      (SELECT COUNT(*)::int FROM receivables) AS receivables,
      COALESCE((SELECT SUM("totalVnd")::text FROM parent_orders), '0') AS orders_total_vnd
  `);
  sourceCounts = rows[0];
} finally {
  await srcDb.end();
}

// 2. pg_dump custom format + plain SQL (outside Git)
const customDumpPath = resolve(backupDir, `${envInfo.database}.dump`);
const sqlDumpPath = resolve(backupDir, `${envInfo.database}.sql`);

runPg('pg_dump', [
  '-h', envInfo.host,
  '-p', String(envInfo.port),
  '-U', envInfo.user,
  '-F', 'c',
  '-f', customDumpPath,
  envInfo.database,
]);

runPg('pg_dump', [
  '-h', envInfo.host,
  '-p', String(envInfo.port),
  '-U', envInfo.user,
  '-F', 'p',
  '-f', sqlDumpPath,
  envInfo.database,
]);

// 3. Copy private storage images/documents (excluding postgres cluster)
const privateBackupDir = resolve(backupDir, 'private-storage');
if (existsSync(envInfo.privateStorageDir)) {
  cpSync(envInfo.privateStorageDir, privateBackupDir, { recursive: true });
}

// Kaggri's signing key and the demo CA. They stay encrypted; the master key is not copied next to them.
const signingDir = resolve(envInfo.baseDir, 'storage/pbl6/signing');
const signingBackupDir = resolve(backupDir, 'signing');
if (existsSync(signingDir)) cpSync(signingDir, signingBackupDir, { recursive: true });

// 4. Isolated restore verification on temp DB
const tempDbName = `kaggri_pbl6_restore_verify_${Date.now()}`;
const maintUrl = new URL(envInfo._config.DATABASE_URL);
maintUrl.pathname = '/postgres';
const maintClient = new pg.Client({ connectionString: maintUrl.href });
await maintClient.connect();

let restoredCounts = null;
let restoreVerified = false;
try {
  await maintClient.query(`CREATE DATABASE "${tempDbName}"`);
  try {
    runPg('pg_restore', [
      '-h', envInfo.host,
      '-p', String(envInfo.port),
      '-U', envInfo.user,
      '-d', tempDbName,
      '--no-owner',
      '--no-privileges',
      customDumpPath,
    ]);
    const verifyUrl = new URL(envInfo._config.DATABASE_URL);
    verifyUrl.pathname = `/${tempDbName}`;
    const verifyClient = new pg.Client({ connectionString: verifyUrl.href });
    await verifyClient.connect();
    try {
      const { rows } = await verifyClient.query(`
        SELECT
          (SELECT COUNT(*)::int FROM users) AS users,
          (SELECT COUNT(*)::int FROM products) AS products,
          (SELECT COUNT(*)::int FROM product_revisions) AS revisions,
          (SELECT COUNT(*)::int FROM parent_orders) AS parent_orders,
          (SELECT COUNT(*)::int FROM vendor_orders) AS vendor_orders,
          (SELECT COUNT(*)::int FROM receivables) AS receivables,
          COALESCE((SELECT SUM("totalVnd")::text FROM parent_orders), '0') AS orders_total_vnd
      `);
      restoredCounts = rows[0];
      restoreVerified = JSON.stringify(sourceCounts) === JSON.stringify(restoredCounts);
    } finally {
      await verifyClient.end();
    }
  } finally {
    await maintClient.query(
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
      [tempDbName],
    );
    await maintClient.query(`DROP DATABASE IF EXISTS "${tempDbName}"`);
  }
} finally {
  await maintClient.end();
}

const manifest = {
  createdAt: new Date().toISOString(),
  environment: safeSummary(envInfo),
  backupDir,
  files: {
    customDump: { path: customDumpPath, sizeBytes: statSync(customDumpPath).size },
    sqlDump: { path: sqlDumpPath, sizeBytes: statSync(sqlDumpPath).size },
    privateStorageCopied: existsSync(privateBackupDir),
    signingKeysCopied: existsSync(signingBackupDir),
  },
  sourceCounts,
  restoredCounts,
  restoreVerified,
  signingKeysNote: 'Opening the signing keys also needs .env.signing-pbl6. Keep a copy of that file somewhere else.',
  restoreCommandHint: `pg_restore -h 127.0.0.1 -p 55436 -U pbl6 -d kaggri_pbl6_demo --clean --if-exists "${customDumpPath}"`,
};

writeFileSync(resolve(backupDir, 'backup-manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
const reportPath = writeJsonReport(envInfo, 'backup-latest.json', manifest);

console.info(JSON.stringify({ reportPath, ...manifest }, null, 2));
if (!restoreVerified) {
  throw new Error('Backup restore verification mismatch! Stopping before any DB modification.');
}
