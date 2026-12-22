import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

execFileSync('python', ['-X', 'utf8', '-m', 'kaggri_forecast.demand_v2', ...process.argv.slice(2)], {
  cwd: resolve(process.cwd(), 'forecasting'),
  stdio: 'inherit',
  windowsHide: true,
});
