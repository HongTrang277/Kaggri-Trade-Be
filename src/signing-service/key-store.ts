import { createCipheriv, createDecipheriv, createPrivateKey, generateKeyPair, randomBytes, scryptSync, sign } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

export type KeyName = 'ca' | 'platform';

/** Everything the service needs from a key container. An HSM (PKCS#11) can implement the same three calls. */
export interface KeyStore {
  has(name: KeyName): Promise<boolean>;
  /** Creates the key pair and returns only the public half. */
  generate(name: KeyName): Promise<Buffer>;
  sign(name: KeyName, data: Buffer): Promise<Buffer>;
}

interface EncryptedKeyFile {
  version: 1;
  salt: string;
  iv: string;
  tag: string;
  data: string;
}

const isMissing = (error: unknown): boolean => error instanceof Error && 'code' in error && error.code === 'ENOENT';

/** Test-grade key container: PKCS#8 keys encrypted with AES-256-GCM under a master secret. */
export class EncryptedFileKeyStore implements KeyStore {
  constructor(private readonly directory: string, private readonly masterSecret: string) {
    if (masterSecret.length < 32) throw new Error('SIGNING_MASTER_KEY must contain at least 32 characters');
  }

  async has(name: KeyName): Promise<boolean> {
    try {
      await readFile(this.path(name));
      return true;
    } catch (error) {
      if (isMissing(error)) return false;
      throw error;
    }
  }

  async generate(name: KeyName): Promise<Buffer> {
    if (await this.has(name)) throw new Error(`Key "${name}" already exists`);
    const { privateKey, publicKey } = await promisify(generateKeyPair)('rsa', {
      modulusLength: 2048,
      privateKeyEncoding: { type: 'pkcs8', format: 'der' },
      publicKeyEncoding: { type: 'spki', format: 'der' },
    });
    const salt = randomBytes(16);
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.wrappingKey(salt), iv).setAAD(Buffer.from(name));
    const data = Buffer.concat([cipher.update(privateKey), cipher.final()]);
    const file: EncryptedKeyFile = {
      version: 1, salt: salt.toString('base64'), iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64'),
    };
    await mkdir(this.directory, { recursive: true });
    await writeFile(`${this.path(name)}.tmp`, JSON.stringify(file), { mode: 0o600 });
    await rename(`${this.path(name)}.tmp`, this.path(name));
    return publicKey;
  }

  async sign(name: KeyName, data: Buffer): Promise<Buffer> {
    const file = JSON.parse(await readFile(this.path(name), 'utf8')) as EncryptedKeyFile;
    const decipher = createDecipheriv('aes-256-gcm', this.wrappingKey(Buffer.from(file.salt, 'base64')), Buffer.from(file.iv, 'base64'), { authTagLength: 16 })
      .setAAD(Buffer.from(name)).setAuthTag(Buffer.from(file.tag, 'base64'));
    const pkcs8 = Buffer.concat([decipher.update(Buffer.from(file.data, 'base64')), decipher.final()]);
    try {
      return sign('RSA-SHA256', data, createPrivateKey({ key: pkcs8, format: 'der', type: 'pkcs8' }));
    } finally {
      pkcs8.fill(0);
    }
  }

  private wrappingKey(salt: Buffer): Buffer {
    return scryptSync(this.masterSecret, salt, 32);
  }

  private path(name: KeyName): string {
    return join(this.directory, `${name}.key.json`);
  }
}
