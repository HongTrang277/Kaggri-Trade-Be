-- CreateEnum
CREATE TYPE "PaymentPolicyInheritanceMode" AS ENUM ('INHERIT', 'OVERRIDE');

-- CreateEnum
CREATE TYPE "CollectionLotStatus" AS ENUM ('PENDING_VERIFICATION', 'PENDING_ELIGIBILITY', 'AVAILABLE', 'HELD', 'ALLOCATED', 'PAID_OUT', 'REFUNDED', 'REVERSED');

-- CreateEnum
CREATE TYPE "CollectionLedgerEntryType" AS ENUM ('LOT_CREATED', 'ELIGIBILITY_RECOGNIZED', 'COMMISSION_RECOGNIZED', 'SP_CREATED', 'HOLD_APPLIED', 'HOLD_RELEASED', 'PAYOUT_APPLIED', 'REFUND_REDUCED', 'REVERSED');

-- DropIndex
DROP INDEX IF EXISTS "credit_applications_open_buyer_uidx";
DROP INDEX IF EXISTS "credit_accounts_buyerId_key";
DROP INDEX IF EXISTS "credit_applications_buyerId_status_idx";
DROP INDEX IF EXISTS "payables_vendorOrderId_acceptanceRef_key";

-- AlterTable
ALTER TABLE "credit_accounts" ADD COLUMN "vendorId" UUID NOT NULL;

-- AlterTable
ALTER TABLE "credit_applications" ADD COLUMN "vendorId" UUID NOT NULL;

-- AlterTable
ALTER TABLE "credit_policy_versions" ADD COLUMN "rejectionReason" TEXT;

-- AlterTable
ALTER TABLE "debt_payments" ADD COLUMN "quoteVersion" VARCHAR(120),
ADD COLUMN "vendorId" UUID;

-- AlterTable
ALTER TABLE "payables" ADD COLUMN "collectionLotId" UUID,
ADD COLUMN "commissionNetVnd" BIGINT NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "receivables" ADD COLUMN "creditAccountId" UUID NOT NULL,
ADD COLUMN "creditorVendorId" UUID NOT NULL;

-- AlterTable
ALTER TABLE "vendor_orders" ADD COLUMN "creditAccountId" UUID,
ADD COLUMN "creditorVendorId" UUID,
ADD COLUMN "policyFingerprint" CHAR(64),
ADD COLUMN "policyVersionId" UUID,
ADD COLUMN "storePolicyVersionId" UUID;

