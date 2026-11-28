-- AlterTable
ALTER TABLE "receivables" ADD COLUMN "paidAmountVnd" BIGINT NOT NULL DEFAULT 0;

-- Backfill existing receivables based on originalAmountVnd - outstandingAmountVnd
UPDATE "receivables"
SET "paidAmountVnd" = GREATEST(0, "originalAmountVnd" - "outstandingAmountVnd");
