-- AlterTable
ALTER TABLE "checkout_quote_items" ADD COLUMN "sourceCartItemId" UUID;
ALTER TABLE "checkout_quote_items" ADD COLUMN "sourceCartItemUpdatedAt" TIMESTAMPTZ(3);
