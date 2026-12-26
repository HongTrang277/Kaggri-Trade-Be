import { generateKeyPairSync, type KeyObject, sign } from 'node:crypto';
import { PDFDocument } from '@cantoo/pdf-lib';
import { beforeAll, describe, expect, it } from 'vitest';
import { type CertificateSubject, isIssuedBy, issueCertificate, readCertificate } from './certificates.js';
import { assembleCms, buildSignedAttributes } from './cms.js';
import { markdownBlocks, renderSignableDocument, SIGNATURE_SLOTS, type SignerSlot } from './document-pdf.js';
import { countPages, embedSignature, prepareSignature } from './pdf-signature.js';
import { UnicodeFont } from './unicode-font.js';
import { verifyPdf } from './verify-pdf.js';

const DAY = 86_400_000;
const NOW = new Date(Math.floor(Date.now() / 1000) * 1000);
interface Party { key: KeyObject; certificate: Buffer }

const keyPair = () => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  return { key: privateKey, spki: publicKey.export({ format: 'der', type: 'spki' }) };
};
const signWith = (key: KeyObject) => (data: Buffer) => Promise.resolve(sign('RSA-SHA256', data, key));

async function authority(): Promise<Party> {
  const { key, spki } = keyPair();
  return { key, certificate: await issueCertificate({
    subject: { commonName: 'Test CA', organization: 'Test' }, publicKeySpki: spki, notBefore: new Date(+NOW - DAY), notAfter: new Date(+NOW + 100 * DAY), sign: signWith(key),
  }) };
}
async function party(ca: Party, subject: CertificateSubject, notAfter = new Date(+NOW + DAY)): Promise<Party> {
  const { key, spki } = keyPair();
  return { key, certificate: await issueCertificate({
    subject, publicKeySpki: spki, notBefore: new Date(+NOW - 2 * DAY), notAfter, issuerCertificate: ca.certificate, sign: signWith(ca.key),
  }) };
}
async function signPdf(pdf: Buffer, slot: SignerSlot, signer: Party, chain: Buffer, signingTime = NOW): Promise<Buffer> {
  const prepared = await prepareSignature({
    pdf, ...SIGNATURE_SLOTS[slot], pageIndex: await countPages(pdf) - 1, appearance: ['ĐÃ KÝ SỐ', 'Nguyễn Thị Hường'], signerName: 'Nguyễn Thị Hường', reason: 'Đồng ý', signingTime,
  });
  const signedAttributes = buildSignedAttributes(prepared.digest, signer.certificate);
  return embedSignature(prepared.pdf, prepared.byteRange, assembleCms({
    signedAttributes, signature: sign('RSA-SHA256', signedAttributes, signer.key), signerCertificate: signer.certificate, chain: [chain],
  }));
}
/** Appends a real incremental update that writes new text on page 1. */
async function rewriteFirstPage(pdf: Buffer): Promise<Buffer> {
  const document = await PDFDocument.load(pdf, { updateMetadata: false });
  const snapshot = document.takeSnapshot();
  const page = document.getPages()[0]!;
  (await UnicodeFont.embed(document)).draw(page, 'Hoa hồng 90%', 45, 400, 20);
  snapshot.markRefForSave(page.ref);
  return Buffer.concat([pdf, Buffer.from(await document.saveIncremental(snapshot, { useObjectStreams: false }))]);
}

