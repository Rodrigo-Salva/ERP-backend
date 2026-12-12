-- Cada cambio de precio o costo del catálogo, para ver cuándo y cuánto subió.
CREATE TABLE "PriceChange" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "variantId" UUID NOT NULL,
  "actorId" UUID NOT NULL,
  "field" VARCHAR(10) NOT NULL,
  "before" DECIMAL(18,4) NOT NULL,
  "after" DECIMAL(18,4) NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PriceChange_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "PriceChange_organizationId_variantId_createdAt_idx" ON "PriceChange"("organizationId", "variantId", "createdAt");
ALTER TABLE "PriceChange" ADD CONSTRAINT "PriceChange_variant_fkey" FOREIGN KEY ("organizationId", "variantId") REFERENCES "ProductVariant"("organizationId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "PriceChange" ADD CONSTRAINT "PriceChange_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "PriceChange" ADD CONSTRAINT "PriceChange_field_check" CHECK ("field" IN ('price', 'cost'));
