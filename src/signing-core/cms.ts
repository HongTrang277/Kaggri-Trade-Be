import { createHash, timingSafeEqual, X509Certificate } from 'node:crypto';
import * as asn1js from 'asn1js';
import * as pkijs from 'pkijs';
import { toArrayBuffer, verifyRsaSha256 } from './certificates.js';

const OID = {
  data: '1.2.840.113549.1.7.1',
  signedData: '1.2.840.113549.1.7.2',
  contentType: '1.2.840.113549.1.9.3',
  messageDigest: '1.2.840.113549.1.9.4',
  signingCertificateV2: '1.2.840.113549.1.9.16.2.47',
  sha256: '2.16.840.1.101.3.4.2.1',
  rsaEncryption: '1.2.840.113549.1.1.1',
  sha256WithRsa: '1.2.840.113549.1.1.11',
} as const;

const sha256 = (data: Uint8Array): Buffer => createHash('sha256').update(data).digest();
const same = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && timingSafeEqual(a, b);
const attribute = (type: string, value: asn1js.AsnType) =>
  new asn1js.Sequence({ value: [new asn1js.ObjectIdentifier({ value: type }), new asn1js.Set({ value: [value] })] });

/**
 * The exact bytes a signer signs. They bind the document digest to the signer's certificate
 * (CAdES signing-certificate-v2), so the signature cannot be moved to another certificate.
 */
export function buildSignedAttributes(documentDigest: Buffer, signerCertificate: Buffer): Buffer {
  const signingCertificate = new asn1js.Sequence({ value: [new asn1js.Sequence({ value: [
    new asn1js.Sequence({ value: [new asn1js.OctetString({ valueHex: toArrayBuffer(sha256(signerCertificate)) })] }),
  ] })] });
  const encoded = [
    attribute(OID.contentType, new asn1js.ObjectIdentifier({ value: OID.data })),
    attribute(OID.messageDigest, new asn1js.OctetString({ valueHex: toArrayBuffer(documentDigest) })),
    attribute(OID.signingCertificateV2, signingCertificate),
  ].map((item) => Buffer.from(item.toBER(false))).sort(Buffer.compare); // DER orders a SET by its encoded bytes
  const set = new asn1js.Set({ value: encoded.map((item) => asn1js.fromBER(toArrayBuffer(item)).result as asn1js.AsnType) });
  return Buffer.from(set.toBER(false));
}

export function assembleCms(input: { signedAttributes: Buffer; signature: Buffer; signerCertificate: Buffer; chain: Buffer[] }): Buffer {
  const signer = pkijs.Certificate.fromBER(toArrayBuffer(input.signerCertificate));
  const set = asn1js.fromBER(toArrayBuffer(input.signedAttributes)).result as asn1js.Set;
  const algorithm = (algorithmId: string) => new pkijs.AlgorithmIdentifier({ algorithmId, algorithmParams: new asn1js.Null() });
  const signedData = new pkijs.SignedData({
    version: 1,
    digestAlgorithms: [algorithm(OID.sha256)],
    encapContentInfo: new pkijs.EncapsulatedContentInfo({ eContentType: OID.data }),
    certificates: [signer, ...input.chain.map((item) => pkijs.Certificate.fromBER(toArrayBuffer(item)))],
    signerInfos: [new pkijs.SignerInfo({
      version: 1,
      sid: new pkijs.IssuerAndSerialNumber({ issuer: signer.issuer, serialNumber: signer.serialNumber }),
      digestAlgorithm: algorithm(OID.sha256),
      signedAttrs: new pkijs.SignedAndUnsignedAttributes({
        type: 0, attributes: set.valueBlock.value.map((item) => new pkijs.Attribute({ schema: item })),
      }),
      signatureAlgorithm: algorithm(OID.rsaEncryption),
      signature: new asn1js.OctetString({ valueHex: toArrayBuffer(input.signature) }),
    })],
  });
  return Buffer.from(new pkijs.ContentInfo({ contentType: OID.signedData, content: signedData.toSchema(true) }).toSchema().toBER(false));
}

export interface CmsVerification {
  signerCertificate: Buffer | null;
  /** The signed digest equals the digest of the document bytes. */
  digestMatches: boolean;
  /** The signature value is genuine for the signer's public key. */
  signatureValid: boolean;
}

/** `cms` may carry trailing zero padding, as it does inside a PDF. */
export function verifyCms(cms: Buffer, documentDigest: Buffer): CmsVerification {
  const failed: CmsVerification = { signerCertificate: null, digestMatches: false, signatureValid: false };
  try {
    const parsed = asn1js.fromBER(toArrayBuffer(cms));
    if (parsed.offset === -1) return failed;
    const contentInfo = new pkijs.ContentInfo({ schema: parsed.result });
    if (contentInfo.contentType !== OID.signedData) return failed;
    const signedData = new pkijs.SignedData({ schema: contentInfo.content });
    const signerInfo = signedData.signerInfos[0];
    if (signedData.signerInfos.length !== 1 || !signerInfo?.signedAttrs || signedData.encapContentInfo.eContent) return failed;
    if (!(signerInfo.sid instanceof pkijs.IssuerAndSerialNumber)) return failed;
    const { issuer, serialNumber } = signerInfo.sid;
    const certificate = (signedData.certificates ?? []).find((item): item is pkijs.Certificate =>
      item instanceof pkijs.Certificate && item.issuer.isEqual(issuer) && item.serialNumber.isEqual(serialNumber));
    if (!certificate) return failed;
    const signerCertificate = Buffer.from(certificate.toSchema(false).toBER(false));

    const value = (type: string): asn1js.AsnType | undefined => {
      const found = signerInfo.signedAttrs!.attributes.filter((item) => item.type === type);
      return found.length === 1 && found[0]!.values.length === 1 ? found[0]!.values[0] : undefined;
    };
    const contentType = value(OID.contentType);
    const messageDigest = value(OID.messageDigest);
    const digestMatches = signerInfo.digestAlgorithm.algorithmId === OID.sha256
      && messageDigest instanceof asn1js.OctetString
      && same(messageDigest.valueBlock.valueHexView, documentDigest);

    const reference = value(OID.signingCertificateV2);
    const boundToCertificate = reference instanceof asn1js.Sequence
      && Buffer.from(reference.toBER(false)).includes(sha256(signerCertificate));
    const algorithmAllowed = [OID.rsaEncryption, OID.sha256WithRsa].some((item) => item === signerInfo.signatureAlgorithm.algorithmId);
    const signatureValid = algorithmAllowed && boundToCertificate
      && contentType instanceof asn1js.ObjectIdentifier && contentType.getValue() === OID.data
      && verifyRsaSha256(
        new X509Certificate(signerCertificate).publicKey.export({ format: 'der', type: 'spki' }),
        Buffer.from(signerInfo.signedAttrs.encodedValue),
        Buffer.from(signerInfo.signature.valueBlock.valueHexView),
      );
    return { signerCertificate, digestMatches, signatureValid };
  } catch {
    return failed;
  }
}
