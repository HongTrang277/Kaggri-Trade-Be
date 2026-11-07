-- CreateEnum
CREATE TYPE "PaymentProviderCode" AS ENUM ('MOCK');

-- CreateEnum
CREATE TYPE "PaymentSummaryStatus" AS ENUM ('UNPAID', 'PENDING', 'PAID', 'PARTIALLY_REFUNDED', 'REFUNDED', 'REFUND_REQUIRED', 'CLOSED');

-- CreateEnum
CREATE TYPE "PaymentAttemptStatus" AS ENUM ('PENDING', 'SUCCEEDED', 'FAILED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "PaymentTransactionType" AS ENUM ('PAYMENT_CAPTURE', 'PAYMENT_REFUND');

-- CreateEnum
CREATE TYPE "PaymentTransactionStatus" AS ENUM ('SUCCEEDED', 'FAILED');

-- CreateEnum
CREATE TYPE "PaymentEventType" AS ENUM ('PAYMENT_SUCCESS', 'PAYMENT_FAILURE', 'PAYMENT_PENDING', 'PAYMENT_EXPIRED');

-- CreateEnum
CREATE TYPE "PaymentEventProcessingStatus" AS ENUM ('PROCESSED', 'IGNORED', 'RECONCILIATION_REQUIRED');

-- CreateEnum
CREATE TYPE "PaymentReconciliationReason" AS ENUM ('LATE_SUCCESS_ORDER_NOT_PAYABLE', 'AMOUNT_MISMATCH', 'DUPLICATE_CAPTURE', 'SUCCESS_AFTER_FAILURE', 'ALLOCATION_MISMATCH');

-- CreateEnum
CREATE TYPE "PaymentRefundStatus" AS ENUM ('PENDING', 'SUCCEEDED', 'FAILED');

-- CreateTable
CREATE TABLE "payments" (
    "id" UUID NOT NULL,
    "parentOrderId" UUID NOT NULL,
    "buyerId" UUID NOT NULL,
    "amountVnd" BIGINT NOT NULL,
    "currency" VARCHAR(3) NOT NULL DEFAULT 'VND',
    "status" "PaymentSummaryStatus" NOT NULL DEFAULT 'UNPAID',
    "successfulAttemptId" UUID,
    "paidAt" TIMESTAMPTZ(3),
    "requiresReconciliation" BOOLEAN NOT NULL DEFAULT false,
    "reconciliationReason" "PaymentReconciliationReason",
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "payments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_attempts" (
    "id" UUID NOT NULL,
    "paymentId" UUID NOT NULL,
    "provider" "PaymentProviderCode" NOT NULL,
    "providerReference" VARCHAR(120) NOT NULL,
    "idempotencyKey" VARCHAR(128) NOT NULL,
    "status" "PaymentAttemptStatus" NOT NULL DEFAULT 'PENDING',
    "amountVnd" BIGINT NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "completedAt" TIMESTAMPTZ(3),
    "failureCode" VARCHAR(60),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "payment_attempts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_transactions" (
    "id" UUID NOT NULL,
    "paymentId" UUID NOT NULL,
    "attemptId" UUID,
    "refundId" UUID,
    "provider" "PaymentProviderCode" NOT NULL,
    "providerTransactionId" VARCHAR(150) NOT NULL,
    "transactionType" "PaymentTransactionType" NOT NULL,
    "amountVnd" BIGINT NOT NULL,
    "status" "PaymentTransactionStatus" NOT NULL,
    "occurredAt" TIMESTAMPTZ(3) NOT NULL,
    "recordedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "metadata" JSONB,

    CONSTRAINT "payment_transactions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_events" (
    "id" UUID NOT NULL,
    "paymentId" UUID NOT NULL,
    "attemptId" UUID NOT NULL,
    "provider" "PaymentProviderCode" NOT NULL,
    "providerEventId" VARCHAR(180) NOT NULL,
    "eventType" "PaymentEventType" NOT NULL,
    "processingStatus" "PaymentEventProcessingStatus" NOT NULL,
    "occurredAt" TIMESTAMPTZ(3) NOT NULL,
    "receivedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processedAt" TIMESTAMPTZ(3),
    "sanitizedMetadata" JSONB,

    CONSTRAINT "payment_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_allocations" (
    "id" UUID NOT NULL,
    "paymentId" UUID NOT NULL,
    "vendorOrderId" UUID NOT NULL,
    "merchandiseAmountVnd" BIGINT NOT NULL,
    "shippingAmountVnd" BIGINT NOT NULL,
    "totalAllocatedVnd" BIGINT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payment_allocations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_refunds" (
    "id" UUID NOT NULL,
    "paymentId" UUID NOT NULL,
    "refundReference" VARCHAR(200) NOT NULL,
    "amountVnd" BIGINT NOT NULL,
    "reason" TEXT NOT NULL,
    "status" "PaymentRefundStatus" NOT NULL DEFAULT 'PENDING',
    "approvedByUserId" UUID,
    "providerRefundReference" VARCHAR(150),
    "failureCode" VARCHAR(60),
    "executionCount" INTEGER NOT NULL DEFAULT 0,
    "requestedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "payment_refunds_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_refund_allocations" (
    "id" UUID NOT NULL,
    "refundId" UUID NOT NULL,
    "vendorOrderId" UUID NOT NULL,
    "amountVnd" BIGINT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payment_refund_allocations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_audit_events" (
    "id" UUID NOT NULL,
    "paymentId" UUID NOT NULL,
    "attemptId" UUID,
    "refundId" UUID,
    "actorType" "OrderActorType" NOT NULL,
    "actorUserId" UUID,
    "action" VARCHAR(60) NOT NULL,
    "previousStatus" VARCHAR(50),
    "nextStatus" VARCHAR(50),
    "requestId" VARCHAR(100),
    "occurredAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "metadata" JSONB,

    CONSTRAINT "payment_audit_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "payments_parentOrderId_key" ON "payments"("parentOrderId");

-- CreateIndex
CREATE UNIQUE INDEX "payments_successfulAttemptId_key" ON "payments"("successfulAttemptId");

-- CreateIndex
CREATE INDEX "payments_buyerId_createdAt_idx" ON "payments"("buyerId", "createdAt");

-- CreateIndex
CREATE INDEX "payments_status_createdAt_idx" ON "payments"("status", "createdAt");

-- CreateIndex
CREATE INDEX "payments_requiresReconciliation_idx" ON "payments"("requiresReconciliation");

-- CreateIndex
CREATE INDEX "payment_attempts_paymentId_createdAt_idx" ON "payment_attempts"("paymentId", "createdAt");

-- CreateIndex
CREATE INDEX "payment_attempts_status_expiresAt_idx" ON "payment_attempts"("status", "expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "payment_attempts_provider_providerReference_key" ON "payment_attempts"("provider", "providerReference");

-- CreateIndex
CREATE UNIQUE INDEX "payment_attempts_paymentId_idempotencyKey_key" ON "payment_attempts"("paymentId", "idempotencyKey");

-- CreateIndex
CREATE INDEX "payment_transactions_paymentId_occurredAt_idx" ON "payment_transactions"("paymentId", "occurredAt");

-- CreateIndex
CREATE UNIQUE INDEX "payment_transactions_provider_transactionType_providerTrans_key" ON "payment_transactions"("provider", "transactionType", "providerTransactionId");

-- CreateIndex
CREATE INDEX "payment_events_paymentId_receivedAt_idx" ON "payment_events"("paymentId", "receivedAt");

-- CreateIndex
CREATE INDEX "payment_events_processingStatus_idx" ON "payment_events"("processingStatus");

-- CreateIndex
CREATE UNIQUE INDEX "payment_events_provider_providerEventId_key" ON "payment_events"("provider", "providerEventId");

-- CreateIndex
CREATE INDEX "payment_allocations_vendorOrderId_idx" ON "payment_allocations"("vendorOrderId");

-- CreateIndex
CREATE UNIQUE INDEX "payment_allocations_paymentId_vendorOrderId_key" ON "payment_allocations"("paymentId", "vendorOrderId");

-- CreateIndex
CREATE UNIQUE INDEX "payment_refunds_refundReference_key" ON "payment_refunds"("refundReference");

-- CreateIndex
CREATE INDEX "payment_refunds_paymentId_requestedAt_idx" ON "payment_refunds"("paymentId", "requestedAt");

-- CreateIndex
CREATE INDEX "payment_refunds_status_idx" ON "payment_refunds"("status");

-- CreateIndex
CREATE INDEX "payment_refund_allocations_vendorOrderId_idx" ON "payment_refund_allocations"("vendorOrderId");

-- CreateIndex
CREATE UNIQUE INDEX "payment_refund_allocations_refundId_vendorOrderId_key" ON "payment_refund_allocations"("refundId", "vendorOrderId");

-- CreateIndex
CREATE INDEX "payment_audit_events_paymentId_occurredAt_idx" ON "payment_audit_events"("paymentId", "occurredAt");

-- CreateIndex
CREATE INDEX "payment_audit_events_action_occurredAt_idx" ON "payment_audit_events"("action", "occurredAt");

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_parentOrderId_fkey" FOREIGN KEY ("parentOrderId") REFERENCES "parent_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_buyerId_fkey" FOREIGN KEY ("buyerId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_successfulAttemptId_fkey" FOREIGN KEY ("successfulAttemptId") REFERENCES "payment_attempts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_attempts" ADD CONSTRAINT "payment_attempts_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_transactions" ADD CONSTRAINT "payment_transactions_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_transactions" ADD CONSTRAINT "payment_transactions_attemptId_fkey" FOREIGN KEY ("attemptId") REFERENCES "payment_attempts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_transactions" ADD CONSTRAINT "payment_transactions_refundId_fkey" FOREIGN KEY ("refundId") REFERENCES "payment_refunds"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_events" ADD CONSTRAINT "payment_events_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_events" ADD CONSTRAINT "payment_events_attemptId_fkey" FOREIGN KEY ("attemptId") REFERENCES "payment_attempts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_vendorOrderId_fkey" FOREIGN KEY ("vendorOrderId") REFERENCES "vendor_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_refunds" ADD CONSTRAINT "payment_refunds_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_refunds" ADD CONSTRAINT "payment_refunds_approvedByUserId_fkey" FOREIGN KEY ("approvedByUserId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_refund_allocations" ADD CONSTRAINT "payment_refund_allocations_refundId_fkey" FOREIGN KEY ("refundId") REFERENCES "payment_refunds"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_refund_allocations" ADD CONSTRAINT "payment_refund_allocations_vendorOrderId_fkey" FOREIGN KEY ("vendorOrderId") REFERENCES "vendor_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_audit_events" ADD CONSTRAINT "payment_audit_events_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_audit_events" ADD CONSTRAINT "payment_audit_events_actorUserId_fkey" FOREIGN KEY ("actorUserId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Financial invariants Prisma cannot express. PostgreSQL is the source of truth.
-- At most one active attempt and one successful attempt per payment obligation.
CREATE UNIQUE INDEX "payment_attempts_one_pending_per_payment" ON "payment_attempts"("paymentId") WHERE "status" = 'PENDING';
CREATE UNIQUE INDEX "payment_attempts_one_succeeded_per_payment" ON "payment_attempts"("paymentId") WHERE "status" = 'SUCCEEDED';
-- BR-PAY-005: one successful capture per order, even if application logic is bypassed.
CREATE UNIQUE INDEX "payment_transactions_one_capture_per_payment" ON "payment_transactions"("paymentId") WHERE "transactionType" = 'PAYMENT_CAPTURE' AND "status" = 'SUCCEEDED';

ALTER TABLE "payments" ADD CONSTRAINT "payments_amount_positive" CHECK ("amountVnd" > 0);
ALTER TABLE "payments" ADD CONSTRAINT "payments_currency_vnd" CHECK ("currency" = 'VND');
ALTER TABLE "payment_attempts" ADD CONSTRAINT "payment_attempts_amount_positive" CHECK ("amountVnd" > 0);
ALTER TABLE "payment_transactions" ADD CONSTRAINT "payment_transactions_amount_positive" CHECK ("amountVnd" > 0);
ALTER TABLE "payment_transactions" ADD CONSTRAINT "payment_transactions_refund_link" CHECK (("transactionType" = 'PAYMENT_REFUND') = ("refundId" IS NOT NULL));
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_amounts_valid" CHECK ("merchandiseAmountVnd" >= 0 AND "shippingAmountVnd" >= 0 AND "totalAllocatedVnd" = "merchandiseAmountVnd" + "shippingAmountVnd");
ALTER TABLE "payment_refunds" ADD CONSTRAINT "payment_refunds_amount_positive" CHECK ("amountVnd" > 0);
ALTER TABLE "payment_refund_allocations" ADD CONSTRAINT "payment_refund_allocations_amount_positive" CHECK ("amountVnd" > 0);
