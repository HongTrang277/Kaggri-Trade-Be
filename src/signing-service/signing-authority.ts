import { createHash } from 'node:crypto';
import { appendFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  derToPem, issueCertificate, issueRevocationList, normalizePublicKey, readCertificate, type RevokedEntry,
} from '../signing-core/certificates.js';
import type { KeyStore } from './key-store.js';

const DAY = 86_400_000;
const CA_YEARS = 10;
const PLATFORM_YEARS = 3;
const SIGNER_DAYS = 365;

interface RegisterEntry {
  serialNumber: string;
  commonName: string;
  organization: string;
  issuedAt: string;
  revokedAt?: string;
  reason?: string;
  /** Issued by another copy of this service that shares the CA key; only its revocation is known here. */
  external?: boolean;
}

/** Holds the demo CA and Kaggri's own signing key. Vendor private keys never reach this service. */
export class SigningAuthority {
  private root!: Buffer;
  private platform!: Buffer;
  private register: RegisterEntry[] = [];
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly directory: string, private readonly keys: KeyStore) {}

  async initialize(): Promise<void> {
    await mkdir(this.directory, { recursive: true });
    this.register = JSON.parse(await this.read('register.json') ?? '[]') as RegisterEntry[];
    this.root = await this.loadOrCreate('ca', async () => {
      const publicKeySpki = await this.keys.generate('ca');
      return issueCertificate({
        subject: { commonName: 'Kaggri Demo Root CA', organization: 'Kaggri-Trade PBL6 (Demo)' },
        publicKeySpki, ...this.validity(CA_YEARS * 365), sign: (data) => this.keys.sign('ca', data),
      });
    });
    this.platform = await this.loadOrCreate('platform', async () => {
      const publicKeySpki = await this.keys.generate('platform');
      return this.issue({ commonName: 'Kaggri', organization: 'Kaggri', publicKeySpki, days: PLATFORM_YEARS * 365 });
    });
    await writeFile(join(this.directory, 'ca.pem'), derToPem(this.root, 'CERTIFICATE'));
  }

  certificates(): { root: Buffer; platform: Buffer } {
    return { root: this.root, platform: this.platform };
  }

  issueForSigner(input: { commonName: string; organization: string; publicKey: Buffer; actor: string }): Promise<Buffer> {
    return this.exclusive(async () => {
      const certificate = await this.issue({
        commonName: input.commonName, organization: input.organization, publicKeySpki: normalizePublicKey(input.publicKey), days: SIGNER_DAYS,
      });
      await this.audit('CERTIFICATE_ISSUED', { actor: input.actor, serialNumber: readCertificate(certificate).serialNumber });
      return certificate;
    });
  }

  revoke(serialNumber: string, reason: string, actor: string): Promise<Date> {
    return this.exclusive(async () => {
      let entry = this.register.find((item) => item.serialNumber === serialNumber);
      if (!entry) {
        // Team members run their own copy of this service with the shared CA key, so a certificate issued on another
        // machine is missing from this register. It is still ours to revoke: record it so this CRL lists it too.
        if (!/^(?:[0-9a-f]{2}){1,20}$/.test(serialNumber)) throw new Error('Invalid serial number');
        entry = { serialNumber, commonName: '', organization: '', issuedAt: '', external: true };
        this.register.push(entry);
      }
      if (!entry.revokedAt) {
        entry.revokedAt = new Date().toISOString();
        entry.reason = reason;
        await this.saveRegister();
        await this.audit('CERTIFICATE_REVOKED', { actor, serialNumber, reason });
      }
      return new Date(entry.revokedAt);
    });
  }

  /** Signs only CMS attributes that name Kaggri's own certificate, never arbitrary bytes. */
  async signAsPlatform(signedAttributes: Buffer, actor: string, reference: string): Promise<Buffer> {
    const certificateHash = createHash('sha256').update(this.platform).digest();
    if (signedAttributes[0] !== 0x31 || signedAttributes.length > 1024 || !signedAttributes.includes(certificateHash)) {
      throw new Error('Data to sign is not bound to the Kaggri certificate');
    }
    await this.audit('PLATFORM_KEY_USED', { actor, reference, digest: createHash('sha256').update(signedAttributes).digest('hex') });
    return this.keys.sign('platform', signedAttributes);
  }

  revocationList(): Promise<Buffer> {
    const revoked: RevokedEntry[] = this.register.filter((item) => item.revokedAt)
      .map((item) => ({ serialNumber: item.serialNumber, revokedAt: new Date(item.revokedAt!) }));
    const thisUpdate = new Date();
    return issueRevocationList({
      issuerCertificate: this.root, revoked, thisUpdate, nextUpdate: new Date(thisUpdate.getTime() + 7 * DAY), sign: (data) => this.keys.sign('ca', data),
    });
  }

  private async issue(input: { commonName: string; organization: string; publicKeySpki: Buffer; days: number }): Promise<Buffer> {
    const certificate = await issueCertificate({
      subject: { commonName: input.commonName, organization: input.organization },
      publicKeySpki: input.publicKeySpki, ...this.validity(input.days), issuerCertificate: this.root, sign: (data) => this.keys.sign('ca', data),
    });
    const { serialNumber } = readCertificate(certificate);
    this.register.push({ serialNumber, commonName: input.commonName, organization: input.organization, issuedAt: new Date().toISOString() });
    await this.saveRegister();
    return certificate;
  }

  private validity(days: number): { notBefore: Date; notAfter: Date } {
    const now = Math.floor(Date.now() / 1000) * 1000;
    // One minute back so a slightly slow clock on another machine still accepts it.
    return { notBefore: new Date(now - 60_000), notAfter: new Date(now + days * DAY) };
  }

  private async loadOrCreate(name: 'ca' | 'platform', create: () => Promise<Buffer>): Promise<Buffer> {
    const saved = await this.read(`${name}.crt.b64`);
    const hasKey = await this.keys.has(name);
    if (saved && hasKey) return Buffer.from(saved, 'base64');
    // Never replace half of a pair silently: a new root would invalidate every existing signature.
    if (saved || hasKey) throw new Error(`Signing storage is incomplete: "${name}" key and certificate must exist together`);
    const certificate = await create();
    await this.write(`${name}.crt.b64`, certificate.toString('base64'));
    return certificate;
  }

  private exclusive<T>(work: () => Promise<T>): Promise<T> {
    const result = this.queue.then(work);
    this.queue = result.catch(() => undefined);
    return result;
  }

  private saveRegister(): Promise<void> {
    return this.write('register.json', JSON.stringify(this.register, null, 2));
  }

  private audit(action: string, details: Record<string, string>): Promise<void> {
    return appendFile(join(this.directory, 'audit.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), action, ...details })}\n`);
  }

  private async read(file: string): Promise<string | undefined> {
    try {
      return await readFile(join(this.directory, file), 'utf8');
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
      throw error;
    }
  }

  private async write(file: string, content: string): Promise<void> {
    const path = join(this.directory, file);
    await writeFile(`${path}.tmp`, content, { mode: 0o600 });
    await rename(`${path}.tmp`, path);
  }
}
