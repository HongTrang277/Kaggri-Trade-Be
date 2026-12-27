-- CreateEnum
CREATE TYPE "BuyerBusinessType" AS ENUM ('COMPANY_LIMITED', 'JOINT_STOCK', 'HOUSEHOLD_BUSINESS', 'COOPERATIVE', 'RESTAURANT_CHAIN', 'OTHER');

-- CreateEnum
CREATE TYPE "BuyerKycStatus" AS ENUM ('UNVERIFIED', 'PENDING_REVIEW', 'VERIFIED', 'REJECTED');

-- CreateEnum
CREATE TYPE "BuyerDocumentType" AS ENUM ('BUSINESS_REGISTRATION', 'TAX_REGISTRATION', 'REPRESENTATIVE_ID', 'FOOD_SAFETY_CERTIFICATE', 'AUTHORIZATION_LETTER', 'OTHER');

-- AlterTable
ALTER TABLE "buyer_profiles"
ADD COLUMN "businessType" "BuyerBusinessType",
ADD COLUMN "registrationNumber" VARCHAR(100),
ADD COLUMN "headquartersAddress" VARCHAR(500),
ADD COLUMN "province" VARCHAR(100),
ADD COLUMN "district" VARCHAR(100),
ADD COLUMN "representativePosition" VARCHAR(150),
ADD COLUMN "invoiceEmail" VARCHAR(320),
ADD COLUMN "invoiceAddress" VARCHAR(500),
ADD COLUMN "bankName" VARCHAR(150),
ADD COLUMN "bankAccountNumber" VARCHAR(64),
ADD COLUMN "bankAccountHolder" VARCHAR(150),
ADD COLUMN "kycStatus" "BuyerKycStatus" NOT NULL DEFAULT 'UNVERIFIED';

-- CreateTable
CREATE TABLE "buyer_documents" (
    "id" UUID NOT NULL,
    "buyerProfileId" UUID NOT NULL,
    "documentType" "BuyerDocumentType" NOT NULL,
    "originalFileName" VARCHAR(255) NOT NULL,
    "storageKey" VARCHAR(500) NOT NULL,
    "mimeType" VARCHAR(100) NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "sha256Hash" CHAR(64) NOT NULL,
    "verificationStatus" "DocumentVerificationStatus" NOT NULL DEFAULT 'UPLOADED',
    "issuedAt" DATE,
    "expiresAt" DATE,
    "uploadedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "buyer_documents_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "buyer_profiles_kycStatus_idx" ON "buyer_profiles"("kycStatus");

-- CreateIndex
CREATE UNIQUE INDEX "buyer_documents_storageKey_key" ON "buyer_documents"("storageKey");

-- CreateIndex
CREATE INDEX "buyer_documents_buyerProfileId_documentType_idx" ON "buyer_documents"("buyerProfileId", "documentType");

-- AddForeignKey
ALTER TABLE "buyer_documents" ADD CONSTRAINT "buyer_documents_buyerProfileId_fkey" FOREIGN KEY ("buyerProfileId") REFERENCES "buyer_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;
