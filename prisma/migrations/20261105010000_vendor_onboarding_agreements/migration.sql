-- CreateEnum
CREATE TYPE "VendorBusinessType" AS ENUM ('INDIVIDUAL_PRODUCER', 'HOUSEHOLD_BUSINESS', 'COOPERATIVE', 'ENTERPRISE');

-- CreateEnum
CREATE TYPE "VendorApplicationStatus" AS ENUM ('DRAFT', 'PENDING_REVIEW', 'NEEDS_INFORMATION', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "VendorDocumentType" AS ENUM ('BUSINESS_REGISTRATION', 'TAX_REGISTRATION', 'REPRESENTATIVE_ID', 'FARM_OR_PRODUCER_EVIDENCE', 'PRODUCT_CERTIFICATION', 'OTHER');

-- CreateEnum
CREATE TYPE "DocumentVerificationStatus" AS ENUM ('UPLOADED', 'ACCEPTED', 'REJECTED');

-- CreateEnum
CREATE TYPE "ApplicationDecision" AS ENUM ('APPROVE', 'REQUEST_INFORMATION', 'REJECT');

-- CreateEnum
CREATE TYPE "AgreementDocumentType" AS ENUM ('VENDOR_COOPERATION_AGREEMENT');

-- CreateEnum
CREATE TYPE "AgreementTemplateStatus" AS ENUM ('ACTIVE', 'INACTIVE');

-- CreateEnum
CREATE TYPE "VendorAgreementStatus" AS ENUM ('PENDING_PLATFORM_SIGNATURE', 'PENDING_VENDOR_SIGNATURE', 'SIGNED', 'EXPIRED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "AgreementSignerRole" AS ENUM ('PLATFORM', 'VENDOR');

-- CreateEnum
CREATE TYPE "SignatureMethod" AS ENUM ('DRAWN', 'UPLOADED');

-- CreateEnum
CREATE TYPE "AgreementAuditAction" AS ENUM ('AGREEMENT_CREATED', 'SIGNING_SESSION_CREATED', 'PLATFORM_SIGNED', 'VENDOR_SIGNED', 'AGREEMENT_FINALIZED', 'AGREEMENT_CANCELLED');

-- CreateTable
CREATE TABLE "vendor_applications" (
    "id" UUID NOT NULL,
    "vendorId" UUID NOT NULL,
    "businessType" "VendorBusinessType",
    "legalName" VARCHAR(200),
    "displayName" VARCHAR(200),
    "contactPhone" VARCHAR(32),
    "businessAddress" VARCHAR(500),
    "province" VARCHAR(100),
    "district" VARCHAR(100),
    "representativeName" VARCHAR(150),
    "representativePosition" VARCHAR(150),
    "registrationNumber" VARCHAR(100),
    "taxCode" VARCHAR(64),
    "businessDescription" TEXT,
    "status" "VendorApplicationStatus" NOT NULL DEFAULT 'DRAFT',
    "submittedAt" TIMESTAMPTZ(3),
    "approvedAt" TIMESTAMPTZ(3),
    "rejectedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "vendor_applications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vendor_documents" (
    "id" UUID NOT NULL,
    "applicationId" UUID NOT NULL,
    "documentType" "VendorDocumentType" NOT NULL,
    "originalFileName" VARCHAR(255) NOT NULL,
    "storageKey" VARCHAR(500) NOT NULL,
    "mimeType" VARCHAR(100) NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "sha256Hash" CHAR(64) NOT NULL,
    "verificationStatus" "DocumentVerificationStatus" NOT NULL DEFAULT 'UPLOADED',
    "issuedAt" DATE,
    "expiresAt" DATE,
    "uploadedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vendor_documents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vendor_application_reviews" (
    "id" UUID NOT NULL,
    "applicationId" UUID NOT NULL,
    "adminUserId" UUID NOT NULL,
    "decision" "ApplicationDecision" NOT NULL,
    "previousStatus" "VendorApplicationStatus" NOT NULL,
    "newStatus" "VendorApplicationStatus" NOT NULL,
    "reason" TEXT,
    "requestedDocumentTypes" "VendorDocumentType"[],
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vendor_application_reviews_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agreement_templates" (
    "id" UUID NOT NULL,
    "documentType" "AgreementDocumentType" NOT NULL,
    "version" VARCHAR(50) NOT NULL,
    "templateFileKey" VARCHAR(500) NOT NULL,
    "templateHash" CHAR(64) NOT NULL,
    "status" "AgreementTemplateStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "agreement_templates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vendor_agreements" (
    "id" UUID NOT NULL,
    "vendorId" UUID NOT NULL,
    "applicationId" UUID NOT NULL,
    "templateId" UUID NOT NULL,
    "status" "VendorAgreementStatus" NOT NULL DEFAULT 'PENDING_PLATFORM_SIGNATURE',
    "agreementNumber" VARCHAR(50) NOT NULL,
    "snapshotFileKey" VARCHAR(500) NOT NULL,
    "snapshotHash" CHAR(64) NOT NULL,
    "finalFileKey" VARCHAR(500),
    "finalFileHash" CHAR(64),
    "effectiveFrom" TIMESTAMPTZ(3),
    "effectiveUntil" TIMESTAMPTZ(3),
    "supersededById" UUID,
    "finalizedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "vendor_agreements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agreement_signing_sessions" (
    "id" UUID NOT NULL,
    "agreementId" UUID NOT NULL,
    "signerUserId" UUID NOT NULL,
    "signerRole" "AgreementSignerRole" NOT NULL,
    "expectedDocumentHash" CHAR(64) NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "completedAt" TIMESTAMPTZ(3),
    "revokedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "agreement_signing_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agreement_signatures" (
    "id" UUID NOT NULL,
    "agreementId" UUID NOT NULL,
    "signingSessionId" UUID NOT NULL,
    "signerUserId" UUID NOT NULL,
    "signerRole" "AgreementSignerRole" NOT NULL,
    "method" "SignatureMethod" NOT NULL,
    "signatureAssetKey" VARCHAR(500) NOT NULL,
    "signedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "agreement_signatures_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agreement_audit_events" (
    "id" UUID NOT NULL,
    "agreementId" UUID NOT NULL,
    "signingSessionId" UUID,
    "actorUserId" UUID NOT NULL,
    "action" "AgreementAuditAction" NOT NULL,
    "documentHash" CHAR(64) NOT NULL,
    "agreementVersion" VARCHAR(50) NOT NULL,
    "ipAddress" VARCHAR(64),
    "userAgent" VARCHAR(500),
    "requestId" VARCHAR(128),
    "signatureAssetKey" VARCHAR(500),
    "metadata" JSONB,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "agreement_audit_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "vendor_applications_vendorId_status_idx" ON "vendor_applications"("vendorId", "status");

-- CreateIndex
CREATE INDEX "vendor_applications_status_submittedAt_idx" ON "vendor_applications"("status", "submittedAt");

-- CreateIndex
CREATE UNIQUE INDEX "vendor_documents_storageKey_key" ON "vendor_documents"("storageKey");

-- CreateIndex
CREATE INDEX "vendor_documents_applicationId_documentType_idx" ON "vendor_documents"("applicationId", "documentType");

-- CreateIndex
CREATE INDEX "vendor_application_reviews_applicationId_createdAt_idx" ON "vendor_application_reviews"("applicationId", "createdAt");

-- CreateIndex
CREATE INDEX "vendor_application_reviews_adminUserId_idx" ON "vendor_application_reviews"("adminUserId");

-- CreateIndex
CREATE INDEX "agreement_templates_documentType_status_idx" ON "agreement_templates"("documentType", "status");

-- CreateIndex
CREATE UNIQUE INDEX "agreement_templates_documentType_version_key" ON "agreement_templates"("documentType", "version");

-- CreateIndex
CREATE UNIQUE INDEX "vendor_agreements_applicationId_key" ON "vendor_agreements"("applicationId");

-- CreateIndex
CREATE UNIQUE INDEX "vendor_agreements_agreementNumber_key" ON "vendor_agreements"("agreementNumber");

-- CreateIndex
CREATE UNIQUE INDEX "vendor_agreements_snapshotFileKey_key" ON "vendor_agreements"("snapshotFileKey");

-- CreateIndex
CREATE UNIQUE INDEX "vendor_agreements_finalFileKey_key" ON "vendor_agreements"("finalFileKey");

-- CreateIndex
CREATE UNIQUE INDEX "vendor_agreements_supersededById_key" ON "vendor_agreements"("supersededById");

-- CreateIndex
CREATE INDEX "vendor_agreements_vendorId_status_idx" ON "vendor_agreements"("vendorId", "status");

-- CreateIndex
CREATE INDEX "vendor_agreements_status_effectiveFrom_effectiveUntil_idx" ON "vendor_agreements"("status", "effectiveFrom", "effectiveUntil");

-- CreateIndex
CREATE INDEX "agreement_signing_sessions_agreementId_signerRole_completed_idx" ON "agreement_signing_sessions"("agreementId", "signerRole", "completedAt");

-- CreateIndex
CREATE INDEX "agreement_signing_sessions_signerUserId_expiresAt_idx" ON "agreement_signing_sessions"("signerUserId", "expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "agreement_signatures_signingSessionId_key" ON "agreement_signatures"("signingSessionId");

-- CreateIndex
CREATE UNIQUE INDEX "agreement_signatures_signatureAssetKey_key" ON "agreement_signatures"("signatureAssetKey");

-- CreateIndex
CREATE INDEX "agreement_signatures_signerUserId_idx" ON "agreement_signatures"("signerUserId");

-- CreateIndex
CREATE UNIQUE INDEX "agreement_signatures_agreementId_signerRole_key" ON "agreement_signatures"("agreementId", "signerRole");

-- CreateIndex
CREATE INDEX "agreement_audit_events_agreementId_createdAt_idx" ON "agreement_audit_events"("agreementId", "createdAt");

-- CreateIndex
CREATE INDEX "agreement_audit_events_actorUserId_idx" ON "agreement_audit_events"("actorUserId");

-- AddForeignKey
ALTER TABLE "vendor_applications" ADD CONSTRAINT "vendor_applications_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "vendor_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_documents" ADD CONSTRAINT "vendor_documents_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "vendor_applications"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_application_reviews" ADD CONSTRAINT "vendor_application_reviews_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "vendor_applications"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_application_reviews" ADD CONSTRAINT "vendor_application_reviews_adminUserId_fkey" FOREIGN KEY ("adminUserId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_agreements" ADD CONSTRAINT "vendor_agreements_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "vendor_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_agreements" ADD CONSTRAINT "vendor_agreements_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "vendor_applications"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_agreements" ADD CONSTRAINT "vendor_agreements_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "agreement_templates"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_agreements" ADD CONSTRAINT "vendor_agreements_supersededById_fkey" FOREIGN KEY ("supersededById") REFERENCES "vendor_agreements"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agreement_signing_sessions" ADD CONSTRAINT "agreement_signing_sessions_agreementId_fkey" FOREIGN KEY ("agreementId") REFERENCES "vendor_agreements"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agreement_signing_sessions" ADD CONSTRAINT "agreement_signing_sessions_signerUserId_fkey" FOREIGN KEY ("signerUserId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agreement_signatures" ADD CONSTRAINT "agreement_signatures_agreementId_fkey" FOREIGN KEY ("agreementId") REFERENCES "vendor_agreements"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agreement_signatures" ADD CONSTRAINT "agreement_signatures_signingSessionId_fkey" FOREIGN KEY ("signingSessionId") REFERENCES "agreement_signing_sessions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agreement_signatures" ADD CONSTRAINT "agreement_signatures_signerUserId_fkey" FOREIGN KEY ("signerUserId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agreement_audit_events" ADD CONSTRAINT "agreement_audit_events_agreementId_fkey" FOREIGN KEY ("agreementId") REFERENCES "vendor_agreements"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agreement_audit_events" ADD CONSTRAINT "agreement_audit_events_signingSessionId_fkey" FOREIGN KEY ("signingSessionId") REFERENCES "agreement_signing_sessions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agreement_audit_events" ADD CONSTRAINT "agreement_audit_events_actorUserId_fkey" FOREIGN KEY ("actorUserId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
