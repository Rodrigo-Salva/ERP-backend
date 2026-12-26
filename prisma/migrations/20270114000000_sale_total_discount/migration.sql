-- Descuento de monto fijo sobre toda la venta, repartido entre las líneas (ya incluido en "discount").
ALTER TABLE "SaleLine"
  ADD COLUMN "extraDiscount" DECIMAL(18, 4) NOT NULL DEFAULT 0,
  ADD CONSTRAINT "SaleLine_extraDiscount_check" CHECK ("extraDiscount" >= 0 AND "extraDiscount" <= "discount");
