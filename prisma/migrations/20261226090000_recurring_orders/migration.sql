-- CreateEnum
CREATE TYPE "RecurringOrderStatus" AS ENUM ('PENDING_VENDOR', 'ACTIVE', 'PAUSED', 'REJECTED', 'CANCELLED', 'COMPLETED');

-- CreateEnum
CREATE TYPE "RecurringOccurrenceStatus" AS ENUM ('AWAITING_BUYER', 'ORDERED', 'SKIPPED', 'EXPIRED');

-- AlterTable
ALTER TABLE "checkout_quotes" ADD COLUMN     "recurringOccurrenceId" UUID;

-- CreateTable
CREATE TABLE "recurring_orders" (
    "id" UUID NOT NULL,
    "buyerId" UUID NOT NULL,
    "vendorId" UUID NOT NULL,
    "productId" UUID NOT NULL,
    "productNameSnapshot" VARCHAR(200) NOT NULL,
    "saleUnitSnapshot" "SaleUnit" NOT NULL,
    "referenceUnitPriceVnd" INTEGER NOT NULL,
    "quantity" DECIMAL(18,3) NOT NULL,
    "weekdays" INTEGER[],
    "intervalWeeks" INTEGER NOT NULL DEFAULT 1,
    "startDate" DATE NOT NULL,
    "endDate" DATE NOT NULL,
    "nextDeliveryDate" DATE,
    "deliveryAddressSnapshot" JSONB NOT NULL,
    "status" "RecurringOrderStatus" NOT NULL DEFAULT 'PENDING_VENDOR',
    "respondedAt" TIMESTAMPTZ(3),
    "rejectionReason" VARCHAR(500),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "recurring_orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "recurring_order_occurrences" (
    "id" UUID NOT NULL,
    "recurringOrderId" UUID NOT NULL,
    "deliveryDate" DATE NOT NULL,
    "status" "RecurringOccurrenceStatus" NOT NULL DEFAULT 'AWAITING_BUYER',
    "parentOrderId" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "recurring_order_occurrences_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "recurring_orders_buyerId_createdAt_idx" ON "recurring_orders"("buyerId", "createdAt");

-- CreateIndex
CREATE INDEX "recurring_orders_vendorId_status_idx" ON "recurring_orders"("vendorId", "status");

-- CreateIndex
CREATE INDEX "recurring_orders_productId_idx" ON "recurring_orders"("productId");

-- CreateIndex
CREATE INDEX "recurring_orders_status_nextDeliveryDate_idx" ON "recurring_orders"("status", "nextDeliveryDate");

-- CreateIndex
CREATE UNIQUE INDEX "recurring_order_occurrences_parentOrderId_key" ON "recurring_order_occurrences"("parentOrderId");

-- CreateIndex
CREATE INDEX "recurring_order_occurrences_status_deliveryDate_idx" ON "recurring_order_occurrences"("status", "deliveryDate");

-- CreateIndex
CREATE UNIQUE INDEX "recurring_order_occurrences_recurringOrderId_deliveryDate_key" ON "recurring_order_occurrences"("recurringOrderId", "deliveryDate");

-- CreateIndex
CREATE INDEX "checkout_quotes_recurringOccurrenceId_idx" ON "checkout_quotes"("recurringOccurrenceId");

-- AddForeignKey
ALTER TABLE "checkout_quotes" ADD CONSTRAINT "checkout_quotes_recurringOccurrenceId_fkey" FOREIGN KEY ("recurringOccurrenceId") REFERENCES "recurring_order_occurrences"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recurring_orders" ADD CONSTRAINT "recurring_orders_buyerId_fkey" FOREIGN KEY ("buyerId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recurring_orders" ADD CONSTRAINT "recurring_orders_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "vendor_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recurring_orders" ADD CONSTRAINT "recurring_orders_productId_fkey" FOREIGN KEY ("productId") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recurring_order_occurrences" ADD CONSTRAINT "recurring_order_occurrences_recurringOrderId_fkey" FOREIGN KEY ("recurringOrderId") REFERENCES "recurring_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recurring_order_occurrences" ADD CONSTRAINT "recurring_order_occurrences_parentOrderId_fkey" FOREIGN KEY ("parentOrderId") REFERENCES "parent_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

