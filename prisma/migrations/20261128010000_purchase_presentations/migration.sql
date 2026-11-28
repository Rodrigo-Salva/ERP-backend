-- Compra por caja o paquete: la línea guarda cuántas unidades trae cada una.
-- Cantidad, recibido y costo de la línea son por presentación; el stock entra en unidades.
ALTER TABLE "PurchaseOrderLine" ADD COLUMN "factor" DECIMAL(18,3) NOT NULL DEFAULT 1;
ALTER TABLE "PurchaseOrderLine" ADD CONSTRAINT "PurchaseOrderLine_factor_check" CHECK ("factor" > 0);
DROP INDEX "PurchaseOrderLine_organizationId_purchaseOrderId_variantId_key";
CREATE UNIQUE INDEX "PurchaseOrderLine_org_order_variant_factor_key" ON "PurchaseOrderLine"("organizationId", "purchaseOrderId", "variantId", "factor");
