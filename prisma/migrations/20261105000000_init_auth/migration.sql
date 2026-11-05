CREATE TYPE "UserRole" AS ENUM ('BUYER', 'VENDOR', 'ADMIN');
CREATE TYPE "AccountStatus" AS ENUM ('ACTIVE', 'ONBOARDING_REQUIRED', 'PENDING_REVIEW', 'SUSPENDED');
CREATE TYPE "BuyerType" AS ENUM ('INDIVIDUAL', 'BUSINESS');
CREATE TYPE "VendorApprovalStatus" AS ENUM ('NOT_SUBMITTED', 'PENDING_REVIEW', 'APPROVED', 'REJECTED', 'SUSPENDED');

CREATE TABLE "users" (
  "id" UUID NOT NULL,
  "email" VARCHAR(320) NOT NULL,
  "passwordHash" TEXT NOT NULL,
  "fullName" VARCHAR(150) NOT NULL,
  "phone" VARCHAR(32),
  "role" "UserRole" NOT NULL,
  "accountStatus" "AccountStatus" NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "buyer_profiles" (
  "id" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "buyerType" "BuyerType" NOT NULL,
  "companyName" VARCHAR(200),
  "taxCode" VARCHAR(64),
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "buyer_profiles_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "vendor_profiles" (
  "id" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "displayName" VARCHAR(200),
  "approvalStatus" "VendorApprovalStatus" NOT NULL DEFAULT 'NOT_SUBMITTED',
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "vendor_profiles_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "refresh_sessions" (
  "id" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "tokenHash" CHAR(64) NOT NULL,
  "expiresAt" TIMESTAMPTZ(3) NOT NULL,
  "revokedAt" TIMESTAMPTZ(3),
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "refresh_sessions_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "users_email_key" ON "users"("email");
CREATE INDEX "users_role_accountStatus_idx" ON "users"("role", "accountStatus");
CREATE UNIQUE INDEX "buyer_profiles_userId_key" ON "buyer_profiles"("userId");
CREATE INDEX "buyer_profiles_buyerType_idx" ON "buyer_profiles"("buyerType");
CREATE UNIQUE INDEX "vendor_profiles_userId_key" ON "vendor_profiles"("userId");
CREATE INDEX "vendor_profiles_approvalStatus_idx" ON "vendor_profiles"("approvalStatus");
CREATE INDEX "refresh_sessions_userId_revokedAt_idx" ON "refresh_sessions"("userId", "revokedAt");
CREATE INDEX "refresh_sessions_expiresAt_idx" ON "refresh_sessions"("expiresAt");

ALTER TABLE "buyer_profiles" ADD CONSTRAINT "buyer_profiles_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "vendor_profiles" ADD CONSTRAINT "vendor_profiles_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "refresh_sessions" ADD CONSTRAINT "refresh_sessions_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
