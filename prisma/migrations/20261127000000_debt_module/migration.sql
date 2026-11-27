-- CreateEnum
CREATE TYPE "DebtPaymentMode" AS ENUM ('FULL_PAYMENT', 'DEPOSIT_ON_RECEIPT', 'PARTIAL_CREDIT', 'FULL_CREDIT');

-- CreateEnum
CREATE TYPE "OrderFinancialStatus" AS ENUM ('PENDING_AUTHORIZATION', 'FINANCIAL_AUTHORIZED', 'FINANCIAL_EXCEPTION', 'CANCELLED');

-- CreateEnum
CREATE TYPE "CreditApplicationStatus" AS ENUM ('SUBMITTED', 'UNDER_REVIEW', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "CreditAccountStatus" AS ENUM ('PENDING_ACCEPTANCE', 'ACTIVE', 'SUSPENDED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "CreditDueAnchor" AS ENUM ('ACCEPTED_AT');

-- CreateEnum
CREATE TYPE "CreditReservationStatus" AS ENUM ('RESERVED', 'COMMITTED', 'PARTIALLY_CONSUMED', 'CONSUMED', 'RELEASED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "DebtRecordStatus" AS ENUM ('OPEN', 'CLOSED', 'VOIDED');

-- CreateEnum
CREATE TYPE "PayableBasisType" AS ENUM ('SUPPLY_PRICE', 'AGENCY_NET');

-- CreateEnum
CREATE TYPE "DebtType" AS ENUM ('AR', 'AP');

-- CreateEnum
CREATE TYPE "DebtBucket" AS ENUM ('PENDING', 'HELD', 'AVAILABLE', 'FINALIZED_UNPAID', 'PAID');

-- CreateEnum
CREATE TYPE "DebtLedgerEntryType" AS ENUM ('AR_RECOGNIZED', 'AR_PAYMENT_APPLIED', 'AR_PAYMENT_REVERSED', 'AR_ADJUSTMENT_INCREASE', 'AR_ADJUSTMENT_DECREASE', 'AR_VOIDED', 'AP_RECOGNIZED', 'AP_BUCKET_TRANSFER', 'AP_ADJUSTMENT_INCREASE', 'AP_ADJUSTMENT_DECREASE', 'AP_PAYOUT_APPLIED', 'AP_PAYOUT_REVERSED');

-- CreateEnum
CREATE TYPE "DebtPaymentPurpose" AS ENUM ('RECEIPT_BALANCE', 'DEBT_COLLECTION');

-- CreateEnum
CREATE TYPE "DebtCollectionStrategy" AS ENUM ('SELECTED', 'AUTO');

-- CreateEnum
CREATE TYPE "DebtPaymentStatus" AS ENUM ('PENDING', 'SUCCEEDED', 'FAILED', 'UNKNOWN', 'EXPIRED', 'REVERSED');

-- CreateEnum
CREATE TYPE "DebtAllocationStatus" AS ENUM ('PENDING', 'APPLIED', 'RELEASED', 'REVERSED');

-- CreateEnum
CREATE TYPE "DebtHoldStatus" AS ENUM ('ACTIVE', 'PARTIALLY_RELEASED', 'RELEASED', 'APPLIED_TO_ADJUSTMENT');

-- CreateEnum
CREATE TYPE "DebtAdjustmentStatus" AS ENUM ('PROPOSED', 'APPROVED', 'APPLIED', 'REJECTED');

-- CreateEnum
CREATE TYPE "DebtResponsibility" AS ENUM ('VENDOR', 'KAGGRI', 'CARRIER', 'BUYER', 'OTHER');

-- CreateEnum
CREATE TYPE "DebtAdjustmentReasonCode" AS ENUM ('DISPUTE_GOODS_REDUCTION', 'SHORT_DELIVERY', 'QUALITY_DEFECT', 'VENDOR_FAULT', 'CARRIER_FAULT', 'KAGGRI_POLICY', 'SHIPPING_VARIANCE', 'MANUAL_CORRECTION');

-- CreateEnum
CREATE TYPE "SettlementStatus" AS ENUM ('DRAFT', 'CALCULATED', 'UNDER_REVIEW', 'FINALIZED', 'PAID', 'RECONCILED');

-- CreateEnum
CREATE TYPE "PayoutStatus" AS ENUM ('CREATED', 'PROCESSING', 'SUCCEEDED', 'FAILED', 'UNKNOWN', 'CANCELLED', 'REVERSED');

-- CreateEnum
CREATE TYPE "ExtensionRequestStatus" AS ENUM ('SUBMITTED', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "DebtAgreementType" AS ENUM ('G3_A', 'G3_B', 'G3_C');

-- CreateEnum
CREATE TYPE "DebtAgreementStatus" AS ENUM ('DRAFT', 'PENDING_SIGNATURE', 'EFFECTIVE', 'CANCELLED');

-- CreateEnum
CREATE TYPE "VendorRecoveryStatus" AS ENUM ('OPEN', 'SETTLED', 'WRITTEN_OFF');

-- AlterEnum
ALTER TYPE "ParentOrderStatus" ADD VALUE 'FINANCIAL_AUTHORIZED';

-- AlterEnum
ALTER TYPE "VendorOrderStatus" ADD VALUE 'FINANCIAL_AUTHORIZED';

-- AlterEnum
ALTER TYPE "PaymentStatus" ADD VALUE 'PARTIALLY_PAID';

-- AlterTable
ALTER TABLE "parent_orders" ADD COLUMN     "creditAmountVnd" BIGINT NOT NULL DEFAULT 0,
ADD COLUMN     "financialStatus" "OrderFinancialStatus" NOT NULL DEFAULT 'PENDING_AUTHORIZATION',
ADD COLUMN     "paymentMode" "DebtPaymentMode" NOT NULL DEFAULT 'FULL_PAYMENT',
ADD COLUMN     "policyVersionId" UUID,
ADD COLUMN     "requiredUpfrontGoodsVnd" BIGINT NOT NULL DEFAULT 0,
ADD COLUMN     "requiredUpfrontTotalVnd" BIGINT NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "vendor_orders" ADD COLUMN     "acceptanceRef" VARCHAR(120),
ADD COLUMN     "acceptedAt" TIMESTAMPTZ(3),
ADD COLUMN     "acceptedGoodsAmountVnd" BIGINT,
ADD COLUMN     "creditAmountVnd" BIGINT NOT NULL DEFAULT 0,
ADD COLUMN     "deliveredAt" TIMESTAMPTZ(3),
ADD COLUMN     "financialStatus" "OrderFinancialStatus" NOT NULL DEFAULT 'PENDING_AUTHORIZATION',
ADD COLUMN     "paymentMode" "DebtPaymentMode" NOT NULL DEFAULT 'FULL_PAYMENT',
ADD COLUMN     "paymentTermsSnapshot" JSONB,
ADD COLUMN     "requiredUpfrontGoodsVnd" BIGINT NOT NULL DEFAULT 0,
ADD COLUMN     "requiredUpfrontTotalVnd" BIGINT NOT NULL DEFAULT 0,
ADD COLUMN     "shippedAt" TIMESTAMPTZ(3),
ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "credit_budgets" (
    "id" UUID NOT NULL,
    "singletonKey" VARCHAR(30) NOT NULL DEFAULT 'GLOBAL',
    "limitAmountVnd" BIGINT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 0,
    "changedByUserId" UUID,
    "reason" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "credit_budgets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "credit_applications" (
    "id" UUID NOT NULL,
    "buyerId" UUID NOT NULL,
    "requestedLimitVnd" BIGINT NOT NULL,
    "purpose" TEXT NOT NULL,
    "verificationRef" VARCHAR(200) NOT NULL,
    "status" "CreditApplicationStatus" NOT NULL DEFAULT 'SUBMITTED',
    "reviewedByUserId" UUID,
    "reviewedAt" TIMESTAMPTZ(3),
    "reviewReason" TEXT,
    "approvedPolicyId" UUID,
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "credit_applications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "credit_accounts" (
    "id" UUID NOT NULL,
    "buyerId" UUID NOT NULL,
    "status" "CreditAccountStatus" NOT NULL DEFAULT 'PENDING_ACCEPTANCE',
    "activePolicyVersionId" UUID,
    "creditLimitVnd" BIGINT NOT NULL DEFAULT 0,
    "suspendedReason" TEXT,
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "credit_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "credit_policy_versions" (
    "id" UUID NOT NULL,
    "accountId" UUID NOT NULL,
    "versionNo" INTEGER NOT NULL,
    "creditLimitVnd" BIGINT NOT NULL,
    "minUpfrontBps" INTEGER NOT NULL,
    "depositOnReceiptAllowed" BOOLEAN NOT NULL DEFAULT false,
    "minReceiptDepositBps" INTEGER NOT NULL DEFAULT 0,
    "partialCreditAllowed" BOOLEAN NOT NULL DEFAULT true,
    "fullCreditAllowed" BOOLEAN NOT NULL DEFAULT false,
    "termDays" INTEGER NOT NULL,
    "dueAnchor" "CreditDueAnchor" NOT NULL DEFAULT 'ACCEPTED_AT',
    "effectiveFrom" TIMESTAMPTZ(3) NOT NULL,
    "effectiveTo" TIMESTAMPTZ(3),
    "acceptedAt" TIMESTAMPTZ(3),
    "acceptedByUserId" UUID,
    "evidenceRef" VARCHAR(255),
    "approvedByUserId" UUID NOT NULL,
    "overdueBlock" BOOLEAN NOT NULL DEFAULT true,
    "graceMinutes" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "credit_policy_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "credit_reservations" (
    "id" UUID NOT NULL,
    "accountId" UUID NOT NULL,
    "vendorOrderId" UUID NOT NULL,
    "policyVersionId" UUID NOT NULL,
    "checkoutAttemptId" VARCHAR(128) NOT NULL,
    "reservedAmountVnd" BIGINT NOT NULL,
    "remainingAmountVnd" BIGINT NOT NULL,
    "status" "CreditReservationStatus" NOT NULL DEFAULT 'RESERVED',
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "committedAt" TIMESTAMPTZ(3),
    "consumedAt" TIMESTAMPTZ(3),
    "releasedAt" TIMESTAMPTZ(3),
    "sourceKey" VARCHAR(200) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "credit_reservations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "receivables" (
    "id" UUID NOT NULL,
    "buyerId" UUID NOT NULL,
    "vendorOrderId" UUID NOT NULL,
    "acceptanceRef" VARCHAR(120) NOT NULL,
    "policyVersionId" UUID NOT NULL,
    "paymentMode" "DebtPaymentMode" NOT NULL,
    "originalAmountVnd" BIGINT NOT NULL,
    "outstandingAmountVnd" BIGINT NOT NULL,
    "disputedAmountVnd" BIGINT NOT NULL DEFAULT 0,
    "recognizedAt" TIMESTAMPTZ(3) NOT NULL,
    "dueAt" TIMESTAMPTZ(3) NOT NULL,
    "originalDueAt" TIMESTAMPTZ(3) NOT NULL,
    "recordStatus" "DebtRecordStatus" NOT NULL DEFAULT 'OPEN',
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "receivables_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payables" (
    "id" UUID NOT NULL,
    "vendorId" UUID NOT NULL,
    "vendorOrderId" UUID NOT NULL,
    "acceptanceRef" VARCHAR(120) NOT NULL,
    "contractVersionId" VARCHAR(120) NOT NULL,
    "basisType" "PayableBasisType" NOT NULL DEFAULT 'SUPPLY_PRICE',
    "basisAmountVnd" BIGINT NOT NULL,
    "originalAmountVnd" BIGINT NOT NULL,
    "outstandingAmountVnd" BIGINT NOT NULL,
    "pendingAmountVnd" BIGINT NOT NULL DEFAULT 0,
    "heldAmountVnd" BIGINT NOT NULL DEFAULT 0,
    "availableAmountVnd" BIGINT NOT NULL DEFAULT 0,
    "finalizedUnpaidAmountVnd" BIGINT NOT NULL DEFAULT 0,
    "recognizedAt" TIMESTAMPTZ(3) NOT NULL,
    "eligibleAt" TIMESTAMPTZ(3),
    "dueAt" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "payables_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "debt_payments" (
    "id" UUID NOT NULL,
    "buyerId" UUID NOT NULL,
    "purpose" "DebtPaymentPurpose" NOT NULL,
    "strategy" "DebtCollectionStrategy" NOT NULL,
    "provider" "PaymentProviderCode" NOT NULL DEFAULT 'MOCK',
    "providerReference" VARCHAR(150),
    "idempotencyKey" VARCHAR(128) NOT NULL,
    "requestHash" CHAR(64) NOT NULL,
    "amountVnd" BIGINT NOT NULL,
    "appliedAmountVnd" BIGINT NOT NULL DEFAULT 0,
    "unappliedAmountVnd" BIGINT NOT NULL DEFAULT 0,
    "currency" VARCHAR(3) NOT NULL DEFAULT 'VND',
    "status" "DebtPaymentStatus" NOT NULL DEFAULT 'PENDING',
    "checkoutUrl" VARCHAR(1000),
    "failureReason" TEXT,
    "expiresAt" TIMESTAMPTZ(3),
    "paidAt" TIMESTAMPTZ(3),
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "debt_payments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "debt_payment_allocations" (
    "id" UUID NOT NULL,
    "debtPaymentId" UUID NOT NULL,
    "receivableId" UUID NOT NULL,
    "amountVnd" BIGINT NOT NULL,
    "status" "DebtAllocationStatus" NOT NULL DEFAULT 'PENDING',
    "reversalOfId" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "debt_payment_allocations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "debt_ledger_entries" (
    "id" UUID NOT NULL,
    "debtType" "DebtType" NOT NULL,
    "receivableId" UUID,
    "payableId" UUID,
    "entryType" "DebtLedgerEntryType" NOT NULL,
    "signedAmountVnd" BIGINT NOT NULL,
    "fromBucket" "DebtBucket",
    "toBucket" "DebtBucket",
    "movementAmountVnd" BIGINT,
    "referenceType" VARCHAR(60) NOT NULL,
    "referenceId" VARCHAR(120) NOT NULL,
    "idempotencyKey" VARCHAR(200) NOT NULL,
    "effectiveAt" TIMESTAMPTZ(3) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdByUserId" UUID,
    "reversalOfId" UUID,
    "reason" TEXT,

    CONSTRAINT "debt_ledger_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "debt_holds" (
    "id" UUID NOT NULL,
    "payableId" UUID NOT NULL,
    "vendorId" UUID NOT NULL,
    "disputeId" VARCHAR(120) NOT NULL,
    "heldAmountVnd" BIGINT NOT NULL,
    "remainingAmountVnd" BIGINT NOT NULL,
    "sourceBucket" "DebtBucket" NOT NULL,
    "settlementItemId" UUID,
    "status" "DebtHoldStatus" NOT NULL DEFAULT 'ACTIVE',
    "reason" TEXT NOT NULL,
    "resolutionRef" VARCHAR(120),
    "idempotencyKey" VARCHAR(200) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "debt_holds_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "debt_adjustments" (
    "id" UUID NOT NULL,
    "obligationType" "DebtType" NOT NULL,
    "receivableId" UUID,
    "payableId" UUID,
    "decisionRef" VARCHAR(120) NOT NULL,
    "reasonCode" "DebtAdjustmentReasonCode" NOT NULL,
    "signedAmountVnd" BIGINT NOT NULL,
    "status" "DebtAdjustmentStatus" NOT NULL DEFAULT 'APPLIED',
    "responsibility" "DebtResponsibility" NOT NULL,
    "reason" TEXT NOT NULL,
    "approvedByUserId" UUID,
    "appliedAt" TIMESTAMPTZ(3),
    "idempotencyKey" VARCHAR(200) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "debt_adjustments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vendor_recoveries" (
    "id" UUID NOT NULL,
    "vendorId" UUID NOT NULL,
    "sourceAdjustmentId" UUID NOT NULL,
    "originalAmountVnd" BIGINT NOT NULL,
    "outstandingAmountVnd" BIGINT NOT NULL,
    "status" "VendorRecoveryStatus" NOT NULL DEFAULT 'OPEN',
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "vendor_recoveries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "settlements" (
    "id" UUID NOT NULL,
    "vendorId" UUID NOT NULL,
    "periodStart" DATE NOT NULL,
    "periodEnd" DATE NOT NULL,
    "status" "SettlementStatus" NOT NULL DEFAULT 'DRAFT',
    "currency" VARCHAR(3) NOT NULL DEFAULT 'VND',
    "netPayableVnd" BIGINT NOT NULL DEFAULT 0,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "finalizedAt" TIMESTAMPTZ(3),
    "finalizedByUserId" UUID,
    "snapshotHash" CHAR(64),
    "vendorConfirmedRevision" INTEGER,
    "vendorDisputeReason" TEXT,
    "parentSettlementId" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "settlements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "settlement_items" (
    "id" UUID NOT NULL,
    "settlementId" UUID NOT NULL,
    "payableId" UUID NOT NULL,
    "sourceEntryId" UUID,
    "amountVnd" BIGINT NOT NULL,
    "reservedAmountVnd" BIGINT NOT NULL DEFAULT 0,
    "snapshotData" JSONB,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "settlement_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vendor_bank_accounts" (
    "id" UUID NOT NULL,
    "vendorId" UUID NOT NULL,
    "bankName" VARCHAR(120) NOT NULL,
    "accountHolder" VARCHAR(150) NOT NULL,
    "maskedAccountNumber" VARCHAR(60) NOT NULL,
    "accountLast4" VARCHAR(4) NOT NULL,
    "isDefault" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "vendor_bank_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vendor_payouts" (
    "id" UUID NOT NULL,
    "settlementId" UUID NOT NULL,
    "vendorId" UUID NOT NULL,
    "bankAccountSnapshotId" UUID NOT NULL,
    "amountVnd" BIGINT NOT NULL,
    "status" "PayoutStatus" NOT NULL DEFAULT 'CREATED',
    "externalReference" VARCHAR(150),
    "idempotencyKey" VARCHAR(200) NOT NULL,
    "initiatedByUserId" UUID NOT NULL,
    "paidAt" TIMESTAMPTZ(3),
    "failureReason" TEXT,
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "vendor_payouts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payout_allocations" (
    "id" UUID NOT NULL,
    "payoutId" UUID NOT NULL,
    "settlementItemId" UUID NOT NULL,
    "amountVnd" BIGINT NOT NULL,
    "status" "DebtAllocationStatus" NOT NULL DEFAULT 'PENDING',
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payout_allocations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "extension_requests" (
    "id" UUID NOT NULL,
    "receivableId" UUID NOT NULL,
    "requestedByUserId" UUID NOT NULL,
    "requestedDueAt" TIMESTAMPTZ(3) NOT NULL,
    "reason" TEXT NOT NULL,
    "status" "ExtensionRequestStatus" NOT NULL DEFAULT 'SUBMITTED',
    "reviewedByUserId" UUID,
    "reviewedAt" TIMESTAMPTZ(3),
    "decisionReason" TEXT,
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "extension_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "due_date_history" (
    "id" UUID NOT NULL,
    "receivableId" UUID NOT NULL,
    "oldDueAt" TIMESTAMPTZ(3) NOT NULL,
    "newDueAt" TIMESTAMPTZ(3) NOT NULL,
    "approvalRef" VARCHAR(120) NOT NULL,
    "approvedByUserId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "due_date_history_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "debt_agreements" (
    "id" UUID NOT NULL,
    "documentId" UUID NOT NULL,
    "vendorId" UUID NOT NULL,
    "settlementId" UUID,
    "payableId" UUID,
    "type" "DebtAgreementType" NOT NULL,
    "status" "DebtAgreementStatus" NOT NULL DEFAULT 'PENDING_SIGNATURE',
    "effectiveAt" TIMESTAMPTZ(3),
    "reason" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "debt_agreements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "debt_idempotency_records" (
    "id" UUID NOT NULL,
    "scope" VARCHAR(80) NOT NULL,
    "idempotencyKey" VARCHAR(128) NOT NULL,
    "requestHash" CHAR(64) NOT NULL,
    "resultRef" VARCHAR(200) NOT NULL,
    "status" VARCHAR(40) NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "debt_idempotency_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "debt_inbox_events" (
    "eventId" VARCHAR(120) NOT NULL,
    "eventType" VARCHAR(80) NOT NULL,
    "businessKey" VARCHAR(200) NOT NULL,
    "status" VARCHAR(40) NOT NULL,
    "processedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "debt_inbox_events_pkey" PRIMARY KEY ("eventId")
);

-- CreateTable
CREATE TABLE "debt_outbox_events" (
    "id" UUID NOT NULL,
    "eventType" VARCHAR(80) NOT NULL,
    "aggregateId" VARCHAR(120) NOT NULL,
    "payload" JSONB NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "publishedAt" TIMESTAMPTZ(3),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextRetryAt" TIMESTAMPTZ(3),

    CONSTRAINT "debt_outbox_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "debt_audit_events" (
    "id" UUID NOT NULL,
    "actorUserId" UUID,
    "actorType" "OrderActorType" NOT NULL,
    "action" VARCHAR(80) NOT NULL,
    "objectType" VARCHAR(60) NOT NULL,
    "objectId" VARCHAR(120) NOT NULL,
    "reason" TEXT,
    "beforeData" JSONB,
    "afterData" JSONB,
    "requestId" VARCHAR(120),
    "occurredAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "debt_audit_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "credit_budgets_singletonKey_key" ON "credit_budgets"("singletonKey");

-- CreateIndex
CREATE UNIQUE INDEX "credit_applications_approvedPolicyId_key" ON "credit_applications"("approvedPolicyId");

-- CreateIndex
CREATE INDEX "credit_applications_buyerId_status_idx" ON "credit_applications"("buyerId", "status");

-- CreateIndex
CREATE INDEX "credit_applications_status_createdAt_idx" ON "credit_applications"("status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "credit_accounts_buyerId_key" ON "credit_accounts"("buyerId");

-- CreateIndex
CREATE UNIQUE INDEX "credit_accounts_activePolicyVersionId_key" ON "credit_accounts"("activePolicyVersionId");

-- CreateIndex
CREATE INDEX "credit_accounts_status_idx" ON "credit_accounts"("status");

-- CreateIndex
CREATE INDEX "credit_policy_versions_accountId_effectiveFrom_effectiveTo_idx" ON "credit_policy_versions"("accountId", "effectiveFrom", "effectiveTo");

-- CreateIndex
CREATE UNIQUE INDEX "credit_policy_versions_accountId_versionNo_key" ON "credit_policy_versions"("accountId", "versionNo");

-- CreateIndex
CREATE UNIQUE INDEX "credit_reservations_sourceKey_key" ON "credit_reservations"("sourceKey");

-- CreateIndex
CREATE INDEX "credit_reservations_accountId_status_idx" ON "credit_reservations"("accountId", "status");

-- CreateIndex
CREATE INDEX "credit_reservations_vendorOrderId_status_idx" ON "credit_reservations"("vendorOrderId", "status");

-- CreateIndex
CREATE INDEX "credit_reservations_status_expiresAt_idx" ON "credit_reservations"("status", "expiresAt");

-- CreateIndex
CREATE INDEX "receivables_buyerId_recordStatus_dueAt_idx" ON "receivables"("buyerId", "recordStatus", "dueAt");

-- CreateIndex
CREATE UNIQUE INDEX "receivables_vendorOrderId_acceptanceRef_key" ON "receivables"("vendorOrderId", "acceptanceRef");

-- CreateIndex
CREATE INDEX "payables_vendorId_dueAt_idx" ON "payables"("vendorId", "dueAt");

-- CreateIndex
CREATE UNIQUE INDEX "payables_vendorOrderId_acceptanceRef_key" ON "payables"("vendorOrderId", "acceptanceRef");

-- CreateIndex
CREATE INDEX "debt_payments_buyerId_createdAt_idx" ON "debt_payments"("buyerId", "createdAt");

-- CreateIndex
CREATE INDEX "debt_payments_status_expiresAt_idx" ON "debt_payments"("status", "expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "debt_payments_buyerId_idempotencyKey_key" ON "debt_payments"("buyerId", "idempotencyKey");

-- CreateIndex
CREATE INDEX "debt_payment_allocations_receivableId_status_idx" ON "debt_payment_allocations"("receivableId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "debt_payment_allocations_debtPaymentId_receivableId_key" ON "debt_payment_allocations"("debtPaymentId", "receivableId");

-- CreateIndex
CREATE UNIQUE INDEX "debt_ledger_entries_idempotencyKey_key" ON "debt_ledger_entries"("idempotencyKey");

-- CreateIndex
CREATE INDEX "debt_ledger_entries_receivableId_effectiveAt_id_idx" ON "debt_ledger_entries"("receivableId", "effectiveAt", "id");

-- CreateIndex
CREATE INDEX "debt_ledger_entries_payableId_effectiveAt_id_idx" ON "debt_ledger_entries"("payableId", "effectiveAt", "id");

-- CreateIndex
CREATE INDEX "debt_ledger_entries_referenceType_referenceId_idx" ON "debt_ledger_entries"("referenceType", "referenceId");

-- CreateIndex
CREATE UNIQUE INDEX "debt_holds_idempotencyKey_key" ON "debt_holds"("idempotencyKey");

-- CreateIndex
CREATE INDEX "debt_holds_payableId_status_idx" ON "debt_holds"("payableId", "status");

-- CreateIndex
CREATE INDEX "debt_holds_vendorId_status_idx" ON "debt_holds"("vendorId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "debt_adjustments_idempotencyKey_key" ON "debt_adjustments"("idempotencyKey");

-- CreateIndex
CREATE INDEX "debt_adjustments_receivableId_idx" ON "debt_adjustments"("receivableId");

-- CreateIndex
CREATE INDEX "debt_adjustments_payableId_idx" ON "debt_adjustments"("payableId");

-- CreateIndex
CREATE INDEX "debt_adjustments_decisionRef_idx" ON "debt_adjustments"("decisionRef");

-- CreateIndex
CREATE UNIQUE INDEX "vendor_recoveries_sourceAdjustmentId_key" ON "vendor_recoveries"("sourceAdjustmentId");

-- CreateIndex
CREATE INDEX "vendor_recoveries_vendorId_status_idx" ON "vendor_recoveries"("vendorId", "status");

-- CreateIndex
CREATE INDEX "settlements_vendorId_periodStart_periodEnd_idx" ON "settlements"("vendorId", "periodStart", "periodEnd");

-- CreateIndex
CREATE INDEX "settlements_status_idx" ON "settlements"("status");

-- CreateIndex
CREATE INDEX "settlement_items_settlementId_idx" ON "settlement_items"("settlementId");

-- CreateIndex
CREATE INDEX "settlement_items_payableId_idx" ON "settlement_items"("payableId");

-- CreateIndex
CREATE INDEX "vendor_bank_accounts_vendorId_isDefault_idx" ON "vendor_bank_accounts"("vendorId", "isDefault");

-- CreateIndex
CREATE UNIQUE INDEX "vendor_payouts_externalReference_key" ON "vendor_payouts"("externalReference");

-- CreateIndex
CREATE UNIQUE INDEX "vendor_payouts_idempotencyKey_key" ON "vendor_payouts"("idempotencyKey");

-- CreateIndex
CREATE INDEX "vendor_payouts_settlementId_idx" ON "vendor_payouts"("settlementId");

-- CreateIndex
CREATE INDEX "vendor_payouts_vendorId_status_idx" ON "vendor_payouts"("vendorId", "status");

-- CreateIndex
CREATE INDEX "payout_allocations_settlementItemId_idx" ON "payout_allocations"("settlementItemId");

-- CreateIndex
CREATE UNIQUE INDEX "payout_allocations_payoutId_settlementItemId_key" ON "payout_allocations"("payoutId", "settlementItemId");

-- CreateIndex
CREATE INDEX "extension_requests_receivableId_status_idx" ON "extension_requests"("receivableId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "due_date_history_approvalRef_key" ON "due_date_history"("approvalRef");

-- CreateIndex
CREATE INDEX "due_date_history_receivableId_createdAt_idx" ON "due_date_history"("receivableId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "debt_agreements_documentId_key" ON "debt_agreements"("documentId");

-- CreateIndex
CREATE INDEX "debt_agreements_vendorId_status_idx" ON "debt_agreements"("vendorId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "debt_idempotency_records_scope_idempotencyKey_key" ON "debt_idempotency_records"("scope", "idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "debt_inbox_events_businessKey_key" ON "debt_inbox_events"("businessKey");

-- CreateIndex
CREATE INDEX "debt_outbox_events_publishedAt_nextRetryAt_idx" ON "debt_outbox_events"("publishedAt", "nextRetryAt");

-- CreateIndex
CREATE INDEX "debt_audit_events_objectType_objectId_occurredAt_idx" ON "debt_audit_events"("objectType", "objectId", "occurredAt");

-- CreateIndex
CREATE INDEX "debt_audit_events_action_occurredAt_idx" ON "debt_audit_events"("action", "occurredAt");

-- AddForeignKey
ALTER TABLE "parent_orders" ADD CONSTRAINT "parent_orders_policyVersionId_fkey" FOREIGN KEY ("policyVersionId") REFERENCES "credit_policy_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "credit_budgets" ADD CONSTRAINT "credit_budgets_changedByUserId_fkey" FOREIGN KEY ("changedByUserId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "credit_applications" ADD CONSTRAINT "credit_applications_buyerId_fkey" FOREIGN KEY ("buyerId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "credit_applications" ADD CONSTRAINT "credit_applications_reviewedByUserId_fkey" FOREIGN KEY ("reviewedByUserId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "credit_applications" ADD CONSTRAINT "credit_applications_approvedPolicyId_fkey" FOREIGN KEY ("approvedPolicyId") REFERENCES "credit_policy_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "credit_accounts" ADD CONSTRAINT "credit_accounts_buyerId_fkey" FOREIGN KEY ("buyerId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "credit_accounts" ADD CONSTRAINT "credit_accounts_activePolicyVersionId_fkey" FOREIGN KEY ("activePolicyVersionId") REFERENCES "credit_policy_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "credit_policy_versions" ADD CONSTRAINT "credit_policy_versions_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "credit_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "credit_policy_versions" ADD CONSTRAINT "credit_policy_versions_approvedByUserId_fkey" FOREIGN KEY ("approvedByUserId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "credit_policy_versions" ADD CONSTRAINT "credit_policy_versions_acceptedByUserId_fkey" FOREIGN KEY ("acceptedByUserId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "credit_reservations" ADD CONSTRAINT "credit_reservations_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "credit_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "credit_reservations" ADD CONSTRAINT "credit_reservations_vendorOrderId_fkey" FOREIGN KEY ("vendorOrderId") REFERENCES "vendor_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "credit_reservations" ADD CONSTRAINT "credit_reservations_policyVersionId_fkey" FOREIGN KEY ("policyVersionId") REFERENCES "credit_policy_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "receivables" ADD CONSTRAINT "receivables_buyerId_fkey" FOREIGN KEY ("buyerId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "receivables" ADD CONSTRAINT "receivables_vendorOrderId_fkey" FOREIGN KEY ("vendorOrderId") REFERENCES "vendor_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "receivables" ADD CONSTRAINT "receivables_policyVersionId_fkey" FOREIGN KEY ("policyVersionId") REFERENCES "credit_policy_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payables" ADD CONSTRAINT "payables_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "vendor_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payables" ADD CONSTRAINT "payables_vendorOrderId_fkey" FOREIGN KEY ("vendorOrderId") REFERENCES "vendor_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "debt_payments" ADD CONSTRAINT "debt_payments_buyerId_fkey" FOREIGN KEY ("buyerId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "debt_payment_allocations" ADD CONSTRAINT "debt_payment_allocations_debtPaymentId_fkey" FOREIGN KEY ("debtPaymentId") REFERENCES "debt_payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "debt_payment_allocations" ADD CONSTRAINT "debt_payment_allocations_receivableId_fkey" FOREIGN KEY ("receivableId") REFERENCES "receivables"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "debt_payment_allocations" ADD CONSTRAINT "debt_payment_allocations_reversalOfId_fkey" FOREIGN KEY ("reversalOfId") REFERENCES "debt_payment_allocations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "debt_ledger_entries" ADD CONSTRAINT "debt_ledger_entries_receivableId_fkey" FOREIGN KEY ("receivableId") REFERENCES "receivables"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "debt_ledger_entries" ADD CONSTRAINT "debt_ledger_entries_payableId_fkey" FOREIGN KEY ("payableId") REFERENCES "payables"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "debt_ledger_entries" ADD CONSTRAINT "debt_ledger_entries_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "debt_ledger_entries" ADD CONSTRAINT "debt_ledger_entries_reversalOfId_fkey" FOREIGN KEY ("reversalOfId") REFERENCES "debt_ledger_entries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "debt_holds" ADD CONSTRAINT "debt_holds_payableId_fkey" FOREIGN KEY ("payableId") REFERENCES "payables"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "debt_holds" ADD CONSTRAINT "debt_holds_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "vendor_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "debt_holds" ADD CONSTRAINT "debt_holds_settlementItemId_fkey" FOREIGN KEY ("settlementItemId") REFERENCES "settlement_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "debt_adjustments" ADD CONSTRAINT "debt_adjustments_receivableId_fkey" FOREIGN KEY ("receivableId") REFERENCES "receivables"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "debt_adjustments" ADD CONSTRAINT "debt_adjustments_payableId_fkey" FOREIGN KEY ("payableId") REFERENCES "payables"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "debt_adjustments" ADD CONSTRAINT "debt_adjustments_approvedByUserId_fkey" FOREIGN KEY ("approvedByUserId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_recoveries" ADD CONSTRAINT "vendor_recoveries_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "vendor_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_recoveries" ADD CONSTRAINT "vendor_recoveries_sourceAdjustmentId_fkey" FOREIGN KEY ("sourceAdjustmentId") REFERENCES "debt_adjustments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "settlements" ADD CONSTRAINT "settlements_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "vendor_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "settlements" ADD CONSTRAINT "settlements_finalizedByUserId_fkey" FOREIGN KEY ("finalizedByUserId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "settlements" ADD CONSTRAINT "settlements_parentSettlementId_fkey" FOREIGN KEY ("parentSettlementId") REFERENCES "settlements"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "settlement_items" ADD CONSTRAINT "settlement_items_settlementId_fkey" FOREIGN KEY ("settlementId") REFERENCES "settlements"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "settlement_items" ADD CONSTRAINT "settlement_items_payableId_fkey" FOREIGN KEY ("payableId") REFERENCES "payables"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_bank_accounts" ADD CONSTRAINT "vendor_bank_accounts_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "vendor_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_payouts" ADD CONSTRAINT "vendor_payouts_settlementId_fkey" FOREIGN KEY ("settlementId") REFERENCES "settlements"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_payouts" ADD CONSTRAINT "vendor_payouts_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "vendor_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_payouts" ADD CONSTRAINT "vendor_payouts_bankAccountSnapshotId_fkey" FOREIGN KEY ("bankAccountSnapshotId") REFERENCES "vendor_bank_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_payouts" ADD CONSTRAINT "vendor_payouts_initiatedByUserId_fkey" FOREIGN KEY ("initiatedByUserId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payout_allocations" ADD CONSTRAINT "payout_allocations_payoutId_fkey" FOREIGN KEY ("payoutId") REFERENCES "vendor_payouts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payout_allocations" ADD CONSTRAINT "payout_allocations_settlementItemId_fkey" FOREIGN KEY ("settlementItemId") REFERENCES "settlement_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "extension_requests" ADD CONSTRAINT "extension_requests_receivableId_fkey" FOREIGN KEY ("receivableId") REFERENCES "receivables"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "extension_requests" ADD CONSTRAINT "extension_requests_requestedByUserId_fkey" FOREIGN KEY ("requestedByUserId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "extension_requests" ADD CONSTRAINT "extension_requests_reviewedByUserId_fkey" FOREIGN KEY ("reviewedByUserId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "due_date_history" ADD CONSTRAINT "due_date_history_receivableId_fkey" FOREIGN KEY ("receivableId") REFERENCES "receivables"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "due_date_history" ADD CONSTRAINT "due_date_history_approvedByUserId_fkey" FOREIGN KEY ("approvedByUserId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "debt_agreements" ADD CONSTRAINT "debt_agreements_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "vendor_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "debt_agreements" ADD CONSTRAINT "debt_agreements_settlementId_fkey" FOREIGN KEY ("settlementId") REFERENCES "settlements"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "debt_agreements" ADD CONSTRAINT "debt_agreements_payableId_fkey" FOREIGN KEY ("payableId") REFERENCES "payables"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "debt_audit_events" ADD CONSTRAINT "debt_audit_events_actorUserId_fkey" FOREIGN KEY ("actorUserId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Partial Unique Indexes & Financial Invariant Check Constraints
CREATE UNIQUE INDEX "credit_applications_open_buyer_uidx"
  ON "credit_applications"("buyerId")
  WHERE "status" IN ('SUBMITTED', 'UNDER_REVIEW');

CREATE UNIQUE INDEX "credit_reservations_active_vo_uidx"
  ON "credit_reservations"("vendorOrderId")
  WHERE "status" IN ('RESERVED', 'COMMITTED', 'PARTIALLY_CONSUMED');

CREATE UNIQUE INDEX "settlements_primary_period_uidx"
  ON "settlements"("vendorId", "periodStart", "periodEnd")
  WHERE "parentSettlementId" IS NULL;

ALTER TABLE "credit_applications"
  ADD CONSTRAINT "credit_applications_limit_pos_chk" CHECK ("requestedLimitVnd" > 0);

ALTER TABLE "credit_accounts"
  ADD CONSTRAINT "credit_accounts_limit_nonneg_chk" CHECK ("creditLimitVnd" >= 0);

ALTER TABLE "credit_policy_versions"
  ADD CONSTRAINT "credit_policy_bps_chk" CHECK (
    "minUpfrontBps" BETWEEN 0 AND 10000
    AND "minReceiptDepositBps" BETWEEN 0 AND 10000
    AND "termDays" >= 0
    AND "graceMinutes" >= 0
    AND "creditLimitVnd" >= 0
  );

ALTER TABLE "credit_reservations"
  ADD CONSTRAINT "credit_reservations_amt_chk" CHECK (
    "reservedAmountVnd" > 0
    AND "remainingAmountVnd" >= 0
    AND "remainingAmountVnd" <= "reservedAmountVnd"
  );

ALTER TABLE "receivables"
  ADD CONSTRAINT "receivables_amt_chk" CHECK (
    "originalAmountVnd" > 0
    AND "outstandingAmountVnd" >= 0
    AND "disputedAmountVnd" >= 0
  );

ALTER TABLE "payables"
  ADD CONSTRAINT "payables_bucket_sum_chk" CHECK (
    "basisAmountVnd" >= 0
    AND "originalAmountVnd" >= 0
    AND "outstandingAmountVnd" >= 0
    AND "pendingAmountVnd" >= 0
    AND "heldAmountVnd" >= 0
    AND "availableAmountVnd" >= 0
    AND "finalizedUnpaidAmountVnd" >= 0
    AND "outstandingAmountVnd" = ("pendingAmountVnd" + "heldAmountVnd" + "availableAmountVnd" + "finalizedUnpaidAmountVnd")
  );

ALTER TABLE "debt_ledger_entries"
  ADD CONSTRAINT "debt_ledger_fk_chk" CHECK (
    ("debtType" = 'AR' AND "receivableId" IS NOT NULL AND "payableId" IS NULL)
    OR ("debtType" = 'AP' AND "payableId" IS NOT NULL AND "receivableId" IS NULL)
  );
