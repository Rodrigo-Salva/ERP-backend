-- Catálogo público opcional: con un enlace propio la tienda comparte nombres, fotos y precios.
ALTER TABLE "Organization" ADD COLUMN "catalogSlug" VARCHAR(40);
CREATE UNIQUE INDEX "Organization_catalogSlug_key" ON "Organization"("catalogSlug");
ALTER TABLE "Organization" ADD CONSTRAINT "Organization_catalogSlug_check" CHECK ("catalogSlug" IS NULL OR "catalogSlug" ~ '^[a-z0-9][a-z0-9-]{2,39}$');
