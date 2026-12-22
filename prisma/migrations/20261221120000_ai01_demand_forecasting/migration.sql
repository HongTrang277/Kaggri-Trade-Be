-- AI-01 Demand Forecasting (Dual-Scope VENDOR & MARKET)
-- Additive, backward-compatible migration with scope-ownership CHECK constraints
-- and conditional unique indexes per PBL6-AI-01-DEMAND-PLAN.md Section D1.

CREATE TYPE "ForecastScope" AS ENUM ('VENDOR', 'MARKET');
CREATE TYPE "ForecastLevel" AS ENUM ('ITEM', 'COMMODITY', 'CATEGORY', 'PLATFORM');
CREATE TYPE "ForecastRunStatus" AS ENUM ('RUNNING', 'PUBLISHED', 'FAILED', 'SUPERSEDED');
CREATE TYPE "DemandForecastStatus" AS ENUM ('OK', 'LOW_HISTORY', 'INSUFFICIENT_HISTORY', 'UNSUPPORTED_UNIT', 'NO_DATA', 'RESTRICTED');

CREATE TABLE "forecast_runs" (
    "id" UUID NOT NULL,
    "runKey" VARCHAR(180) NOT NULL,
    "runType" VARCHAR(64) NOT NULL DEFAULT 'AI01_DEMAND_V2',
    "status" "ForecastRunStatus" NOT NULL DEFAULT 'RUNNING',
    "modelVersion" VARCHAR(120) NOT NULL,
    "datasetVersion" VARCHAR(64) NOT NULL,
    "datasetInputDigest" VARCHAR(128) NOT NULL,
    "originWeekIndex" INTEGER NOT NULL,
    "originWeekStart" DATE NOT NULL,
    "historyWeek0" DATE NOT NULL,
    "historyWeekLast" DATE NOT NULL,
    "timezone" VARCHAR(64) NOT NULL DEFAULT 'Asia/Ho_Chi_Minh',
    "seed" INTEGER NOT NULL,
    "isDemoSnapshot" BOOLEAN NOT NULL DEFAULT true,
    "hasSimulatedData" BOOLEAN NOT NULL DEFAULT true,
    "selectedMethodsJson" JSONB,
    "metricsSummaryJson" JSONB,
    "countsJson" JSONB,
    "checksumsJson" JSONB,
    "errorMessage" TEXT,
    "startedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "publishedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "forecast_runs_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "demand_forecasts" (
    "id" UUID NOT NULL,
    "runId" UUID NOT NULL,
    "scope" "ForecastScope" NOT NULL,
    "level" "ForecastLevel" NOT NULL,
    "vendorId" UUID,
    "vendorName" VARCHAR(200),
    "seriesCode" VARCHAR(120) NOT NULL,
    "seriesName" VARCHAR(200) NOT NULL,
    "catalogItemCode" VARCHAR(64),
    "commodityCode" VARCHAR(64),
    "categorySlug" VARCHAR(140),
    "regionCode" VARCHAR(16) NOT NULL,
    "saleUnit" VARCHAR(16) NOT NULL DEFAULT 'KG',
    "skuList" TEXT,
    "originWeekIndex" INTEGER NOT NULL,
    "originWeekStart" DATE NOT NULL,
    "horizonH" INTEGER NOT NULL,
    "targetWeekIndex" INTEGER NOT NULL,
    "targetWeekStart" DATE NOT NULL,
    "validHistoryWeeks" INTEGER NOT NULL DEFAULT 0,
    "contributingVendors13wDemo" INTEGER NOT NULL DEFAULT 0,
    "contributingVendors13wAll" INTEGER NOT NULL DEFAULT 0,
    "status" "DemandForecastStatus" NOT NULL,
    "statusReason" TEXT,
    "committedQtyKg" DECIMAL(18,3) NOT NULL DEFAULT 0,
    "committedDemoQtyKg" DECIMAL(18,3) NOT NULL DEFAULT 0,
    "committedSimQtyKg" DECIMAL(18,3) NOT NULL DEFAULT 0,
    "p10" DECIMAL(18,3),
    "p50" DECIMAL(18,3),
    "p90" DECIMAL(18,3),
    "lgbP50" DECIMAL(18,3),
    "expectedAdditionalKg" DECIMAL(18,3),
    "recent4wAvgKg" DECIMAL(18,3),
    "trendDiffKg" DECIMAL(18,3),
    "trendPct" DECIMAL(10,2),
    "method" VARCHAR(64) NOT NULL,
    "simulatedSharePct" DECIMAL(6,2) NOT NULL DEFAULT 0,
    "hasSimulatedData" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "demand_forecasts_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "chk_demand_forecasts_scope_vendor" CHECK (
        ("scope" = 'VENDOR' AND "vendorId" IS NOT NULL)
        OR ("scope" = 'MARKET' AND "vendorId" IS NULL)
    ),
    CONSTRAINT "chk_demand_forecasts_horizon" CHECK ("horizonH" BETWEEN 1 AND 4),
    CONSTRAINT "chk_demand_forecasts_quantiles" CHECK (
        ("p10" IS NULL AND "p50" IS NULL AND "p90" IS NULL)
        OR ("p10" >= 0 AND "p10" <= "p50" AND "p50" <= "p90")
    )
);

