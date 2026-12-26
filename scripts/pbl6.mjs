import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { parse } from 'dotenv';
import pg from 'pg';
import { ensureSigningConfig, PBL6_SIGNING, startSigningService } from './lib/demo-signing.mjs';

const root = resolve('storage/pbl6');
const cluster = resolve(root, 'postgres');
const file = '.env.pbl6-demo';
const database = 'kaggri_pbl6_demo';
const secret = () => randomBytes(36).toString('base64url');
const run = (bin, args) => execFileSync(bin, args, { stdio: 'inherit', windowsHide: true });
mkdirSync(root, {recursive: true});
if (!existsSync(file)) {
  const url = 'postgresql://pbl6:' + secret() + '@127.0.0.1:55436/' + database;
  const password = 'Demo-' + secret().slice(0,14);
  const config = {
    DATABASE_URL: url, DIRECT_URL: url, NODE_ENV:'development', HOST:'127.0.0.1', PORT:'3100',
    PRIVATE_STORAGE_DIR:'storage/pbl6/private', DEMO_FIXTURES_ENABLED:'true',
    ENABLE_MOCK_PAYMENT_ENDPOINTS:'true', PAYMENT_PROVIDER:'MOCK',
    PAYOS_CLIENT_ID:'', PAYOS_API_KEY:'', PAYOS_CHECKSUM_KEY:'',
    ADMIN_EMAIL:'admin@pbl6.example', ADMIN_FULL_NAME:'Quản trị Kaggri', ADMIN_PASSWORD: password,
    DEMO_PASSWORD: password, JWT_ACCESS_SECRET:secret(), JWT_REFRESH_SECRET:secret(),
    DEFAULT_PLATFORM_CREDIT_BUDGET_VND:'1000000000'
  };
  writeFileSync(file, Object.entries(config).map(([key,value]) => key+'='+value).join('\n')+'\n', {flag:'wx', mode:0o600});
}
ensureSigningConfig(PBL6_SIGNING);
const config = parse(readFileSync(file));
const url = new URL(config.DATABASE_URL);
if (url.host !== '127.0.0.1:55436' || url.pathname !== '/'+database || url.search ||
    config.DIRECT_URL !== url.href || config.PAYMENT_PROVIDER !== 'MOCK' ||
    config.NODE_ENV !== 'development' || config.HOST !== '127.0.0.1' || config.PORT !== '3100' ||
    config.DEMO_FIXTURES_ENABLED !== 'true' || config.PRIVATE_STORAGE_DIR !== 'storage/pbl6/private') {
  throw Error('Invalid PBL6 database or environment');
}
Object.assign(process.env, config, {DEMO_SHIPPING_MODE:'REGIONAL'});
if (!existsSync(resolve(cluster,'PG_VERSION'))) {
  const pass = resolve(root,'init-'+secret());
  writeFileSync(pass, url.password+'\n',{mode:0o600,flag:'wx'});
  try {
    run('initdb',['-D',cluster,'-U','pbl6','--pwfile='+pass,'-A','scram-sha-256','-E','UTF8','--locale=C']);
  } finally { unlinkSync(pass); }
}
if (!existsSync(resolve(cluster,'postmaster.pid'))) {
  run('pg_ctl',['-D',cluster,'-l',resolve(root,'postgres.log'),'-o','-h 127.0.0.1 -p 55436','-w','start']);
}
const maintenance = new URL(url);
maintenance.pathname = '/postgres';
const client = new pg.Client({connectionString:maintenance.href});
await client.connect();
try {
  const {rows} = await client.query('SHOW data_directory');
  if (resolve(rows[0].data_directory) !== cluster) throw Error('Unexpected PostgreSQL cluster');
  const found = await client.query('SELECT 1 FROM pg_database WHERE datname=$1',[database]);
  if (!found.rowCount) await client.query('CREATE DATABASE kaggri_pbl6_demo');
} finally { await client.end(); }

const action = process.argv[2];
if (action === 'start') {
  await startSigningService(PBL6_SIGNING);
  await import('../dist/main.js');
  // Weekly refresh while the local demo server is running. The runner checks
  // Monday 06:00 Vietnam time, skips current snapshots, and holds a DB lock.
  let refreshRunning = false;
  const refreshForecast = () => {
    if (refreshRunning || !existsSync(resolve('forecasting/data/v2_1_156w/manifest_v21.json'))) return;
    refreshRunning = true;
    const child = spawn(process.execPath, ['scripts/ai01-run.mjs', '--mode', 'weekly', '--if-due'], {
      cwd: process.cwd(), stdio: 'inherit', windowsHide: true,
    });
    child.once('error', (err) => { refreshRunning = false; console.error('[AI-01]', err.message); });
    child.once('exit', (code) => {
      refreshRunning = false;
      if (code !== 0) console.warn('[AI-01] Weekly refresh failed. Keeping the previous forecast; retry in 30 minutes.');
    });
  };
  refreshForecast();
  setInterval(refreshForecast, 30 * 60 * 1000).unref();
} else if (action === 'setup') {
  for (const step of ['prisma:generate','db:migrate:deploy','db:seed','build']) {
    run(process.execPath,[process.env.npm_execpath,'run',step]);
  }
  const signing = await startSigningService(PBL6_SIGNING);
  run(process.execPath,['scripts/populate-demo.mjs','--pbl6']);
  run(process.execPath,['scripts/pbl6-orders.mjs']);
  run(process.execPath,['scripts/pbl6-history.mjs']);
  run(process.execPath,['scripts/pbl6-images.mjs']);
  await signing.stop();
}
