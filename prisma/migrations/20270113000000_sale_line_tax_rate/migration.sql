-- Cada línea guarda la tasa con la que se calculó (puede ser distinta de la general).
ALTER TABLE "SaleLine" ADD COLUMN "taxRate" DECIMAL(7, 4) NOT NULL DEFAULT 0;
UPDATE "SaleLine" l SET "taxRate" = s."taxRate" FROM "Sale" s
  WHERE s."organizationId" = l."organizationId" AND s."id" = l."saleId";