CREATE TABLE "demand_history_points" (
    "id" UUID NOT NULL,
    "runId" UUID NOT NULL,
    "scope" "ForecastScope" NOT NULL,
    "level" "ForecastLevel" NOT NULL,
    "vendorId" UUID,
    "seriesCode" VARCHAR(120) NOT NULL,
    "regionCode" VARCHAR(16) NOT NULL,
    "weekIndex" INTEGER NOT NULL,
    "weekStart" DATE NOT NULL,
    "orderedQtyKg" DECIMAL(18,3),
    "demoQtyKg" DECIMAL(18,3) NOT NULL DEFAULT 0,
    "simQtyKg" DECIMAL(18,3) NOT NULL DEFAULT 0,
    "unmetQtyKg" DECIMAL(18,3) NOT NULL DEFAULT 0,
    "stockoutFlag" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "demand_history_points_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "chk_demand_history_scope_vendor" CHECK (
        ("scope" = 'VENDOR' AND "vendorId" IS NOT NULL)
        OR ("scope" = 'MARKET' AND "vendorId" IS NULL)
    )
);

CREATE TABLE "vendor_demand_inventory_checks" (
    "id" UUID NOT NULL,
    "runId" UUID NOT NULL,
    "vendorId" UUID NOT NULL,
    "catalogItemCode" VARCHAR(64) NOT NULL,
    "originWeekIndex" INTEGER NOT NULL,
    "targetWeekIndex" INTEGER NOT NULL,
    "targetWeekStart" DATE NOT NULL,
    "onHandKg" DECIMAL(18,3),
    "reservedKg" DECIMAL(18,3),
    "availableKg" DECIMAL(18,3),
    "activeReservationKg" DECIMAL(18,3),
    "committedDemoKg" DECIMAL(18,3) NOT NULL DEFAULT 0,
    "committedSimKg" DECIMAL(18,3) NOT NULL DEFAULT 0,
    "p50Kg" DECIMAL(18,3),
    "expectedAdditionalKg" DECIMAL(18,3),
    "shortfallKg" DECIMAL(18,3),
    "inventoryStatus" VARCHAR(64) NOT NULL,
    "inventoryNote" TEXT,

    CONSTRAINT "vendor_demand_inventory_checks_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "demand_access_audit_logs" (
    "id" UUID NOT NULL,
    "adminUserId" UUID NOT NULL,
    "vendorId" UUID NOT NULL,
    "catalogItemCode" VARCHAR(64) NOT NULL,
    "action" VARCHAR(64) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "demand_access_audit_logs_pkey" PRIMARY KEY ("id")
);

-- Unique & lookup indexes
CREATE UNIQUE INDEX "forecast_runs_runKey_key" ON "forecast_runs"("runKey");
CREATE INDEX "forecast_runs_runType_status_publishedAt_idx" ON "forecast_runs"("runType", "status", "publishedAt");
CREATE INDEX "forecast_runs_originWeekStart_status_idx" ON "forecast_runs"("originWeekStart", "status");

