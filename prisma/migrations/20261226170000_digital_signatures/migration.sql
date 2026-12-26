-- CreateEnum
CREATE TYPE "SigningDocumentStatus" AS ENUM ('PENDING_VENDOR', 'PENDING_PLATFORM', 'SIGNED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "SigningCertificateStatus" AS ENUM ('ACTIVE', 'REVOKED');

-- AlterTable
ALTER TABLE "vendor_agreements" ALTER COLUMN "status" SET DEFAULT 'PENDING_VENDOR_SIGNATURE';

-- CreateTable
CREATE TABLE "signing_certificates" (
    "id" UUID NOT NULL,
    "userId" UUID,
    "signerRole" "AgreementSignerRole" NOT NULL,
    "commonName" VARCHAR(200) NOT NULL,
    "organization" VARCHAR(200) NOT NULL,
    "serialNumber" VARCHAR(40) NOT NULL,
    "fingerprint" CHAR(64) NOT NULL,
    "certificateDer" BYTEA NOT NULL,
    "status" "SigningCertificateStatus" NOT NULL DEFAULT 'ACTIVE',
    "notBefore" TIMESTAMPTZ(3) NOT NULL,
    "notAfter" TIMESTAMPTZ(3) NOT NULL,
    "revokedAt" TIMESTAMPTZ(3),
    "revocationReason" VARCHAR(200),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "signing_certificates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "signing_documents" (
    "id" UUID NOT NULL,
    "vendorId" UUID NOT NULL,
    "vendorAgreementId" UUID,
    "debtAgreementId" UUID,
    "title" VARCHAR(200) NOT NULL,
    "reference" VARCHAR(80) NOT NULL,
    "status" "SigningDocumentStatus" NOT NULL DEFAULT 'PENDING_VENDOR',
    "originalFileKey" VARCHAR(500) NOT NULL,
    "originalHash" CHAR(64) NOT NULL,
    "currentFileKey" VARCHAR(500) NOT NULL,
    "currentHash" CHAR(64) NOT NULL,
    "completedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "signing_documents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "document_signing_sessions" (
    "id" UUID NOT NULL,
    "documentId" UUID NOT NULL,
    "signerUserId" UUID NOT NULL,
    "signerRole" "AgreementSignerRole" NOT NULL,
    "certificateId" UUID NOT NULL,
    "documentHash" CHAR(64) NOT NULL,
    "preparedFileKey" VARCHAR(500) NOT NULL,
    "byteRange" INTEGER[],
    "signedAttributes" BYTEA NOT NULL,
    "signingTime" TIMESTAMPTZ(3) NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "completedAt" TIMESTAMPTZ(3),
    "revokedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "document_signing_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "document_signatures" (
    "id" UUID NOT NULL,
    "documentId" UUID NOT NULL,
    "sessionId" UUID NOT NULL,
    "signerUserId" UUID NOT NULL,
    "signerRole" "AgreementSignerRole" NOT NULL,
    "certificateId" UUID NOT NULL,
    "inputHash" CHAR(64) NOT NULL,
    "fileKey" VARCHAR(500) NOT NULL,
    "fileHash" CHAR(64) NOT NULL,
    "signedAt" TIMESTAMPTZ(3) NOT NULL,
    "ipAddress" VARCHAR(64),
    "userAgent" VARCHAR(500),
    "requestId" VARCHAR(128),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "document_signatures_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "signing_certificates_serialNumber_key" ON "signing_certificates"("serialNumber");

-- CreateIndex
CREATE UNIQUE INDEX "signing_certificates_fingerprint_key" ON "signing_certificates"("fingerprint");

-- CreateIndex
CREATE INDEX "signing_certificates_userId_status_idx" ON "signing_certificates"("userId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "signing_documents_vendorAgreementId_key" ON "signing_documents"("vendorAgreementId");

-- CreateIndex
CREATE UNIQUE INDEX "signing_documents_debtAgreementId_key" ON "signing_documents"("debtAgreementId");

-- CreateIndex
CREATE UNIQUE INDEX "signing_documents_originalFileKey_key" ON "signing_documents"("originalFileKey");

-- CreateIndex
CREATE UNIQUE INDEX "signing_documents_currentFileKey_key" ON "signing_documents"("currentFileKey");

-- CreateIndex
CREATE INDEX "signing_documents_vendorId_status_idx" ON "signing_documents"("vendorId", "status");

-- CreateIndex
CREATE INDEX "signing_documents_status_createdAt_idx" ON "signing_documents"("status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "document_signing_sessions_preparedFileKey_key" ON "document_signing_sessions"("preparedFileKey");

-- CreateIndex
CREATE INDEX "document_signing_sessions_documentId_signerRole_idx" ON "document_signing_sessions"("documentId", "signerRole");

-- CreateIndex
CREATE INDEX "document_signing_sessions_signerUserId_expiresAt_idx" ON "document_signing_sessions"("signerUserId", "expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "document_signatures_sessionId_key" ON "document_signatures"("sessionId");

-- CreateIndex
CREATE UNIQUE INDEX "document_signatures_fileKey_key" ON "document_signatures"("fileKey");

-- CreateIndex
CREATE UNIQUE INDEX "document_signatures_fileHash_key" ON "document_signatures"("fileHash");

-- CreateIndex
CREATE UNIQUE INDEX "document_signatures_documentId_signerRole_key" ON "document_signatures"("documentId", "signerRole");

-- AddForeignKey
ALTER TABLE "signing_certificates" ADD CONSTRAINT "signing_certificates_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "signing_documents" ADD CONSTRAINT "signing_documents_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "vendor_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "signing_documents" ADD CONSTRAINT "signing_documents_vendorAgreementId_fkey" FOREIGN KEY ("vendorAgreementId") REFERENCES "vendor_agreements"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "signing_documents" ADD CONSTRAINT "signing_documents_debtAgreementId_fkey" FOREIGN KEY ("debtAgreementId") REFERENCES "debt_agreements"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "document_signing_sessions" ADD CONSTRAINT "document_signing_sessions_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "signing_documents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "document_signing_sessions" ADD CONSTRAINT "document_signing_sessions_signerUserId_fkey" FOREIGN KEY ("signerUserId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "document_signing_sessions" ADD CONSTRAINT "document_signing_sessions_certificateId_fkey" FOREIGN KEY ("certificateId") REFERENCES "signing_certificates"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "document_signatures" ADD CONSTRAINT "document_signatures_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "signing_documents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "document_signatures" ADD CONSTRAINT "document_signatures_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "document_signing_sessions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "document_signatures" ADD CONSTRAINT "document_signatures_signerUserId_fkey" FOREIGN KEY ("signerUserId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "document_signatures" ADD CONSTRAINT "document_signatures_certificateId_fkey" FOREIGN KEY ("certificateId") REFERENCES "signing_certificates"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- A signing document belongs to exactly one business record.
ALTER TABLE "signing_documents" ADD CONSTRAINT "signing_documents_one_subject"
  CHECK (num_nonnulls("vendorAgreementId", "debtAgreementId") = 1);

-- A person has at most one usable certificate at a time.
CREATE UNIQUE INDEX "signing_certificates_one_active_per_user"
  ON "signing_certificates"("userId") WHERE "status" = 'ACTIVE' AND "userId" IS NOT NULL;
