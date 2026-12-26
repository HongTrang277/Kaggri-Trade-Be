import { createHash, createPublicKey, randomBytes, verify as verifySignature, X509Certificate } from 'node:crypto';
import * as asn1js from 'asn1js';
import * as pkijs from 'pkijs';

const OID = {
  sha256WithRsa: '1.2.840.113549.1.1.11',
  commonName: '2.5.4.3',
  country: '2.5.4.6',
  organization: '2.5.4.10',
  organizationalUnit: '2.5.4.11',
  basicConstraints: '2.5.29.19',
  keyUsage: '2.5.29.15',
  subjectKeyIdentifier: '2.5.29.14',
  authorityKeyIdentifier: '2.5.29.35',
  crlNumber: '2.5.29.20',
} as const;

/** Signs bytes with RSA PKCS#1 v1.5 + SHA-256. The key itself never leaves its owner. */
export type SignCallback = (data: Buffer) => Promise<Buffer>;

export interface CertificateSubject {
  commonName: string;
  organization: string;
  organizationalUnit?: string;
}

export interface RevokedEntry {
  serialNumber: string;
  revokedAt: Date;
}

export const toArrayBuffer = (data: Uint8Array): ArrayBuffer => new Uint8Array(data).buffer;
export const derToPem = (der: Buffer, label: string): string =>
  `-----BEGIN ${label}-----\n${der.toString('base64').match(/.{1,64}/g)!.join('\n')}\n-----END ${label}-----\n`;
export const certificateFingerprint = (der: Buffer): string => createHash('sha256').update(der).digest('hex');

const nameAttribute = (type: string, value: string) =>
  new pkijs.AttributeTypeAndValue({
    type,
    value: type === OID.country ? new asn1js.PrintableString({ value }) : new asn1js.Utf8String({ value }),
  });

function fillName(name: pkijs.RelativeDistinguishedNames, subject: CertificateSubject): void {
  name.typesAndValues.push(nameAttribute(OID.country, 'VN'), nameAttribute(OID.organization, subject.organization));
  if (subject.organizationalUnit) name.typesAndValues.push(nameAttribute(OID.organizationalUnit, subject.organizationalUnit));
  name.typesAndValues.push(nameAttribute(OID.commonName, subject.commonName));
}

const sha256WithRsa = () =>
  new pkijs.AlgorithmIdentifier({ algorithmId: OID.sha256WithRsa, algorithmParams: new asn1js.Null() });

function readPublicKey(spki: Buffer): { info: pkijs.PublicKeyInfo; keyIdentifier: ArrayBuffer } {
  const info = pkijs.PublicKeyInfo.fromBER(toArrayBuffer(spki));
  const bits = info.subjectPublicKey.valueBlock.valueHexView;
  return { info, keyIdentifier: toArrayBuffer(createHash('sha1').update(bits).digest()) };
}

const extension = (extnID: string, critical: boolean, value: asn1js.BaseBlock) =>
  new pkijs.Extension({ extnID, critical, extnValue: value.toBER(false) });

export interface IssueCertificateInput {
  subject: CertificateSubject;
  publicKeySpki: Buffer;
  notBefore: Date;
  notAfter: Date;
  /** Leave out to create the self-signed root. */
  issuerCertificate?: Buffer;
  /** Signs with the issuer's key. */
  sign: SignCallback;
}

export async function issueCertificate(input: IssueCertificateInput): Promise<Buffer> {
  const isRoot = !input.issuerCertificate;
  const certificate = new pkijs.Certificate();
  certificate.version = 2;
  const serial = randomBytes(16);
  serial[0] = (serial[0]! & 0x7f) | 0x40; // positive and always 16 bytes
  certificate.serialNumber = new asn1js.Integer({ valueHex: toArrayBuffer(serial) });
  fillName(certificate.subject, input.subject);

  const { info, keyIdentifier } = readPublicKey(input.publicKeySpki);
  certificate.subjectPublicKeyInfo = info;
  let issuerKeyIdentifier = keyIdentifier;
  if (input.issuerCertificate) {
    const issuer = pkijs.Certificate.fromBER(toArrayBuffer(input.issuerCertificate));
    certificate.issuer = issuer.subject;
    issuerKeyIdentifier = readPublicKey(Buffer.from(issuer.subjectPublicKeyInfo.toSchema().toBER(false))).keyIdentifier;
  } else {
    fillName(certificate.issuer, input.subject);
  }
  certificate.notBefore.value = input.notBefore;
  certificate.notAfter.value = input.notAfter;

  // keyCertSign + cRLSign for the root; digitalSignature + nonRepudiation for a signer.
  const usage = isRoot ? { bits: 0b00000110, unused: 1 } : { bits: 0b11000000, unused: 6 };
  certificate.extensions = [
    extension(OID.basicConstraints, true, new pkijs.BasicConstraints({ cA: isRoot }).toSchema()),
    extension(OID.keyUsage, true, new asn1js.BitString({ valueHex: new Uint8Array([usage.bits]).buffer, unusedBits: usage.unused })),
    extension(OID.subjectKeyIdentifier, false, new asn1js.OctetString({ valueHex: keyIdentifier })),
    extension(OID.authorityKeyIdentifier, false,
      new pkijs.AuthorityKeyIdentifier({ keyIdentifier: new asn1js.OctetString({ valueHex: issuerKeyIdentifier }) }).toSchema()),
  ];
  certificate.signature = sha256WithRsa();
  certificate.signatureAlgorithm = sha256WithRsa();
  const tbs = Buffer.from(certificate.encodeTBS().toBER(false));
  certificate.tbsView = new Uint8Array(tbs);
  certificate.signatureValue = new asn1js.BitString({ valueHex: toArrayBuffer(await input.sign(tbs)) });
  return Buffer.from(certificate.toSchema(true).toBER(false));
}

