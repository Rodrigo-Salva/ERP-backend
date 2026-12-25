-- Venta real de servicios: cada servicio tiene un artículo "de servicio" (sin existencias)
-- y cobrar una cita genera una venta confirmada, con recibo, reportes y anulación.
ALTER TABLE "Product" ADD COLUMN "isService" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "Service"
  ADD COLUMN "variantId" UUID,
  ADD CONSTRAINT "Service_variant_fkey" FOREIGN KEY ("organizationId", "variantId") REFERENCES "ProductVariant"("organizationId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "Appointment"
  ADD COLUMN "saleId" UUID,
  ADD CONSTRAINT "Appointment_sale_fkey" FOREIGN KEY ("organizationId", "saleId") REFERENCES "Sale"("organizationId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
CREATE INDEX "Appointment_sale_idx" ON "Appointment"("organizationId", "saleId");
