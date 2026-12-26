-- Plazo de pago por proveedor y fecha de vencimiento de cada compra al crédito.
-- Las recepciones son inmutables (trigger), así que las anteriores quedan sin fecha:
-- el sistema usa entonces el día en que se recibieron.
ALTER TABLE "Supplier"
  ADD COLUMN "paymentTermDays" INTEGER NOT NULL DEFAULT 0,
  ADD CONSTRAINT "Supplier_paymentTermDays_check" CHECK ("paymentTermDays" BETWEEN 0 AND 365);

ALTER TABLE "GoodsReceipt" ADD COLUMN "dueOn" DATE;
