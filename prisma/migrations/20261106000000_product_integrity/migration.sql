-- Guard revision publication and precise stock invariants at the database boundary.
CREATE UNIQUE INDEX "product_one_open_revision" ON "product_revisions" ("productId")
WHERE "status" IN ('DRAFT', 'PENDING_REVIEW', 'NEEDS_CHANGES');
ALTER TABLE "product_revisions" ADD CONSTRAINT "product_price_positive" CHECK ("unitPriceVnd" > 0);
ALTER TABLE "product_revisions" ADD CONSTRAINT "product_moq_positive" CHECK ("minimumOrderQuantity" > 0);
ALTER TABLE "product_inventories" ADD CONSTRAINT "inventory_quantity_valid" CHECK ("reservedQuantity" >= 0 AND "onHandQuantity" >= "reservedQuantity");
ALTER TABLE "products" ADD CONSTRAINT "product_preorder_valid" CHECK (NOT "preorderEnabled" OR ("preorderLeadDays" IS NOT NULL AND "preorderLeadDays" > 0));
