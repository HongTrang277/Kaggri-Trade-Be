-- Preserve existing category IDs. Resolve equivalent names explicitly before applying
-- this migration to a database that already contains duplicates.
CREATE UNIQUE INDEX "categories_name_normalized_key"
ON "categories" (lower(normalize(btrim("name"), NFC) COLLATE "und-x-icu"));