describe('digital signatures in PDF', () => {
  let ca: Party;
  let vendor: Party;
  let platform: Party;
  let original: Buffer;
  let vendorSigned: Buffer;
  let bothSigned: Buffer;
  const verify = (pdf: Buffer, revokedAt?: (serial: string) => Date | undefined) =>
    verifyPdf(pdf, { trustedRoots: [ca.certificate], ...(revokedAt ? { revokedAt } : {}) });
  const problems = async (pdf: Buffer, revokedAt?: (serial: string) => Date | undefined) => (await verify(pdf, revokedAt)).signatures.map((item) => item.problems);

  beforeAll(async () => {
    ca = await authority();
    vendor = await party(ca, { commonName: 'Nguyễn Thị Hường', organization: 'HTX Nông sản Đà Lạt' });
    platform = await party(ca, { commonName: 'Kaggri', organization: 'Kaggri' });
    original = await renderSignableDocument({ title: 'Thỏa thuận', reference: 'KAG-1', blocks: markdownBlocks('# Điều khoản\n\n- Hoa hồng: **5%**') });
    vendorSigned = await signPdf(original, 'VENDOR', vendor, ca.certificate);
    bothSigned = await signPdf(vendorSigned, 'PLATFORM', platform, ca.certificate);
  });

  it('keeps the first signature valid after the second party signs', async () => {
    expect(bothSigned.subarray(0, vendorSigned.length).equals(vendorSigned)).toBe(true);
    const report = await verify(bothSigned);
    expect(report).toMatchObject({ status: 'VALID', coversWholeFile: true });
    expect(report.signatures.map((item) => [item.fieldName, item.signerName, item.organization, item.valid])).toEqual([
      ['VendorSignature', 'Nguyễn Thị Hường', 'HTX Nông sản Đà Lạt', true],
      ['PlatformSignature', 'Kaggri', 'Kaggri', true],
    ]);
    expect(report.signatures[0]!.signedAt).toBe(NOW.toISOString());
  });

  it('detects a single changed byte anywhere before the signature', async () => {
    for (const offset of [100, Math.floor(original.length / 2), original.length - 20]) {
      const tampered = Buffer.from(bothSigned);
      tampered[offset]! ^= 1;
      const report = await verify(tampered);
      expect(report.status).not.toBe('VALID');
    }
  });

  it('detects a signature value that was altered', async () => {
    const text = vendorSigned.toString('latin1');
    const certificateEnd = text.indexOf('/Contents <') + 11;
    const lastDigit = text.slice(certificateEnd).search(/0{100}/) + certificateEnd - 20;
    const tampered = Buffer.from(vendorSigned);
    tampered.write(text[lastDigit] === 'a' ? 'b' : 'a', lastDigit, 'latin1');
    expect((await verify(tampered)).status).toBe('INVALID');
  });

  it('detects content added after the last signature', async () => {
    expect(await problems(Buffer.concat([bothSigned, Buffer.from('\n% extra\n')]))).toEqual([[], ['CHANGED_AFTER_SIGNING']]);
    expect(await problems(await rewriteFirstPage(bothSigned))).toEqual([[], ['CHANGED_AFTER_SIGNING']]);
  });

  it('detects text rewritten between the two signatures', async () => {
    const forged = await signPdf(await rewriteFirstPage(vendorSigned), 'PLATFORM', platform, ca.certificate);
    expect(await problems(forged)).toEqual([['CHANGED_AFTER_SIGNING'], []]);
  });

  it('reports the real signing order', async () => {
    const reversed = await signPdf(await signPdf(original, 'PLATFORM', platform, ca.certificate), 'VENDOR', vendor, ca.certificate);
    expect((await verify(reversed)).signatures.map((item) => item.fieldName)).toEqual(['PlatformSignature', 'VendorSignature']);
  });

  it('rejects a certificate from another authority with the same names', async () => {
    const otherCa = await authority();
    const impostor = await party(otherCa, { commonName: 'Nguyễn Thị Hường', organization: 'HTX Nông sản Đà Lạt' });
    expect(isIssuedBy(impostor.certificate, ca.certificate)).toBe(false);
    expect(await problems(await signPdf(original, 'VENDOR', impostor, otherCa.certificate))).toEqual([['CERTIFICATE_UNTRUSTED']]);
  });

  it('rejects a signature made after the certificate expired', async () => {
    const expired = await party(ca, { commonName: 'Hết hạn', organization: 'Test' }, new Date(+NOW - DAY));
    expect(await problems(await signPdf(original, 'VENDOR', expired, ca.certificate))).toEqual([['CERTIFICATE_NOT_VALID_AT_SIGNING']]);
  });

  it('rejects signatures made after revocation and keeps earlier ones', async () => {
    const serial = readCertificate(vendor.certificate).serialNumber;
    expect(await problems(vendorSigned, (item) => (item === serial ? new Date(+NOW - 1000) : undefined))).toEqual([['CERTIFICATE_REVOKED']]);
    expect(await problems(vendorSigned, (item) => (item === serial ? new Date(+NOW + 1000) : undefined))).toEqual([[]]);
  });

  it('rejects a signature made with a key that does not match the certificate', async () => {
    const mixed: Party = { key: platform.key, certificate: vendor.certificate };
    expect(await problems(await signPdf(original, 'VENDOR', mixed, ca.certificate))).toEqual([['SIGNATURE_INVALID']]);
  });

  it('distinguishes unsigned and unreadable files', async () => {
    expect((await verify(original)).status).toBe('UNSIGNED');
    expect((await verify(Buffer.from('%PDF-1.7 broken'))).status).toBe('UNREADABLE');
  });
});

describe('UnicodeFont', () => {
  it('covers basic Latin and Vietnamese letters in the same line', async () => {
    const font = await UnicodeFont.embed(await PDFDocument.create());
    const text = 'Thỏa thuận hợp tác: ĐƠN VỊ Ưu đãi 1.250.000 ₫ (ABC xyz)';
    expect(font.runs(text).map((run) => run.text).join('')).toBe(text);
    expect(font.runs('😀')[0]!.text).toBe('?');
  });
  it('wraps long words without losing characters', async () => {
    const font = await UnicodeFont.embed(await PDFDocument.create());
    const word = 'a'.repeat(300);
    const lines = font.wrap(word, 10, 200);
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.join('')).toBe(word);
  });
});
