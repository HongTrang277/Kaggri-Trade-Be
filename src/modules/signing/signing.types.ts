import type { Prisma } from '../../generated/prisma/client.js';
import type { AgreementSignerRole } from '../../generated/prisma/enums.js';

export interface RequestEvidence {
  requestId?: string;
  ipAddress?: string;
  userAgent?: string;
}

export interface SigningEvent {
  documentId: string;
  vendorAgreementId: string | null;
  debtAgreementId: string | null;
  signerRole: AgreementSignerRole;
  signerUserId: string;
  /** Hash of the file the signer agreed to. */
  documentHash: string;
  evidence: RequestEvidence;
}

export interface DocumentSignedEvent extends SigningEvent {
  fileKey: string;
  fileHash: string;
  signedAt: Date;
  /** True once both parties have signed. */
  completed: boolean;
}

/** Lets the module that owns the business record update it in the same transaction as the signature. */
export interface SigningOutcomeHandler {
  sessionCreated?(tx: Prisma.TransactionClient, event: SigningEvent): Promise<void>;
  signed(tx: Prisma.TransactionClient, event: DocumentSignedEvent): Promise<void>;
}

export type SigningDocumentKind = 'VENDOR_AGREEMENT' | 'DEBT_AGREEMENT';
