import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { connectVerifiedDemoDb, loadValidatedDemoEnv } from './lib/pbl6-v2-env.mjs';

const args = process.argv.slice(2);
const modeIdx = args.indexOf('--mode');
const mode = modeIdx !== -1 && args[modeIdx + 1] ? args[modeIdx + 1] : 'demo-snapshot';
if (!['weekly', 'demo-snapshot'].includes(mode)) throw new Error('Unknown AI-01 mode');
const beDir = process.cwd();
const forecastDir = resolve(beDir, 'forecasting');

const runNode = (script, extraArgs = []) =>
  execFileSync(process.execPath, [resolve(beDir, script), ...extraArgs], {
    cwd: beDir,
    stdio: 'inherit',
    windowsHide: true,
  });

const runPy = (pyArgs) =>
  execFileSync('python', ['-X', 'utf8', ...pyArgs], {
    cwd: forecastDir,
    stdio: 'inherit',
    windowsHide: true,
  });

const db = await connectVerifiedDemoDb(loadValidatedDemoEnv());
const lockKey = 5543604; // Whole pipeline, distinct from the transaction publication lock.
try {
  const lock = await db.query('SELECT pg_try_advisory_lock($1) AS locked', [lockKey]);
  if (!lock.rows[0].locked) throw new Error('AI-01 pipeline is already running');
  const vn = new Date(Date.now() + 7 * 3600000);
  const weekday = (vn.getUTCDay() + 6) % 7;
  const hour = vn.getUTCHours();
  vn.setUTCDate(vn.getUTCDate() - weekday);
  const origin = mode === 'weekly' ? vn.toISOString().slice(0, 10) : '2026-12-21';
  const latest = await db.query(
    'SELECT "originWeekStart"::text AS origin FROM forecast_runs WHERE "runType" = $1 AND status = $2 ORDER BY "publishedAt" DESC LIMIT 1',
    ['AI01_DEMAND_V2', 'PUBLISHED'],
  );
  const due = weekday !== 0 || hour >= 6;
  const alreadyCurrent = latest.rows[0]?.origin >= origin;
  if (args.includes('--if-due') && (!due || alreadyCurrent)) {
    console.info('[AI-01 Runner] Current forecast is available or the Monday 06:00 schedule is not due.');
  } else {
    console.info(`[AI-01 Runner] Mode=${mode} origin=${origin}`);
    // Export current input before validation, so a new order does not block refresh.
    runNode('scripts/pbl6-v21-dataset.mjs', ['--origin-t', origin]);
    runNode('scripts/pbl6-v2-validate.mjs', ['--version', 'v2.1', '--ai-input']);
    runPy(['-m', 'kaggri_forecast.demand_v2']);
    runNode('scripts/ai01-publish.mjs', mode === 'weekly' ? ['--weekly'] : []);
    runNode('scripts/ai01-validate.mjs');
    console.info('[AI-01 Runner] Completed all steps cleanly.');
  }
} finally {
  await db.end();
}