-- CreateTable
CREATE TABLE "sales_payment_policy_versions" (
    "id" UUID NOT NULL,
    "vendorId" UUID NOT NULL,
    "versionNo" INTEGER NOT NULL,
    "receiptDepositMinBps" INTEGER NOT NULL,
    "partialCreditEnabled" BOOLEAN NOT NULL DEFAULT false,
    "partialMinUpfrontBps" INTEGER,
    "partialMaxTermDays" INTEGER,
    "fullCreditEnabled" BOOLEAN NOT NULL DEFAULT false,
    "fullMaxTermDays" INTEGER,
    "effectiveFrom" TIMESTAMPTZ(3) NOT NULL,
    "effectiveTo" TIMESTAMPTZ(3),
    "createdByUserId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sales_payment_policy_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "product_payment_policy_versions" (
    "id" UUID NOT NULL,
    "productId" UUID NOT NULL,
    "vendorId" UUID NOT NULL,
    "versionNo" INTEGER NOT NULL,
    "inheritanceMode" "PaymentPolicyInheritanceMode" NOT NULL DEFAULT 'INHERIT',
    "receiptDepositMinBps" INTEGER,
    "partialCreditEnabled" BOOLEAN,
    "partialMinUpfrontBps" INTEGER,
    "partialMaxTermDays" INTEGER,
    "fullCreditEnabled" BOOLEAN,
    "fullMaxTermDays" INTEGER,
    "effectiveFrom" TIMESTAMPTZ(3) NOT NULL,
    "effectiveTo" TIMESTAMPTZ(3),
    "createdByUserId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "product_payment_policy_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "collection_lots" (
    "id" UUID NOT NULL,
    "paymentAllocationId" UUID,
    "debtPaymentAllocationId" UUID,
    "paymentId" UUID,
    "debtPaymentId" UUID,
    "vendorId" UUID NOT NULL,
    "buyerId" UUID NOT NULL,
    "vendorOrderId" UUID NOT NULL,
    "goodsReceivedVnd" BIGINT NOT NULL,
    "receivedAt" TIMESTAMPTZ(3) NOT NULL,
    "commissionRateBps" INTEGER NOT NULL,
    "commissionPolicyVersionId" VARCHAR(120) NOT NULL,
    "eligibleGrossVnd" BIGINT NOT NULL DEFAULT 0,
    "commissionNetVnd" BIGINT NOT NULL DEFAULT 0,
    "vendorEntitlementVnd" BIGINT NOT NULL DEFAULT 0,
    "refundedGrossVnd" BIGINT NOT NULL DEFAULT 0,
    "status" "CollectionLotStatus" NOT NULL DEFAULT 'PENDING_ELIGIBILITY',
    "verifiedSourceRef" VARCHAR(200) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "collection_lots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "collection_ledger" (
    "id" UUID NOT NULL,
    "lotId" UUID NOT NULL,
    "entryType" "CollectionLedgerEntryType" NOT NULL,
    "amountVnd" BIGINT NOT NULL,
    "component" VARCHAR(30) NOT NULL,
    "sourceRef" VARCHAR(200) NOT NULL,
    "idempotencyKey" VARCHAR(200) NOT NULL,
    "occurredAt" TIMESTAMPTZ(3) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "collection_ledger_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "sales_payment_policy_versions_vendorId_effectiveFrom_effect_idx" ON "sales_payment_policy_versions"("vendorId", "effectiveFrom", "effectiveTo");
CREATE UNIQUE INDEX "sales_payment_policy_versions_vendorId_versionNo_key" ON "sales_payment_policy_versions"("vendorId", "versionNo");
CREATE INDEX "product_payment_policy_versions_vendorId_productId_effectiv_idx" ON "product_payment_policy_versions"("vendorId", "productId", "effectiveFrom");
CREATE UNIQUE INDEX "product_payment_policy_versions_productId_versionNo_key" ON "product_payment_policy_versions"("productId", "versionNo");
CREATE UNIQUE INDEX "collection_lots_paymentAllocationId_key" ON "collection_lots"("paymentAllocationId");
CREATE UNIQUE INDEX "collection_lots_debtPaymentAllocationId_key" ON "collection_lots"("debtPaymentAllocationId");
CREATE INDEX "collection_lots_vendorId_vendorOrderId_receivedAt_idx" ON "collection_lots"("vendorId", "vendorOrderId", "receivedAt");
CREATE INDEX "collection_lots_vendorId_status_idx" ON "collection_lots"("vendorId", "status");
CREATE UNIQUE INDEX "collection_ledger_idempotencyKey_key" ON "collection_ledger"("idempotencyKey");
CREATE INDEX "collection_ledger_lotId_occurredAt_idx" ON "collection_ledger"("lotId", "occurredAt");
CREATE INDEX "credit_accounts_vendorId_status_idx" ON "credit_accounts"("vendorId", "status");
CREATE INDEX "credit_accounts_buyerId_status_idx" ON "credit_accounts"("buyerId", "status");
CREATE UNIQUE INDEX "credit_accounts_buyerId_vendorId_key" ON "credit_accounts"("buyerId", "vendorId");
CREATE INDEX "credit_applications_buyerId_vendorId_status_idx" ON "credit_applications"("buyerId", "vendorId", "status");
CREATE INDEX "credit_applications_vendorId_status_createdAt_idx" ON "credit_applications"("vendorId", "status", "createdAt");
CREATE INDEX "debt_payments_vendorId_status_idx" ON "debt_payments"("vendorId", "status");
CREATE UNIQUE INDEX "payables_collectionLotId_key" ON "payables"("collectionLotId");
CREATE INDEX "payables_vendorOrderId_acceptanceRef_idx" ON "payables"("vendorOrderId", "acceptanceRef");
CREATE INDEX "receivables_creditorVendorId_buyerId_recordStatus_dueAt_idx" ON "receivables"("creditorVendorId", "buyerId", "recordStatus", "dueAt");

-- Partial Unique Index per (buyerId, vendorId) pair
CREATE UNIQUE INDEX "credit_applications_open_pair_uidx"
  ON "credit_applications"("buyerId", "vendorId")
  WHERE "status" IN ('SUBMITTED', 'UNDER_REVIEW');

-- Check Constraints V3
ALTER TABLE "sales_payment_policy_versions"
  ADD CONSTRAINT "sales_payment_policy_bps_chk" CHECK ("receiptDepositMinBps" BETWEEN 1 AND 9999);

ALTER TABLE "collection_lots"
  ADD CONSTRAINT "collection_lots_amt_chk" CHECK (
    "goodsReceivedVnd" > 0
    AND "eligibleGrossVnd" >= 0
    AND "commissionNetVnd" >= 0
    AND "vendorEntitlementVnd" >= 0
    AND "refundedGrossVnd" >= 0
    AND "commissionNetVnd" <= "eligibleGrossVnd"
  );

-- AddForeignKey
ALTER TABLE "credit_applications" ADD CONSTRAINT "credit_applications_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "vendor_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "credit_accounts" ADD CONSTRAINT "credit_accounts_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "vendor_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "receivables" ADD CONSTRAINT "receivables_creditorVendorId_fkey" FOREIGN KEY ("creditorVendorId") REFERENCES "vendor_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "receivables" ADD CONSTRAINT "receivables_creditAccountId_fkey" FOREIGN KEY ("creditAccountId") REFERENCES "credit_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "payables" ADD CONSTRAINT "payables_collectionLotId_fkey" FOREIGN KEY ("collectionLotId") REFERENCES "collection_lots"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "debt_payments" ADD CONSTRAINT "debt_payments_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "vendor_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "sales_payment_policy_versions" ADD CONSTRAINT "sales_payment_policy_versions_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "vendor_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "sales_payment_policy_versions" ADD CONSTRAINT "sales_payment_policy_versions_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "product_payment_policy_versions" ADD CONSTRAINT "product_payment_policy_versions_productId_fkey" FOREIGN KEY ("productId") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "product_payment_policy_versions" ADD CONSTRAINT "product_payment_policy_versions_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "vendor_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "product_payment_policy_versions" ADD CONSTRAINT "product_payment_policy_versions_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "collection_lots" ADD CONSTRAINT "collection_lots_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "vendor_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "collection_lots" ADD CONSTRAINT "collection_lots_buyerId_fkey" FOREIGN KEY ("buyerId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "collection_lots" ADD CONSTRAINT "collection_lots_vendorOrderId_fkey" FOREIGN KEY ("vendorOrderId") REFERENCES "vendor_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "collection_lots" ADD CONSTRAINT "collection_lots_debtPaymentId_fkey" FOREIGN KEY ("debtPaymentId") REFERENCES "debt_payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "collection_ledger" ADD CONSTRAINT "collection_ledger_lotId_fkey" FOREIGN KEY ("lotId") REFERENCES "collection_lots"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
