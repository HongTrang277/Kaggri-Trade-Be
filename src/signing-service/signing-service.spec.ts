import { createPrivateKey, generateKeyPairSync, verify, X509Certificate } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isIssuedBy, readCertificate } from '../signing-core/certificates.js';
import { buildSignedAttributes } from '../signing-core/cms.js';
import { createSigningService } from './signing-service.app.js';

describe('signing service', () => {
  const token = 't'.repeat(40);
  const masterKey = 'm'.repeat(40);
  let directory: string;
  let app: INestApplication;
  const call = (method: 'get' | 'post', path: string, bearer = token) => request(app.getHttpServer())[method](`/internal/${path}`).set('Authorization', `Bearer ${bearer}`);
  const start = async (key = masterKey) => {
    const service = await createSigningService({ directory, masterKey: key, token });
    await service.init();
    return service;
  };

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), 'kaggri-signing-'));
    app = await start();
  });
  afterAll(async () => {
    await app.close();
    await rm(directory, { recursive: true, force: true });
  });

  it('rejects callers without the service token', async () => {
    await call('get', 'certificates', 'wrong').expect(401);
    await request(app.getHttpServer()).post('/internal/platform/sign').send({}).expect(401);
  });

  it('issues a certificate for a public key and never receives a private key', async () => {
    const { publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const spki = publicKey.export({ format: 'der', type: 'spki' });
    const body = { commonName: 'Nguyễn Văn Ấn', organization: 'HTX Cầu Đất', publicKey: spki.toString('base64'), actor: 'user-1' };
    const certificate = Buffer.from((await call('post', 'certificates').send(body).expect(201)).body.certificate, 'base64');
    const root = Buffer.from((await call('get', 'certificates').expect(200)).body.root, 'base64');
    expect(isIssuedBy(certificate, root)).toBe(true);
    expect(readCertificate(certificate)).toMatchObject({ commonName: 'Nguyễn Văn Ấn', organization: 'HTX Cầu Đất' });
    await call('post', 'certificates').send({ ...body, privateKey: 'secret' }).expect(400);
  });

  it('refuses weak keys', async () => {
    const { publicKey } = generateKeyPairSync('rsa', { modulusLength: 1024 });
    await call('post', 'certificates').send({ commonName: 'A', organization: 'B', publicKey: publicKey.export({ format: 'der', type: 'spki' }).toString('base64'), actor: 'u' }).expect(400);
  });

  it('uses the Kaggri key only for data bound to the Kaggri certificate, and records it', async () => {
    const platform = Buffer.from((await call('get', 'certificates')).body.platform, 'base64');
    const attributes = buildSignedAttributes(Buffer.alloc(32, 1), platform);
    const { signature } = (await call('post', 'platform/sign').send({ signedAttributes: attributes.toString('base64'), actor: 'admin-1', reference: 'doc-1' }).expect(200)).body;
    expect(verify('RSA-SHA256', attributes, new X509Certificate(platform).publicKey, Buffer.from(signature, 'base64'))).toBe(true);
    await call('post', 'platform/sign').send({ signedAttributes: Buffer.from('anything').toString('base64'), actor: 'admin-1', reference: 'doc-1' }).expect(400);
    const audit = (await readFile(join(directory, 'audit.jsonl'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
    expect(audit.filter((item) => item.action === 'PLATFORM_KEY_USED')).toMatchObject([{ actor: 'admin-1', reference: 'doc-1' }]);
  });

  it('keeps the same identity after a restart and refuses a wrong master key', async () => {
    const before = (await call('get', 'certificates')).body;
    const again = await start();
    expect((await request(again.getHttpServer()).get('/internal/certificates').set('Authorization', `Bearer ${token}`)).body).toEqual(before);
    await again.close();
    const wrong = await start('x'.repeat(40));
    const attributes = buildSignedAttributes(Buffer.alloc(32, 1), Buffer.from(before.platform, 'base64'));
    await request(wrong.getHttpServer()).post('/internal/platform/sign').set('Authorization', `Bearer ${token}`)
      .send({ signedAttributes: attributes.toString('base64'), actor: 'a', reference: 'r' }).expect(400);
    await wrong.close();
  });

  it('stores no readable private key', async () => {
    for (const file of await readdir(join(directory, 'keys'))) {
      const content = JSON.parse(await readFile(join(directory, 'keys', file), 'utf8'));
      expect(Object.keys(content).sort()).toEqual(['data', 'iv', 'salt', 'tag', 'version']);
      expect(() => createPrivateKey({ key: Buffer.from(content.data, 'base64'), format: 'der', type: 'pkcs8' })).toThrow();
    }
  });

  it('revokes once and keeps the first revocation time', async () => {
    const { publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const { certificate } = (await call('post', 'certificates').send({ commonName: 'A', organization: 'B', publicKey: publicKey.export({ format: 'der', type: 'spki' }).toString('base64'), actor: 'u' })).body;
    const { serialNumber } = readCertificate(Buffer.from(certificate, 'base64'));
    const revoke = () => call('post', 'certificates/revoke').send({ serialNumber, reason: 'Mất máy', actor: 'u' }).expect(200);
    const first = (await revoke()).body.revokedAt;
    expect((await revoke()).body.revokedAt).toBe(first);
    await call('post', 'certificates/revoke').send({ serialNumber: 'abc', reason: 'x', actor: 'u' }).expect(400);
    expect((await call('get', 'revocation-list').expect(200)).body.crl.length).toBeGreaterThan(100);
  });

  it('revokes a certificate that another copy of the service issued with the shared CA key', async () => {
    const before = (await call('get', 'revocation-list').expect(200)).body.crl;
    const serialNumber = '0a1b2c3d4e5f60718293a4b5c6d7e8f9';
    const { revokedAt } = (await call('post', 'certificates/revoke').send({ serialNumber, reason: 'Thay bằng chữ ký số mới', actor: 'u' }).expect(200)).body;
    expect(Number.isNaN(Date.parse(revokedAt))).toBe(false);
    const register = JSON.parse(await readFile(join(directory, 'register.json'), 'utf8'));
    expect(register).toContainEqual(expect.objectContaining({ serialNumber, external: true, revokedAt }));
    expect((await call('get', 'revocation-list').expect(200)).body.crl.length).toBeGreaterThan(before.length);
  });
});
