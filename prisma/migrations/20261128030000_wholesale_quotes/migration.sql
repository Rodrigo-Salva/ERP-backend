-- Precio por mayor: a partir de una cantidad, cada unidad cuesta otro precio.
ALTER TABLE "ProductVariant" ADD COLUMN "wholesalePrice" DECIMAL(18,4);
ALTER TABLE "ProductVariant" ADD COLUMN "wholesaleMinQty" DECIMAL(18,3);
ALTER TABLE "ProductVariant" ADD CONSTRAINT "ProductVariant_wholesale_check"
CHECK (("wholesalePrice" IS NULL AND "wholesaleMinQty" IS NULL) OR ("wholesalePrice" >= 0 AND "wholesaleMinQty" > 0));

-- Cotizaciones: una copia de precios; no mueven stock ni caja.
CREATE TABLE "Quote" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "branchId" UUID NOT NULL,
  "customerId" UUID,
  "actorId" UUID NOT NULL,
  "folio" VARCHAR(50) NOT NULL,
  "taxRate" DECIMAL(7,4) NOT NULL,
  "taxIncluded" BOOLEAN NOT NULL,
  "gross" DECIMAL(18,4) NOT NULL,
  "discount" DECIMAL(18,4) NOT NULL,
  "tax" DECIMAL(18,4) NOT NULL,
  "total" DECIMAL(18,4) NOT NULL,
  "lines" JSONB NOT NULL,
  "validUntil" TIMESTAMPTZ(3) NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Quote_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "Quote_organizationId_folio_key" ON "Quote"("organizationId", "folio");
CREATE INDEX "Quote_organizationId_branchId_createdAt_idx" ON "Quote"("organizationId", "branchId", "createdAt");
ALTER TABLE "Quote" ADD CONSTRAINT "Quote_branch_fkey" FOREIGN KEY ("organizationId", "branchId") REFERENCES "Branch"("organizationId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "Quote" ADD CONSTRAINT "Quote_customer_fkey" FOREIGN KEY ("organizationId", "customerId") REFERENCES "Customer"("organizationId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "Quote" ADD CONSTRAINT "Quote_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
