// Digital signing for the local demos: configuration, the signing service process, and signing on
// behalf of the synthetic seed vendors. Nothing here is used by the application itself.
import { spawn } from 'node:child_process';
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'dotenv';

export const PBL6_SIGNING = { envFile: '.env.pbl6-demo', serviceEnvFile: '.env.signing-pbl6', directory: 'storage/pbl6/signing', port: 3190 };
export const DEV_DEMO_SIGNING = { envFile: '.env.demo', serviceEnvFile: '.env.signing-demo', directory: 'storage/demo/signing', port: 3191 };
export const CLOUD_SIGNING = { envFile: '.env.pbl6-cloud', serviceEnvFile: '.env.signing-pbl6-cloud', directory: 'storage/pbl6-cloud/signing', port: 3192 };

const lines = (values) => Object.entries(values).map(([key, value]) => `${key}=${value}\n`).join('');

/**
 * Adds the signing settings on first use. The backend's file gets the address, the token and the CA
 * certificate; the master key that unlocks Kaggri's private key goes to a file only the service reads.
 */
export function ensureSigningConfig(profile) {
  const config = parse(readFileSync(profile.envFile));
  const url = `http://127.0.0.1:${profile.port}`;
  if (!config.SIGNING_SERVICE_TOKEN) {
    const text = readFileSync(profile.envFile, 'utf8');
    appendFileSync(profile.envFile, `${text.endsWith('\n') ? '' : '\n'}${lines({
      SIGNING_SERVICE_URL: url, SIGNING_SERVICE_TOKEN: randomBytes(36).toString('base64url'), SIGNING_CA_CERTIFICATE: `${profile.directory}/ca.pem`,
    })}`);
  }
  const signing = parse(readFileSync(profile.envFile));
  if (signing.SIGNING_SERVICE_URL !== url) throw new Error(`${profile.envFile}: SIGNING_SERVICE_URL must be ${url}`);
  if (!existsSync(profile.serviceEnvFile)) {
    if (existsSync(resolve(profile.directory, 'ca.pem'))) {
      throw new Error(`${profile.serviceEnvFile} is missing, so the keys in ${profile.directory} cannot be opened. Restore that file from your backup.`);
    }
    writeFileSync(profile.serviceEnvFile, lines({
      SIGNING_STORAGE_DIR: profile.directory, SIGNING_MASTER_KEY: randomBytes(36).toString('base64url'),
      SIGNING_SERVICE_TOKEN: signing.SIGNING_SERVICE_TOKEN, SIGNING_SERVICE_PORT: profile.port, SIGNING_SERVICE_HOST: '127.0.0.1',
    }), { flag: 'wx', mode: 0o600 });
  }
  return { SIGNING_SERVICE_URL: url, SIGNING_SERVICE_TOKEN: signing.SIGNING_SERVICE_TOKEN, SIGNING_CA_CERTIFICATE: signing.SIGNING_CA_CERTIFICATE };
}

/** Starts the signing service, or reuses the one already running. `stop` only ends a process started here. */
export async function startSigningService(profile) {
  const config = ensureSigningConfig(profile);
  const status = () => fetch(`${config.SIGNING_SERVICE_URL}/internal/certificates`, {
    headers: { authorization: `Bearer ${config.SIGNING_SERVICE_TOKEN}` }, signal: AbortSignal.timeout(2000),
  }).then((response) => response.status, () => 0);

  const running = await status();
  if (running === 200) return { config, stop: async () => {} };
  if (running) throw new Error(`Port ${profile.port} is used by another program. Stop it, then try again.`);

  // The service gets only its own settings, not the database password or the JWT secrets.
  const system = ['PATH', 'Path', 'SystemRoot', 'TEMP', 'TMP', 'HOME'];
  const env = Object.fromEntries(system.filter((key) => process.env[key]).map((key) => [key, process.env[key]]));
  // No windowsHide: a hidden process gets its own console and would keep running after Ctrl+C.
  const child = spawn(process.execPath, [`--env-file=${profile.serviceEnvFile}`, 'dist/signing-service/main.js'], { env, stdio: ['ignore', 'ignore', 'inherit'] });
  const kill = () => { child.kill(); };
  process.once('exit', kill);
  let failure;
  child.once('error', (error) => { failure = error; });
  for (let attempt = 0; attempt < 80; attempt++) {
    if (failure || child.exitCode !== null) throw new Error(`The signing service stopped while starting (${failure?.message ?? child.exitCode})`);
    if (await status() === 200) {
      return { config, stop: async () => {
        process.removeListener('exit', kill);
        if (child.exitCode !== null) return;
        const ended = new Promise((done) => child.once('exit', done));
        kill();
        await ended;
      } };
    }
    await new Promise((done) => setTimeout(done, 250));
  }
  kill();
  throw new Error('The signing service did not start in time');
}

/**
 * Signs one document for a synthetic vendor and then for Kaggri, through the real signing flow.
 * The vendor key is thrown away and its certificate revoked, so the vendor enrols in their own browser later.
 */
export async function signSeedDocument({ userId, status, vendorPassword, adminPassword, enrol, revoke, openSession, complete }) {
  if (status === 'PENDING_VENDOR') {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const spki = publicKey.export({ format: 'der', type: 'spki' });
    const issuedAt = new Date().toISOString();
    const statement = ['KAGGRI-SIGNING-ENROLMENT-V1', userId, issuedAt, createHash('sha256').update(spki).digest('hex')].join('\n');
    const signText = (data) => sign('RSA-SHA256', data, privateKey).toString('base64');
    await enrol({ password: vendorPassword, publicKey: spki.toString('base64'), issuedAt, proof: signText(Buffer.from(statement)) });
    const session = await openSession('VENDOR');
    await complete('VENDOR', session.id, { consent: true, signature: signText(Buffer.from(session.signedAttributes, 'base64')) });
    await revoke({ password: vendorPassword, reason: 'Khóa tạm của dữ liệu mẫu' });
  }
  if (status === 'PENDING_VENDOR' || status === 'PENDING_PLATFORM') {
    const session = await openSession('PLATFORM');
    await complete('PLATFORM', session.id, { consent: true, password: adminPassword });
  }
}

/** The same, for scripts that run inside the Nest application context. Skips agreements that are already signed. */
export async function signSeedAgreement(app, { agreement, vendor, admin, vendorPassword, adminPassword, evidence }) {
  if (!agreement?.signingDocumentId) return;
  const [{ DocumentSigningService }, { SigningCertificateService }] = await Promise.all([
    import('../../dist/modules/signing/document-signing.service.js'), import('../../dist/modules/signing/signing-certificate.service.js'),
  ]);
  const [documents, certificates] = [app.get(DocumentSigningService), app.get(SigningCertificateService)];
  const id = agreement.signingDocumentId;
  const signer = (role) => (role === 'VENDOR' ? vendor : admin);
  await signSeedDocument({
    userId: vendor.id, status: (await documents.detail(vendor, id)).status, vendorPassword, adminPassword,
    enrol: (body) => certificates.enrol(vendor, body),
    revoke: (body) => certificates.revoke(vendor, body),
    openSession: (role) => documents.createSession(signer(role), id, evidence),
    complete: (role, sessionId, body) => documents.complete(signer(role), sessionId, body, evidence),
  });
}
