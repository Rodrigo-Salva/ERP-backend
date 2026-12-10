-- Fechas de vencimiento de la mercadería que entra. No se descuentan al vender: se
-- asume que sale primero lo que vence antes y se calcula cuánto queda de cada lote.
CREATE TABLE "ExpiryBatch" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "branchId" UUID NOT NULL,
  "warehouseId" UUID NOT NULL,
  "variantId" UUID NOT NULL,
  "quantity" DECIMAL(18,3) NOT NULL,
  "expiresOn" DATE NOT NULL,
  "dismissedAt" TIMESTAMPTZ(3),
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ExpiryBatch_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ExpiryBatch_organizationId_warehouseId_variantId_idx" ON "ExpiryBatch"("organizationId", "warehouseId", "variantId");
ALTER TABLE "ExpiryBatch" ADD CONSTRAINT "ExpiryBatch_warehouse_fkey" FOREIGN KEY ("organizationId", "branchId", "warehouseId") REFERENCES "Warehouse"("organizationId", "branchId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "ExpiryBatch" ADD CONSTRAINT "ExpiryBatch_variant_fkey" FOREIGN KEY ("organizationId", "variantId") REFERENCES "ProductVariant"("organizationId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "ExpiryBatch" ADD CONSTRAINT "ExpiryBatch_quantity_check" CHECK ("quantity" > 0);
