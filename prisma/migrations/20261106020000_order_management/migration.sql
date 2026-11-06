-- CreateEnum
CREATE TYPE "ParentOrderStatus" AS ENUM ('AWAITING_VENDOR_CONFIRMATION', 'READY_FOR_PAYMENT', 'PENDING_PAYMENT', 'PAID', 'PROCESSING', 'READY_TO_SHIP', 'SHIPPED', 'DELIVERED', 'COMPLETED', 'CANCELLED', 'PAYMENT_EXPIRED', 'CONFIRMATION_EXPIRED');

-- CreateEnum
CREATE TYPE "VendorOrderStatus" AS ENUM ('AWAITING_CONFIRMATION', 'CONFIRMED', 'PENDING_PAYMENT', 'PAID', 'PREPARING', 'READY_TO_SHIP', 'SHIPPED', 'DELIVERED', 'COMPLETED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "PaymentStatus" AS ENUM ('NOT_REQUESTED', 'PENDING', 'SUCCEEDED', 'FAILED', 'EXPIRED', 'REFUND_REQUIRED', 'REFUND_PENDING', 'REFUNDED');

-- CreateEnum
CREATE TYPE "ReservationStatus" AS ENUM ('ACTIVE', 'RELEASED', 'CONSUMED');

-- CreateEnum
CREATE TYPE "OrderActorType" AS ENUM ('BUYER', 'VENDOR', 'ADMIN', 'SYSTEM');

-- CreateTable
CREATE TABLE "parent_orders" (
    "id" UUID NOT NULL,
    "orderNumber" VARCHAR(50) NOT NULL,
    "buyerId" UUID NOT NULL,
    "checkoutQuoteId" UUID NOT NULL,
    "checkoutType" "CheckoutType" NOT NULL,
    "status" "ParentOrderStatus" NOT NULL,
    "paymentStatus" "PaymentStatus" NOT NULL DEFAULT 'NOT_REQUESTED',
    "merchandiseSubtotalVnd" BIGINT NOT NULL,
    "shippingFeeVnd" BIGINT NOT NULL,
    "totalVnd" BIGINT NOT NULL,
    "deliveryAddressSnapshot" JSONB NOT NULL,
    "paymentExpiresAt" TIMESTAMPTZ(3),
    "confirmationExpiresAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "parent_orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vendor_orders" (
    "id" UUID NOT NULL,
    "orderNumber" VARCHAR(60) NOT NULL,
    "parentOrderId" UUID NOT NULL,
    "vendorId" UUID NOT NULL,
    "status" "VendorOrderStatus" NOT NULL,
    "merchandiseSubtotalVnd" BIGINT NOT NULL,
    "shippingFeeVnd" BIGINT NOT NULL,
    "totalVnd" BIGINT NOT NULL,
    "confirmedAt" TIMESTAMPTZ(3),
    "rejectionReason" TEXT,
    "estimatedReadyAt" TIMESTAMPTZ(3),
    "vendorNote" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "vendor_orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "order_items" (
    "id" UUID NOT NULL,
    "vendorOrderId" UUID NOT NULL,
    "productId" UUID NOT NULL,
    "publishedRevisionId" UUID NOT NULL,
    "productNameSnapshot" VARCHAR(200) NOT NULL,
    "saleUnitSnapshot" "SaleUnit" NOT NULL,
    "unitPriceVnd" BIGINT NOT NULL,
    "quantity" DECIMAL(18,3) NOT NULL,
    "minimumOrderQuantitySnapshot" DECIMAL(18,3) NOT NULL,
    "lineSubtotalVnd" BIGINT NOT NULL,

    CONSTRAINT "order_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inventory_reservations" (
    "id" UUID NOT NULL,
    "orderItemId" UUID NOT NULL,
    "productId" UUID NOT NULL,
    "quantity" DECIMAL(18,3) NOT NULL,
    "status" "ReservationStatus" NOT NULL DEFAULT 'ACTIVE',
    "expiresAt" TIMESTAMPTZ(3),
    "releasedAt" TIMESTAMPTZ(3),
    "consumedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "inventory_reservations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "order_status_history" (
    "id" UUID NOT NULL,
    "parentOrderId" UUID NOT NULL,
    "vendorOrderId" UUID,
    "actorUserId" UUID,
    "actorType" "OrderActorType" NOT NULL,
    "previousStatus" VARCHAR(50) NOT NULL,
    "newStatus" VARCHAR(50) NOT NULL,
    "reason" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "order_status_history_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "order_idempotency_records" (
    "id" UUID NOT NULL,
    "buyerId" UUID NOT NULL,
    "idempotencyKey" VARCHAR(128) NOT NULL,
    "requestHash" CHAR(64) NOT NULL,
    "parentOrderId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "order_idempotency_records_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "parent_orders_orderNumber_key" ON "parent_orders"("orderNumber");
CREATE INDEX "parent_orders_buyerId_status_idx" ON "parent_orders"("buyerId", "status");
CREATE INDEX "parent_orders_status_paymentExpiresAt_idx" ON "parent_orders"("status", "paymentExpiresAt");
CREATE INDEX "parent_orders_status_confirmationExpiresAt_idx" ON "parent_orders"("status", "confirmationExpiresAt");
CREATE INDEX "parent_orders_createdAt_idx" ON "parent_orders"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "vendor_orders_orderNumber_key" ON "vendor_orders"("orderNumber");
CREATE INDEX "vendor_orders_parentOrderId_idx" ON "vendor_orders"("parentOrderId");
CREATE INDEX "vendor_orders_vendorId_status_idx" ON "vendor_orders"("vendorId", "status");

-- CreateIndex
CREATE INDEX "order_items_vendorOrderId_idx" ON "order_items"("vendorOrderId");
CREATE INDEX "order_items_productId_idx" ON "order_items"("productId");

-- CreateIndex
CREATE INDEX "inventory_reservations_orderItemId_idx" ON "inventory_reservations"("orderItemId");
CREATE INDEX "inventory_reservations_productId_status_idx" ON "inventory_reservations"("productId", "status");
CREATE INDEX "inventory_reservations_status_expiresAt_idx" ON "inventory_reservations"("status", "expiresAt");

-- CreateIndex
CREATE INDEX "order_status_history_parentOrderId_createdAt_idx" ON "order_status_history"("parentOrderId", "createdAt");
CREATE INDEX "order_status_history_vendorOrderId_idx" ON "order_status_history"("vendorOrderId");

-- CreateIndex
CREATE UNIQUE INDEX "order_idempotency_records_buyerId_idempotencyKey_key" ON "order_idempotency_records"("buyerId", "idempotencyKey");
CREATE INDEX "order_idempotency_records_parentOrderId_idx" ON "order_idempotency_records"("parentOrderId");

-- AddForeignKey
ALTER TABLE "parent_orders" ADD CONSTRAINT "parent_orders_buyerId_fkey" FOREIGN KEY ("buyerId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "parent_orders" ADD CONSTRAINT "parent_orders_checkoutQuoteId_fkey" FOREIGN KEY ("checkoutQuoteId") REFERENCES "checkout_quotes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_orders" ADD CONSTRAINT "vendor_orders_parentOrderId_fkey" FOREIGN KEY ("parentOrderId") REFERENCES "parent_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "vendor_orders" ADD CONSTRAINT "vendor_orders_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "vendor_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_vendorOrderId_fkey" FOREIGN KEY ("vendorOrderId") REFERENCES "vendor_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_productId_fkey" FOREIGN KEY ("productId") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_publishedRevisionId_fkey" FOREIGN KEY ("publishedRevisionId") REFERENCES "product_revisions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_reservations" ADD CONSTRAINT "inventory_reservations_orderItemId_fkey" FOREIGN KEY ("orderItemId") REFERENCES "order_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "inventory_reservations" ADD CONSTRAINT "inventory_reservations_productId_fkey" FOREIGN KEY ("productId") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_status_history" ADD CONSTRAINT "order_status_history_parentOrderId_fkey" FOREIGN KEY ("parentOrderId") REFERENCES "parent_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "order_status_history" ADD CONSTRAINT "order_status_history_vendorOrderId_fkey" FOREIGN KEY ("vendorOrderId") REFERENCES "vendor_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "order_status_history" ADD CONSTRAINT "order_status_history_actorUserId_fkey" FOREIGN KEY ("actorUserId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_idempotency_records" ADD CONSTRAINT "order_idempotency_records_parentOrderId_fkey" FOREIGN KEY ("parentOrderId") REFERENCES "parent_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;
