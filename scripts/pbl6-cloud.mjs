// Runs the backend on this machine against the team's shared demo database on Neon.
// It never migrates or seeds: the database is a copy of the local PBL6 demo. See docs/pbl6-cloud.md.
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'dotenv';
import { CLOUD_SIGNING, startSigningService } from './lib/demo-signing.mjs';

const file = CLOUD_SIGNING.envFile;
const privateDirectory = 'storage/pbl6-cloud/private';
// Without the shared keys the signing service would create its own CA and distrust everyone else's signatures.
const required = [file, CLOUD_SIGNING.serviceEnvFile, privateDirectory, `${CLOUD_SIGNING.directory}/ca.pem`];
const missing = required.filter((path) => !existsSync(resolve(path)));
if (missing.length) throw new Error(`Missing ${missing.join(', ')}. Unzip the team's cloud demo package into this folder first (docs/pbl6-cloud.md).`);

const config = parse(readFileSync(file));
for (const key of ['DATABASE_URL', 'DIRECT_URL']) {
  const url = new URL(config[key]);
  if (!url.hostname.endsWith('.neon.tech') || url.pathname !== '/kaggri_pbl6_cloud_demo') throw new Error(`${key} must point to kaggri_pbl6_cloud_demo on Neon`);
}
if (config.NODE_ENV !== 'development' || config.HOST !== '127.0.0.1' || config.PORT !== '3100' || config.PAYMENT_PROVIDER !== 'MOCK' ||
    config.DEMO_FIXTURES_ENABLED !== 'true' || config.PRIVATE_STORAGE_DIR !== privateDirectory) {
  throw new Error(`Invalid cloud demo configuration in ${file}`);
}

const signing = await startSigningService(CLOUD_SIGNING);
// Neon's free plan has limited compute hours and only sleeps after 5 quiet minutes, so the background jobs
// run every 15 minutes here instead of every minute.
const sweepSeconds = '900';
Object.assign(process.env, {
  DEMO_SHIPPING_MODE: 'REGIONAL', ORDER_EXPIRY_SWEEP_INTERVAL_SECONDS: sweepSeconds,
  RECURRING_ORDER_SWEEP_INTERVAL_SECONDS: sweepSeconds, DEBT_SWEEP_INTERVAL_SECONDS: sweepSeconds,
}, config, signing.config);
await import('../dist/main.js');
