import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { parse } from 'dotenv';
import pg from 'pg';
import { DEV_DEMO_SIGNING, startSigningService } from './lib/demo-signing.mjs';

const databaseName = 'kaggri_dev_demo';
const configPath = '.env.demo';
let config;
try { config = parse(await readFile(configPath)); } catch (error) { if (error.code !== 'ENOENT') throw error; }
if (!config) {
  const source = parse(await readFile('.env'));
  const ownerUrl = source.DIRECT_URL || source.DATABASE_URL;
  if (!ownerUrl) throw new Error('DIRECT_URL is required to create the isolated demo database');
  const client = new pg.Client({ connectionString: ownerUrl, connectionTimeoutMillis: 20000 });
  try {
    await client.connect();
    const existing = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [databaseName]);
    if (!existing.rowCount) await client.query('CREATE DATABASE kaggri_dev_demo');
  } finally { await client.end(); }
  const direct = new URL(ownerUrl); direct.pathname = `/${databaseName}`;
  const pooled = new URL(source.DATABASE_URL || ownerUrl); pooled.pathname = `/${databaseName}`;
  const password = `Demo-${randomBytes(18).toString('base64url')}`;
  config = {
    NODE_ENV: 'development', HOST: '127.0.0.1', PORT: '3000',
    DATABASE_URL: pooled.toString(), DIRECT_URL: direct.toString(),
    JWT_ACCESS_SECRET: randomBytes(48).toString('base64url'), JWT_REFRESH_SECRET: randomBytes(48).toString('base64url'),
    PRIVATE_STORAGE_DIR: 'storage/demo/private', DEMO_FIXTURES_ENABLED: 'true',
    ADMIN_EMAIL: 'demo.admin@example.com', ADMIN_FULL_NAME: '[DEMO] Kaggri Admin', ADMIN_PASSWORD: password,
    DEMO_VENDOR_EMAIL: 'demo.vendor@example.com', DEMO_BUYER_EMAIL: 'demo.buyer@example.com', DEMO_PASSWORD: password,
  };
  await writeFile(configPath, Object.entries(config).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join('\n') + '\n', { flag: 'wx', mode: 0o600 });
}
for (const key of ['DATABASE_URL', 'DIRECT_URL']) if (new URL(config[key]).pathname !== `/${databaseName}`) throw new Error('Demo setup refuses any database other than kaggri_dev_demo');
if (config.NODE_ENV !== 'development' || config.DEMO_FIXTURES_ENABLED !== 'true' || config.HOST !== '127.0.0.1') throw new Error('Invalid isolated demo configuration');
const env = { ...process.env, ...config };
const npmCli = process.env.npm_execpath;
if (!npmCli) throw new Error('Run with npm run demo:setup');
const run = async (script) => {
  console.info(`Running ${script}`);
  const child = spawn(process.execPath, [npmCli, 'run', script], { env, stdio: 'inherit', windowsHide: true });
  await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', code => code === 0 ? resolve() : reject(new Error(`${script} failed (${code})`))); });
};
await run('db:migrate:deploy'); await run('db:seed'); await run('build');
await mkdir('storage/demo', { recursive: true });
// Provision through the actual HTTP API while the normal compiled application is running.
let server;
let signing;
const base = `http://127.0.0.1:${config.PORT}`;
try {
  const occupied = await fetch(`${base}/api/docs-json`, { signal: AbortSignal.timeout(1500) }).then(() => true).catch(() => false);
  if (occupied) throw new Error(`Port ${config.PORT} is already serving an application; stop it before demo setup`);
  signing = await startSigningService(DEV_DEMO_SIGNING);
  Object.assign(env, signing.config);
  server = spawn(process.execPath, ['--env-file=.env.demo', 'dist/main.js'], { env, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
  let startupError = ''; server.stderr.on('data', chunk => { startupError = (startupError + chunk).slice(-4000); });
  let ready = false;
  for (let attempt = 0; attempt < 60; attempt++) {
    if (server.exitCode !== null) throw new Error(`Demo server stopped: ${startupError}`);
    ready = await fetch(`${base}/api/docs-json`, { signal: AbortSignal.timeout(1000) }).then(r => r.ok).catch(() => false);
    if (ready) break;
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  if (!ready) throw new Error('Demo server startup timed out');
  const { stdout } = await promisify(execFile)(process.execPath, ['scripts/seed-demo-api.mjs'], { env, maxBuffer: 1024 * 1024 });
  console.info(stdout);
} finally {
  if (server) { server.kill(); await new Promise(resolve => { if (server.exitCode !== null) resolve(); else { server.once('exit', resolve); setTimeout(resolve, 5000).unref(); } }); }
  await signing?.stop();
}
console.info('Demo database is ready. Credentials: .env.demo. Start Swagger with npm run start:demo');
