import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AppException } from '../../common/errors/app.exception.js';
import { ErrorCode } from '../../common/errors/error-code.js';

const TIMEOUT_MS = 10_000;
const pemToDer = (pem: string): Buffer => Buffer.from(pem.replace(/-----[^-]+-----|\s/g, ''), 'base64');

/** Talks to the separate process that owns the demo CA key and Kaggri's signing key. */
@Injectable()
export class SigningServiceClient {
  private readonly logger = new Logger(SigningServiceClient.name);
  private readonly url: string | undefined;
  private readonly token: string | undefined;
  private readonly rootPath: string | undefined;
  private root: Buffer | undefined;

  constructor(config: ConfigService) {
    this.url = config.get<string>('SIGNING_SERVICE_URL')?.trim().replace(/\/$/, '') || undefined;
    this.token = config.get<string>('SIGNING_SERVICE_TOKEN')?.trim() || undefined;
    this.rootPath = config.get<string>('SIGNING_CA_CERTIFICATE')?.trim() || undefined;
  }

  get configured(): boolean {
    return !!(this.url && this.token && this.rootPath);
  }

  /** The trust anchor comes from local configuration, never from the service's own answer. */
  async trustedRoot(): Promise<Buffer> {
    if (!this.rootPath) this.notConfigured();
    if (!this.root) {
      try {
        this.root = pemToDer(await readFile(resolve(this.rootPath), 'utf8'));
      } catch (error) {
        this.logger.error('Cannot read SIGNING_CA_CERTIFICATE', error instanceof Error ? error.message : undefined);
        this.unavailable();
      }
    }
    return this.root;
  }

  async platformCertificate(): Promise<Buffer> {
    return Buffer.from((await this.call<{ platform: string }>('GET', 'certificates')).platform, 'base64');
  }

  async issueCertificate(input: { commonName: string; organization: string; publicKey: Buffer; actor: string }): Promise<Buffer> {
    const result = await this.call<{ certificate: string }>('POST', 'certificates', { ...input, publicKey: input.publicKey.toString('base64') });
    return Buffer.from(result.certificate, 'base64');
  }

  async revokeCertificate(serialNumber: string, reason: string, actor: string): Promise<Date> {
    return new Date((await this.call<{ revokedAt: string }>('POST', 'certificates/revoke', { serialNumber, reason, actor })).revokedAt);
  }

  async signAsPlatform(signedAttributes: Buffer, actor: string, reference: string): Promise<Buffer> {
    const result = await this.call<{ signature: string }>('POST', 'platform/sign', { signedAttributes: signedAttributes.toString('base64'), actor, reference });
    return Buffer.from(result.signature, 'base64');
  }

  async revocationList(): Promise<Buffer> {
    return Buffer.from((await this.call<{ crl: string }>('GET', 'revocation-list')).crl, 'base64');
  }

  private async call<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
    if (!this.configured) this.notConfigured();
    let response: Response;
    try {
      response = await fetch(`${this.url}/internal/${path}`, {
        method,
        headers: { authorization: `Bearer ${this.token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      this.logger.error(`Signing service is unreachable (${path})`, error instanceof Error ? error.message : undefined);
      this.unavailable();
    }
    if (!response.ok) {
      this.logger.error(`Signing service rejected ${path}: ${response.status} ${(await response.text()).slice(0, 300)}`);
      this.unavailable();
    }
    return await response.json() as T;
  }

  private notConfigured(): never {
    throw new AppException(ErrorCode.SIGNING_NOT_CONFIGURED, 'Hệ thống chưa cấu hình máy chủ ký số', HttpStatus.SERVICE_UNAVAILABLE);
  }

  private unavailable(): never {
    throw new AppException(ErrorCode.SIGNING_SERVICE_UNAVAILABLE, 'Máy chủ ký số chưa sẵn sàng. Vui lòng thử lại sau.', HttpStatus.SERVICE_UNAVAILABLE);
  }
}
