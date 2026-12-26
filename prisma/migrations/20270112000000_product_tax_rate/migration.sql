-- Impuesto por producto: vacío usa la tasa general de la organización; 0 es un producto exento.
ALTER TABLE "Product"
  ADD COLUMN "taxRate" DECIMAL(7, 4),
  ADD CONSTRAINT "Product_taxRate_check" CHECK ("taxRate" IS NULL OR ("taxRate" >= 0 AND "taxRate" <= 100));
