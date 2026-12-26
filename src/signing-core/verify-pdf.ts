import { isIssuedBy, readCertificate } from './certificates.js';
import { verifyCms } from './cms.js';
import { onlyAddsSignatures } from './pdf-changes.js';
import { digestByteRange, readSignatures } from './pdf-signature.js';

export type SignatureProblem =
  | 'CONTENT_MODIFIED'
  | 'SIGNATURE_INVALID'
  | 'CERTIFICATE_UNTRUSTED'
  | 'CERTIFICATE_NOT_VALID_AT_SIGNING'
  | 'CERTIFICATE_REVOKED'
  | 'CHANGED_AFTER_SIGNING';

export interface SignatureReport {
  fieldName: string;
  signerName: string;
  organization: string;
  serialNumber: string;
  fingerprint: string;
  signedAt: string | null;
  reason: string;
  valid: boolean;
  problems: SignatureProblem[];
}

export interface PdfReport {
  status: 'VALID' | 'INVALID' | 'UNSIGNED' | 'UNREADABLE';
  /** False when bytes were added after the last signature. */
  coversWholeFile: boolean;
  signatures: SignatureReport[];
}

export interface VerificationOptions {
  trustedRoots: Buffer[];
  /** Serial number (lowercase hex) to the time the certificate was revoked. */
  revokedAt?: (serialNumber: string) => Date | undefined;
}

/** Serial numbers of the certificates used in the file, for looking up revocations. Empty when unreadable. */
export async function readSignerSerials(pdf: Buffer): Promise<string[]> {
  const embedded = await readSignatures(pdf).catch(() => []);
  return embedded.flatMap((item) => {
    const { signerCertificate } = verifyCms(item.cms, digestByteRange(pdf, item.byteRange));
    return signerCertificate ? [readCertificate(signerCertificate).serialNumber] : [];
  });
}

export async function verifyPdf(pdf: Buffer, options: VerificationOptions): Promise<PdfReport> {
  let embedded;
  try {
    embedded = await readSignatures(pdf);
  } catch {
    return { status: 'UNREADABLE', coversWholeFile: false, signatures: [] };
  }
  if (!embedded.length) return { status: 'UNSIGNED', coversWholeFile: false, signatures: [] };

  const endOf = (index: number): number => embedded[index]!.byteRange[2] + embedded[index]!.byteRange[3];
  const coversWholeFile = endOf(embedded.length - 1) === pdf.length;
  const signatures: SignatureReport[] = [];
  for (const [index, item] of embedded.entries()) {
    const problems: SignatureProblem[] = [];
    const cms = verifyCms(item.cms, digestByteRange(pdf, item.byteRange));
    if (!cms.digestMatches) problems.push('CONTENT_MODIFIED');
    if (!cms.signatureValid) problems.push('SIGNATURE_INVALID');
    const certificate = cms.signerCertificate ? readCertificate(cms.signerCertificate) : null;
    if (!cms.signerCertificate || !options.trustedRoots.some((root) => isIssuedBy(cms.signerCertificate!, root))) problems.push('CERTIFICATE_UNTRUSTED');
    if (certificate) {
      const signedAt = item.signedAt?.getTime() ?? NaN;
      if (!(signedAt >= certificate.notBefore.getTime() && signedAt <= certificate.notAfter.getTime())) problems.push('CERTIFICATE_NOT_VALID_AT_SIGNING');
      const revokedAt = options.revokedAt?.(certificate.serialNumber);
      if (revokedAt && !(signedAt < revokedAt.getTime())) problems.push('CERTIFICATE_REVOKED');
    }
    const last = index === embedded.length - 1;
    const untouched = last
      ? coversWholeFile
      : await onlyAddsSignatures(pdf.subarray(0, endOf(index)), pdf.subarray(0, endOf(index + 1))).catch(() => false);
    if (!untouched) problems.push('CHANGED_AFTER_SIGNING');
    signatures.push({
      fieldName: item.fieldName,
      signerName: certificate?.commonName ?? '',
      organization: certificate?.organization ?? '',
      serialNumber: certificate?.serialNumber ?? '',
      fingerprint: certificate?.fingerprint ?? '',
      signedAt: item.signedAt?.toISOString() ?? null,
      reason: item.reason,
      valid: problems.length === 0,
      problems,
    });
  }
  return { status: signatures.every((item) => item.valid) ? 'VALID' : 'INVALID', coversWholeFile, signatures };
}
