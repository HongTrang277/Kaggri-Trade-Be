import { createHash, generateKeyPairSync, type KeyObject, randomBytes, sign } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createSigningService } from '../src/signing-service/signing-service.app.js';

/** Starts a real signing service with throwaway keys and points the backend's environment at it. */
export async function startSigningService(): Promise<{ stop: () => Promise<void> }> {
  const directory = await mkdtemp(join(tmpdir(), 'kaggri-signing-e2e-'));
  const token = randomBytes(32).toString('hex');
  const service = await createSigningService({ directory, masterKey: randomBytes(32).toString('hex'), token });
  await service.listen(0, '127.0.0.1');
  process.env.SIGNING_SERVICE_URL = `http://127.0.0.1:${(service.getHttpServer().address() as AddressInfo).port}`;
  process.env.SIGNING_SERVICE_TOKEN = token;
  process.env.SIGNING_CA_CERTIFICATE = join(directory, 'ca.pem');
  return { stop: async () => { await service.close(); await rm(directory, { recursive: true, force: true }); } };
}

/** Does what the vendor's browser does: keeps the private key and sends only signatures. */
export class VendorSigner {
  private readonly key: KeyObject;
  readonly publicKey: Buffer;

  constructor(private readonly app: INestApplication, private readonly token: string, private readonly userId: string, private readonly password: string) {
    const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
    this.key = pair.privateKey;
    this.publicKey = pair.publicKey.export({ format: 'der', type: 'spki' });
  }

  sign(data: Buffer): string {
    return sign('RSA-SHA256', data, this.key).toString('base64');
  }

  enrolment(changes: Record<string, string> = {}) {
    const issuedAt = new Date().toISOString();
    const statement = ['KAGGRI-SIGNING-ENROLMENT-V1', this.userId, issuedAt, createHash('sha256').update(this.publicKey).digest('hex')].join('\n');
    return { password: this.password, publicKey: this.publicKey.toString('base64'), issuedAt, proof: this.sign(Buffer.from(statement)), ...changes };
  }

  enrol(changes: Record<string, string> = {}) {
    return request(this.app.getHttpServer()).post('/api/v1/signing/certificate').set('Authorization', `Bearer ${this.token}`).send(this.enrolment(changes));
  }

  async openSession(documentId: string): Promise<{ id: string; signedAttributes: string }> {
    return (await request(this.app.getHttpServer()).post(`/api/v1/signing/documents/${documentId}/sessions`).set('Authorization', `Bearer ${this.token}`).expect(201)).body.data;
  }

  complete(session: { id: string; signedAttributes: string }) {
    return request(this.app.getHttpServer()).post(`/api/v1/signing/sessions/${session.id}/complete`).set('Authorization', `Bearer ${this.token}`)
      .send({ consent: true, signature: this.sign(Buffer.from(session.signedAttributes, 'base64')) });
  }
}

export async function signAsKaggri(app: INestApplication, token: string, password: string, documentId: string) {
  const session = (await request(app.getHttpServer()).post(`/api/v1/signing/documents/${documentId}/sessions`).set('Authorization', `Bearer ${token}`).expect(201)).body.data;
  return request(app.getHttpServer()).post(`/api/v1/signing/sessions/${session.id}/complete`).set('Authorization', `Bearer ${token}`).send({ consent: true, password });
}
