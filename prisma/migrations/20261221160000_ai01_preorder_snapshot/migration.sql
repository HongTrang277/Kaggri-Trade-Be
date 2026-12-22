-- Capture the preorder lead time known at checkout for future demand forecasts.
-- Historical orders remain NULL where the original lead time is unknown.
ALTER TABLE "order_items" ADD COLUMN "preorderLeadDaysSnapshot" INTEGER;
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_preorder_lead_days_check"
  CHECK ("preorderLeadDaysSnapshot" IS NULL OR "preorderLeadDaysSnapshot" BETWEEN 1 AND 365);
