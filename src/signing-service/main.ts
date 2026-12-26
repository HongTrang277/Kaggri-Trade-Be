import { createSigningService } from './signing-service.app.js';

const required = (key: string): string => {
  const value = process.env[key]?.trim();
  if (!value) throw new Error(`${key} is required`);
  return value;
};

const app = await createSigningService({
  directory: required('SIGNING_STORAGE_DIR'),
  masterKey: required('SIGNING_MASTER_KEY'),
  token: required('SIGNING_SERVICE_TOKEN'),
});
app.enableShutdownHooks();
const port = Number(process.env.SIGNING_SERVICE_PORT ?? '3190');
// Loopback by default: only the business backend on this machine may reach the keys.
await app.listen(port, process.env.SIGNING_SERVICE_HOST ?? '127.0.0.1');
console.log(`Kaggri signing service listening on port ${port}`);
