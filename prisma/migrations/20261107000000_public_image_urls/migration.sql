-- Also supports demo databases updated by the old migrate_public_urls.mjs.
ALTER TABLE "product_images" ALTER COLUMN "storageKey" TYPE VARCHAR(1000);
ALTER TABLE "vendor_profiles" ADD COLUMN IF NOT EXISTS "logoUrl" VARCHAR(1000);
ALTER TABLE "vendor_profiles" ADD COLUMN IF NOT EXISTS "coverImageUrl" VARCHAR(1000);
ALTER TABLE "vendor_applications" ADD COLUMN IF NOT EXISTS "logoUrl" VARCHAR(1000);
ALTER TABLE "vendor_applications" ADD COLUMN IF NOT EXISTS "coverImageUrl" VARCHAR(1000);
