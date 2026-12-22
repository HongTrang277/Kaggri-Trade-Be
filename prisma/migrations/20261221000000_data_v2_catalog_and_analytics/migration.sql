-- PBL6 Data V2: Standardized Catalog Hierarchy, Geography, Warehouses, Price History & Analytics
-- Additive & backward-compatible migration preserving all existing data and foreign keys.

CREATE TYPE "PriceSourceType" AS ENUM ('EXTERNAL_REFERENCE', 'DEMO_TRANSACTION', 'SIMULATED');
CREATE TYPE "DataImportRunStatus" AS ENUM ('RUNNING', 'SUCCEEDED', 'FAILED');

CREATE TABLE "commodities" (
    "id" UUID NOT NULL,
    "categoryId" UUID NOT NULL,
    "code" VARCHAR(64) NOT NULL,
    "name" VARCHAR(150) NOT NULL,
    "slug" VARCHAR(160) NOT NULL,
    "description" TEXT,
    "defaultSaleUnit" "SaleUnit" NOT NULL DEFAULT 'KG',
    "forecastEligible" BOOLEAN NOT NULL DEFAULT true,
    "excludeReason" VARCHAR(300),
    "displayOrder" INTEGER NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "commodities_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "commodity_varieties" (
    "id" UUID NOT NULL,
    "commodityId" UUID NOT NULL,
    "code" VARCHAR(64) NOT NULL,
    "name" VARCHAR(150) NOT NULL,
    "slug" VARCHAR(160) NOT NULL,
    "description" TEXT,
    "displayOrder" INTEGER NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "commodity_varieties_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "product_grades" (
    "id" UUID NOT NULL,
    "code" VARCHAR(32) NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "rankOrder" INTEGER NOT NULL DEFAULT 0,
    "description" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "product_grades_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "market_regions" (
    "code" VARCHAR(16) NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "displayOrder" INTEGER NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "market_regions_pkey" PRIMARY KEY ("code")
);

CREATE TABLE "provinces" (
    "code" VARCHAR(16) NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "regionCode" VARCHAR(16) NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "provinces_pkey" PRIMARY KEY ("code")
);

