-- Plazo de pago por proveedor y fecha de vencimiento de cada compra al crédito.
ALTER TABLE "Supplier"
  ADD COLUMN "paymentTermDays" INTEGER NOT NULL DEFAULT 0,
  ADD CONSTRAINT "Supplier_paymentTermDays_check" CHECK ("paymentTermDays" BETWEEN 0 AND 365);

ALTER TABLE "GoodsReceipt" ADD COLUMN "dueOn" DATE;
UPDATE "GoodsReceipt" SET "dueOn" = "createdAt"::date WHERE "credit" > 0;
