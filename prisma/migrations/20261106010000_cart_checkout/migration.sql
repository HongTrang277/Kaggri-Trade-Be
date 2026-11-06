-- CreateEnum
CREATE TYPE "CheckoutType" AS ENUM ('IN_STOCK', 'PREORDER');

-- CreateTable
CREATE TABLE "carts" (
    "id" UUID NOT NULL,
    "buyerId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "carts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cart_items" (
    "id" UUID NOT NULL,
    "cartId" UUID NOT NULL,
    "productId" UUID NOT NULL,
    "quantity" DECIMAL(18,3) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "cart_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "checkout_quotes" (
    "id" UUID NOT NULL,
    "buyerId" UUID NOT NULL,
    "checkoutType" "CheckoutType" NOT NULL,
    "deliveryAddressSnapshot" JSONB NOT NULL,
    "merchandiseSubtotalVnd" BIGINT NOT NULL,
    "shippingFeeVnd" BIGINT NOT NULL,
    "totalVnd" BIGINT NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "consumedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "checkout_quotes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "checkout_quote_vendor_groups" (
    "id" UUID NOT NULL,
    "quoteId" UUID NOT NULL,
    "vendorId" UUID NOT NULL,
    "merchandiseSubtotalVnd" BIGINT NOT NULL,
    "shippingFeeVnd" BIGINT NOT NULL,
    "totalVnd" BIGINT NOT NULL,

    CONSTRAINT "checkout_quote_vendor_groups_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "checkout_quote_items" (
    "id" UUID NOT NULL,
    "quoteId" UUID NOT NULL,
    "vendorGroupId" UUID NOT NULL,
    "productId" UUID NOT NULL,
    "vendorId" UUID NOT NULL,
    "publishedRevisionId" UUID NOT NULL,
    "productNameSnapshot" VARCHAR(200) NOT NULL,
    "saleUnitSnapshot" "SaleUnit" NOT NULL,
    "unitPriceVnd" BIGINT NOT NULL,
    "quantity" DECIMAL(18,3) NOT NULL,
    "minimumOrderQuantitySnapshot" DECIMAL(18,3) NOT NULL,
    "lineSubtotalVnd" BIGINT NOT NULL,
    "availabilityAtPreview" "CheckoutType" NOT NULL,

    CONSTRAINT "checkout_quote_items_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "carts_buyerId_key" ON "carts"("buyerId");

-- CreateIndex
CREATE INDEX "cart_items_cartId_idx" ON "cart_items"("cartId");

-- CreateIndex
CREATE INDEX "cart_items_productId_idx" ON "cart_items"("productId");

-- CreateIndex
CREATE UNIQUE INDEX "cart_items_cartId_productId_key" ON "cart_items"("cartId", "productId");

-- CreateIndex
CREATE INDEX "checkout_quotes_buyerId_createdAt_idx" ON "checkout_quotes"("buyerId", "createdAt");

-- CreateIndex
CREATE INDEX "checkout_quotes_expiresAt_consumedAt_idx" ON "checkout_quotes"("expiresAt", "consumedAt");

-- CreateIndex
CREATE INDEX "checkout_quote_vendor_groups_quoteId_idx" ON "checkout_quote_vendor_groups"("quoteId");

-- CreateIndex
CREATE INDEX "checkout_quote_vendor_groups_vendorId_idx" ON "checkout_quote_vendor_groups"("vendorId");

-- CreateIndex
CREATE INDEX "checkout_quote_items_quoteId_idx" ON "checkout_quote_items"("quoteId");

-- CreateIndex
CREATE INDEX "checkout_quote_items_vendorGroupId_idx" ON "checkout_quote_items"("vendorGroupId");

-- CreateIndex
CREATE INDEX "checkout_quote_items_productId_idx" ON "checkout_quote_items"("productId");

-- AddForeignKey
ALTER TABLE "carts" ADD CONSTRAINT "carts_buyerId_fkey" FOREIGN KEY ("buyerId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cart_items" ADD CONSTRAINT "cart_items_cartId_fkey" FOREIGN KEY ("cartId") REFERENCES "carts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cart_items" ADD CONSTRAINT "cart_items_productId_fkey" FOREIGN KEY ("productId") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "checkout_quotes" ADD CONSTRAINT "checkout_quotes_buyerId_fkey" FOREIGN KEY ("buyerId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "checkout_quote_vendor_groups" ADD CONSTRAINT "checkout_quote_vendor_groups_quoteId_fkey" FOREIGN KEY ("quoteId") REFERENCES "checkout_quotes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "checkout_quote_vendor_groups" ADD CONSTRAINT "checkout_quote_vendor_groups_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "vendor_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "checkout_quote_items" ADD CONSTRAINT "checkout_quote_items_quoteId_fkey" FOREIGN KEY ("quoteId") REFERENCES "checkout_quotes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "checkout_quote_items" ADD CONSTRAINT "checkout_quote_items_vendorGroupId_fkey" FOREIGN KEY ("vendorGroupId") REFERENCES "checkout_quote_vendor_groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "checkout_quote_items" ADD CONSTRAINT "checkout_quote_items_productId_fkey" FOREIGN KEY ("productId") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "checkout_quote_items" ADD CONSTRAINT "checkout_quote_items_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "vendor_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "checkout_quote_items" ADD CONSTRAINT "checkout_quote_items_publishedRevisionId_fkey" FOREIGN KEY ("publishedRevisionId") REFERENCES "product_revisions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