/** pkijs only exposes the bytes to sign to subclasses. */
class RevocationList extends pkijs.CertificateRevocationList {
  toBeSigned(): Buffer {
    return Buffer.from(this.encodeTBS().toBER(false));
  }
}

export async function issueRevocationList(input: {
  issuerCertificate: Buffer; revoked: RevokedEntry[]; thisUpdate: Date; nextUpdate: Date; sign: SignCallback;
}): Promise<Buffer> {
  const issuer = pkijs.Certificate.fromBER(toArrayBuffer(input.issuerCertificate));
  const list = new RevocationList();
  list.version = 1;
  list.issuer = issuer.subject;
  list.thisUpdate = new pkijs.Time({ type: 0, value: input.thisUpdate });
  list.nextUpdate = new pkijs.Time({ type: 0, value: input.nextUpdate });
  if (input.revoked.length) {
    list.revokedCertificates = input.revoked.map((entry) => new pkijs.RevokedCertificate({
      userCertificate: new asn1js.Integer({ valueHex: toArrayBuffer(Buffer.from(entry.serialNumber, 'hex')) }),
      revocationDate: new pkijs.Time({ type: 0, value: entry.revokedAt }),
    }));
  }
  const issuerKey = readPublicKey(Buffer.from(issuer.subjectPublicKeyInfo.toSchema().toBER(false)));
  list.crlExtensions = new pkijs.Extensions({ extensions: [
    extension(OID.authorityKeyIdentifier, false,
      new pkijs.AuthorityKeyIdentifier({ keyIdentifier: new asn1js.OctetString({ valueHex: issuerKey.keyIdentifier }) }).toSchema()),
    extension(OID.crlNumber, false, new asn1js.Integer({ value: Math.floor(input.thisUpdate.getTime() / 1000) })),
  ] });
  list.signature = sha256WithRsa();
  list.signatureAlgorithm = sha256WithRsa();
  const tbs = list.toBeSigned();
  list.tbsView = new Uint8Array(tbs);
  list.signatureValue = new asn1js.BitString({ valueHex: toArrayBuffer(await input.sign(tbs)) });
  return Buffer.from(list.toSchema(true).toBER(false));
}

export interface CertificateDetails {
  commonName: string;
  organization: string;
  serialNumber: string;
  fingerprint: string;
  notBefore: Date;
  notAfter: Date;
}

export function readCertificate(der: Buffer): CertificateDetails {
  const certificate = new X509Certificate(der);
  const parsed = pkijs.Certificate.fromBER(toArrayBuffer(der));
  const field = (type: string): string =>
    String(parsed.subject.typesAndValues.find((item) => item.type === type)?.value.valueBlock.value ?? '');
  return {
    commonName: field(OID.commonName),
    organization: field(OID.organization),
    serialNumber: certificate.serialNumber.toLowerCase(),
    fingerprint: certificateFingerprint(der),
    notBefore: new Date(certificate.validFrom),
    notAfter: new Date(certificate.validTo),
  };
}

/** True when `certificate` was issued directly by `root` and may be used to sign documents. */
export function isIssuedBy(certificateDer: Buffer, rootDer: Buffer): boolean {
  try {
    const certificate = new X509Certificate(certificateDer);
    const root = new X509Certificate(rootDer);
    if (!root.ca || certificate.ca || !certificate.checkIssued(root) || !certificate.verify(root.publicKey)) return false;
    const usage = pkijs.Certificate.fromBER(toArrayBuffer(certificateDer)).extensions?.find((item) => item.extnID === OID.keyUsage);
    const bits = usage?.parsedValue as asn1js.BitString | undefined;
    return !!bits && (bits.valueBlock.valueHexView[0]! & 0b01000000) !== 0;
  } catch {
    return false;
  }
}

/** Accepts only RSA public keys of a sensible size and re-encodes them. */
export function normalizePublicKey(spki: Buffer): Buffer {
  const key = createPublicKey({ key: spki, format: 'der', type: 'spki' });
  const bits = key.asymmetricKeyDetails?.modulusLength ?? 0;
  if (key.asymmetricKeyType !== 'rsa' || bits < 2048 || bits > 4096) throw new Error('An RSA public key of 2048 to 4096 bits is required');
  return key.export({ format: 'der', type: 'spki' });
}

export function verifyRsaSha256(publicKeySpki: Buffer, data: Buffer, signature: Buffer): boolean {
  try {
    return verifySignature('RSA-SHA256', data, createPublicKey({ key: publicKeySpki, format: 'der', type: 'spki' }), signature);
  } catch {
    return false;
  }
}