-- Conditional unique indexes by scope (MARKET vs VENDOR)
CREATE UNIQUE INDEX "uq_demand_forecasts_market"
    ON "demand_forecasts"("runId", "level", "seriesCode", "regionCode", "targetWeekStart")
    WHERE "scope" = 'MARKET';
CREATE UNIQUE INDEX "uq_demand_forecasts_vendor"
    ON "demand_forecasts"("runId", "vendorId", "level", "seriesCode", "regionCode", "targetWeekStart")
    WHERE "scope" = 'VENDOR';

CREATE INDEX "demand_forecasts_runId_scope_level_regionCode_horizonH_idx" ON "demand_forecasts"("runId", "scope", "level", "regionCode", "horizonH");
CREATE INDEX "demand_forecasts_runId_scope_vendorId_catalogItemCode_regionCode_idx" ON "demand_forecasts"("runId", "scope", "vendorId", "catalogItemCode", "regionCode");
CREATE INDEX "demand_forecasts_runId_scope_catalogItemCode_regionCode_idx" ON "demand_forecasts"("runId", "scope", "catalogItemCode", "regionCode");
CREATE INDEX "demand_forecasts_runId_scope_categorySlug_commodityCode_idx" ON "demand_forecasts"("runId", "scope", "categorySlug", "commodityCode");

CREATE UNIQUE INDEX "uq_demand_history_market"
    ON "demand_history_points"("runId", "level", "seriesCode", "regionCode", "weekStart")
    WHERE "scope" = 'MARKET';
CREATE UNIQUE INDEX "uq_demand_history_vendor"
    ON "demand_history_points"("runId", "vendorId", "level", "seriesCode", "regionCode", "weekStart")
    WHERE "scope" = 'VENDOR';

CREATE INDEX "demand_history_points_runId_scope_level_seriesCode_regionCode_weekIndex_idx" ON "demand_history_points"("runId", "scope", "level", "seriesCode", "regionCode", "weekIndex");
CREATE INDEX "demand_history_points_runId_scope_vendorId_seriesCode_regionCode_weekIndex_idx" ON "demand_history_points"("runId", "scope", "vendorId", "seriesCode", "regionCode", "weekIndex");

CREATE UNIQUE INDEX "vendor_demand_inventory_checks_runId_vendorId_catalogItemCode_targetWeekStart_key"
    ON "vendor_demand_inventory_checks"("runId", "vendorId", "catalogItemCode", "targetWeekStart");
CREATE INDEX "vendor_demand_inventory_checks_runId_vendorId_inventoryStatus_idx"
    ON "vendor_demand_inventory_checks"("runId", "vendorId", "inventoryStatus");

CREATE INDEX "demand_access_audit_logs_adminUserId_createdAt_idx" ON "demand_access_audit_logs"("adminUserId", "createdAt");
CREATE INDEX "demand_access_audit_logs_vendorId_createdAt_idx" ON "demand_access_audit_logs"("vendorId", "createdAt");

-- Foreign keys
ALTER TABLE "demand_forecasts" ADD CONSTRAINT "demand_forecasts_runId_fkey"
    FOREIGN KEY ("runId") REFERENCES "forecast_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "demand_forecasts" ADD CONSTRAINT "demand_forecasts_vendorId_fkey"
    FOREIGN KEY ("vendorId") REFERENCES "vendor_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "demand_history_points" ADD CONSTRAINT "demand_history_points_runId_fkey"
    FOREIGN KEY ("runId") REFERENCES "forecast_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "demand_history_points" ADD CONSTRAINT "demand_history_points_vendorId_fkey"
    FOREIGN KEY ("vendorId") REFERENCES "vendor_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "vendor_demand_inventory_checks" ADD CONSTRAINT "vendor_demand_inventory_checks_runId_fkey"
    FOREIGN KEY ("runId") REFERENCES "forecast_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "vendor_demand_inventory_checks" ADD CONSTRAINT "vendor_demand_inventory_checks_vendorId_fkey"
    FOREIGN KEY ("vendorId") REFERENCES "vendor_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "demand_access_audit_logs" ADD CONSTRAINT "demand_access_audit_logs_vendorId_fkey"
    FOREIGN KEY ("vendorId") REFERENCES "vendor_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