CREATE TABLE "vendor_warehouses" (
    "id" UUID NOT NULL,
    "vendorId" UUID NOT NULL,
    "code" VARCHAR(64) NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "provinceCode" VARCHAR(16) NOT NULL,
    "district" VARCHAR(120),
    "addressLine" VARCHAR(500),
    "isPrimary" BOOLEAN NOT NULL DEFAULT false,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "vendor_warehouses_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "vendor_service_areas" (
    "id" UUID NOT NULL,
    "vendorId" UUID NOT NULL,
    "regionCode" VARCHAR(16) NOT NULL,
    "provinceCode" VARCHAR(16),
    "leadTimeDays" INTEGER NOT NULL DEFAULT 2,
    "shippingNote" VARCHAR(300),
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "vendor_service_areas_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "product_price_history" (
    "id" UUID NOT NULL,
    "productId" UUID NOT NULL,
    "revisionId" UUID,
    "unitPriceVnd" INTEGER NOT NULL,
    "saleUnit" "SaleUnit" NOT NULL,
    "effectiveFrom" TIMESTAMPTZ(3) NOT NULL,
    "effectiveTo" TIMESTAMPTZ(3),
    "sourceType" "PriceSourceType" NOT NULL DEFAULT 'DEMO_TRANSACTION',
    "sourceRef" VARCHAR(250),
    "reason" VARCHAR(300),
    "idempotencyKey" VARCHAR(200),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "product_price_history_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "market_price_references" (
    "id" UUID NOT NULL,
    "catalogItemCode" VARCHAR(64) NOT NULL,
    "commodityId" UUID,
    "varietyId" UUID,
    "gradeId" UUID,
    "regionCode" VARCHAR(16),
    "provinceCode" VARCHAR(16),
    "saleUnit" "SaleUnit" NOT NULL DEFAULT 'KG',
    "priceType" VARCHAR(64) NOT NULL,
    "priceVnd" INTEGER NOT NULL,
    "minPriceVnd" INTEGER,
    "maxPriceVnd" INTEGER,
    "resolution" VARCHAR(24) NOT NULL,
    "observedDate" DATE NOT NULL,
    "publishedDate" DATE,
    "sourceType" "PriceSourceType" NOT NULL,
    "sourceName" VARCHAR(250) NOT NULL,
    "sourceUrl" VARCHAR(1000),
    "notes" TEXT,
    "sourceKey" VARCHAR(240) NOT NULL,
    "ingestedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "market_price_references_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "weekly_market_statistics" (
    "id" UUID NOT NULL,
    "catalogItemCode" VARCHAR(64) NOT NULL,
    "commodityId" UUID,
    "regionCode" VARCHAR(16) NOT NULL,
    "weekStart" DATE NOT NULL,
    "saleUnit" "SaleUnit" NOT NULL DEFAULT 'KG',
    "orderCount" INTEGER NOT NULL DEFAULT 0,
    "totalQuantity" DECIMAL(18,3) NOT NULL DEFAULT 0,
    "grossMerchandiseVnd" BIGINT NOT NULL DEFAULT 0,
    "avgUnitPriceVnd" INTEGER,
    "minUnitPriceVnd" INTEGER,
    "maxUnitPriceVnd" INTEGER,
    "activeVendorCount" INTEGER NOT NULL DEFAULT 0,
    "sourceType" "PriceSourceType" NOT NULL DEFAULT 'DEMO_TRANSACTION',
    "computedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "weekly_market_statistics_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "data_import_runs" (
    "id" UUID NOT NULL,
    "runType" VARCHAR(64) NOT NULL,
    "status" "DataImportRunStatus" NOT NULL DEFAULT 'RUNNING',
    "targetDb" VARCHAR(120) NOT NULL,
    "startedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMPTZ(3),
    "summary" JSONB,
    "errorMessage" TEXT,

    CONSTRAINT "data_import_runs_pkey" PRIMARY KEY ("id")
);

-- Backward-compatible columns on products and product_revisions
ALTER TABLE "products" ADD COLUMN "catalogItemCode" VARCHAR(64);

ALTER TABLE "product_revisions"
    ADD COLUMN "commodityId" UUID,
    ADD COLUMN "varietyId" UUID,
    ADD COLUMN "gradeId" UUID,
    ADD COLUMN "originProvinceCode" VARCHAR(16),
    ADD COLUMN "warehouseId" UUID,
    ADD COLUMN "catalogItemCode" VARCHAR(64),
    ADD COLUMN "processingForm" VARCHAR(120),
    ADD COLUMN "packWeightKg" DECIMAL(12,4);

-- Unique constraints & Indexes
CREATE UNIQUE INDEX "commodities_code_key" ON "commodities"("code");
CREATE UNIQUE INDEX "commodities_slug_key" ON "commodities"("slug");
CREATE INDEX "commodities_categoryId_isActive_displayOrder_idx" ON "commodities"("categoryId", "isActive", "displayOrder");

CREATE UNIQUE INDEX "commodity_varieties_code_key" ON "commodity_varieties"("code");
CREATE UNIQUE INDEX "commodity_varieties_slug_key" ON "commodity_varieties"("slug");
CREATE INDEX "commodity_varieties_commodityId_isActive_displayOrder_idx" ON "commodity_varieties"("commodityId", "isActive", "displayOrder");

CREATE UNIQUE INDEX "product_grades_code_key" ON "product_grades"("code");
CREATE INDEX "product_grades_isActive_rankOrder_idx" ON "product_grades"("isActive", "rankOrder");

CREATE UNIQUE INDEX "provinces_name_key" ON "provinces"("name");
CREATE INDEX "provinces_regionCode_isActive_idx" ON "provinces"("regionCode", "isActive");

CREATE UNIQUE INDEX "vendor_warehouses_vendorId_code_key" ON "vendor_warehouses"("vendorId", "code");
CREATE INDEX "vendor_warehouses_vendorId_isActive_idx" ON "vendor_warehouses"("vendorId", "isActive");
CREATE INDEX "vendor_warehouses_provinceCode_idx" ON "vendor_warehouses"("provinceCode");

CREATE UNIQUE INDEX "vendor_service_areas_vendorId_regionCode_provinceCode_key" ON "vendor_service_areas"("vendorId", "regionCode", "provinceCode");
CREATE INDEX "vendor_service_areas_vendorId_isActive_idx" ON "vendor_service_areas"("vendorId", "isActive");
CREATE INDEX "vendor_service_areas_regionCode_idx" ON "vendor_service_areas"("regionCode");

CREATE UNIQUE INDEX "product_price_history_idempotencyKey_key" ON "product_price_history"("idempotencyKey");
CREATE INDEX "product_price_history_productId_effectiveFrom_idx" ON "product_price_history"("productId", "effectiveFrom");
CREATE INDEX "product_price_history_sourceType_effectiveFrom_idx" ON "product_price_history"("sourceType", "effectiveFrom");

CREATE UNIQUE INDEX "market_price_references_sourceKey_key" ON "market_price_references"("sourceKey");
CREATE INDEX "market_price_references_catalogItemCode_observedDate_idx" ON "market_price_references"("catalogItemCode", "observedDate");
CREATE INDEX "market_price_references_commodityId_regionCode_observedDate_idx" ON "market_price_references"("commodityId", "regionCode", "observedDate");
CREATE INDEX "market_price_references_sourceType_observedDate_idx" ON "market_price_references"("sourceType", "observedDate");

CREATE UNIQUE INDEX "weekly_market_statistics_catalogItemCode_regionCode_weekSta_key" ON "weekly_market_statistics"("catalogItemCode", "regionCode", "weekStart", "sourceType");
CREATE INDEX "weekly_market_statistics_commodityId_regionCode_weekStart_idx" ON "weekly_market_statistics"("commodityId", "regionCode", "weekStart");
CREATE INDEX "weekly_market_statistics_weekStart_sourceType_idx" ON "weekly_market_statistics"("weekStart", "sourceType");

CREATE INDEX "data_import_runs_runType_startedAt_idx" ON "data_import_runs"("runType", "startedAt");

CREATE INDEX "products_catalogItemCode_idx" ON "products"("catalogItemCode");
CREATE INDEX "product_revisions_commodityId_status_idx" ON "product_revisions"("commodityId", "status");
CREATE INDEX "product_revisions_varietyId_idx" ON "product_revisions"("varietyId");
CREATE INDEX "product_revisions_gradeId_idx" ON "product_revisions"("gradeId");
CREATE INDEX "product_revisions_originProvinceCode_idx" ON "product_revisions"("originProvinceCode");
CREATE INDEX "product_revisions_warehouseId_idx" ON "product_revisions"("warehouseId");
CREATE INDEX "product_revisions_catalogItemCode_idx" ON "product_revisions"("catalogItemCode");

-- Foreign Keys
ALTER TABLE "commodities" ADD CONSTRAINT "commodities_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "categories"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "commodity_varieties" ADD CONSTRAINT "commodity_varieties_commodityId_fkey" FOREIGN KEY ("commodityId") REFERENCES "commodities"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "provinces" ADD CONSTRAINT "provinces_regionCode_fkey" FOREIGN KEY ("regionCode") REFERENCES "market_regions"("code") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "vendor_warehouses" ADD CONSTRAINT "vendor_warehouses_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "vendor_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "vendor_warehouses" ADD CONSTRAINT "vendor_warehouses_provinceCode_fkey" FOREIGN KEY ("provinceCode") REFERENCES "provinces"("code") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "vendor_service_areas" ADD CONSTRAINT "vendor_service_areas_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "vendor_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "vendor_service_areas" ADD CONSTRAINT "vendor_service_areas_regionCode_fkey" FOREIGN KEY ("regionCode") REFERENCES "market_regions"("code") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "vendor_service_areas" ADD CONSTRAINT "vendor_service_areas_provinceCode_fkey" FOREIGN KEY ("provinceCode") REFERENCES "provinces"("code") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "product_price_history" ADD CONSTRAINT "product_price_history_productId_fkey" FOREIGN KEY ("productId") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "product_price_history" ADD CONSTRAINT "product_price_history_revisionId_fkey" FOREIGN KEY ("revisionId") REFERENCES "product_revisions"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "market_price_references" ADD CONSTRAINT "market_price_references_commodityId_fkey" FOREIGN KEY ("commodityId") REFERENCES "commodities"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "market_price_references" ADD CONSTRAINT "market_price_references_varietyId_fkey" FOREIGN KEY ("varietyId") REFERENCES "commodity_varieties"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "market_price_references" ADD CONSTRAINT "market_price_references_gradeId_fkey" FOREIGN KEY ("gradeId") REFERENCES "product_grades"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "market_price_references" ADD CONSTRAINT "market_price_references_regionCode_fkey" FOREIGN KEY ("regionCode") REFERENCES "market_regions"("code") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "market_price_references" ADD CONSTRAINT "market_price_references_provinceCode_fkey" FOREIGN KEY ("provinceCode") REFERENCES "provinces"("code") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "weekly_market_statistics" ADD CONSTRAINT "weekly_market_statistics_commodityId_fkey" FOREIGN KEY ("commodityId") REFERENCES "commodities"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "weekly_market_statistics" ADD CONSTRAINT "weekly_market_statistics_regionCode_fkey" FOREIGN KEY ("regionCode") REFERENCES "market_regions"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "product_revisions" ADD CONSTRAINT "product_revisions_commodityId_fkey" FOREIGN KEY ("commodityId") REFERENCES "commodities"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "product_revisions" ADD CONSTRAINT "product_revisions_varietyId_fkey" FOREIGN KEY ("varietyId") REFERENCES "commodity_varieties"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "product_revisions" ADD CONSTRAINT "product_revisions_gradeId_fkey" FOREIGN KEY ("gradeId") REFERENCES "product_grades"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "product_revisions" ADD CONSTRAINT "product_revisions_originProvinceCode_fkey" FOREIGN KEY ("originProvinceCode") REFERENCES "provinces"("code") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "product_revisions" ADD CONSTRAINT "product_revisions_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "vendor_warehouses"("id") ON DELETE SET NULL ON UPDATE CASCADE;
