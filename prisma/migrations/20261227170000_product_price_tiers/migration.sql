-- Quantity price tiers above the base price; NULL keeps a single price.
ALTER TABLE "product_revisions" ADD COLUMN "priceTiers" JSONB;
