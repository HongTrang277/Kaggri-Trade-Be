import { readFile } from 'node:fs/promises';
import { parse } from 'dotenv';
import { DEV_DEMO_SIGNING, startSigningService } from './lib/demo-signing.mjs';

const config = parse(await readFile('.env.demo'));
for (const key of ['DATABASE_URL', 'DIRECT_URL']) if (new URL(config[key]).pathname !== '/kaggri_dev_demo') throw new Error('start:demo requires the dedicated kaggri_dev_demo database');
if (config.NODE_ENV !== 'development' || config.DEMO_FIXTURES_ENABLED !== 'true' || config.HOST !== '127.0.0.1') throw new Error('Invalid demo configuration');
// Explicitly override ambient shell variables before loading Nest/ConfigModule.
const signing = await startSigningService(DEV_DEMO_SIGNING);
Object.assign(process.env, config, signing.config);
await import('../dist/main.js');
