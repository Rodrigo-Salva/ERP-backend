-- Compras al crédito: la recepción guarda cuánto quedó debiendo y los pagos lo reducen.
ALTER TABLE "GoodsReceipt" ADD COLUMN "credit" DECIMAL(18,4) NOT NULL DEFAULT 0;
ALTER TABLE "GoodsReceipt" ADD CONSTRAINT "GoodsReceipt_credit_check" CHECK ("credit" >= 0);

CREATE TABLE "SupplierPayment" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "supplierId" UUID NOT NULL,
  "cashSessionId" UUID,
  "actorId" UUID NOT NULL,
  "amount" DECIMAL(18,4) NOT NULL,
  "note" VARCHAR(300),
  "voidsId" UUID,
  "reason" VARCHAR(300),
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "SupplierPayment_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "SupplierPayment_organizationId_supplierId_createdAt_idx" ON "SupplierPayment"("organizationId", "supplierId", "createdAt");
-- Un pago solo se puede anular una vez.
CREATE UNIQUE INDEX "SupplierPayment_voidsId_key" ON "SupplierPayment"("voidsId");
ALTER TABLE "SupplierPayment" ADD CONSTRAINT "SupplierPayment_supplier_fkey" FOREIGN KEY ("organizationId", "supplierId") REFERENCES "Supplier"("organizationId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "SupplierPayment" ADD CONSTRAINT "SupplierPayment_session_fkey" FOREIGN KEY ("organizationId", "cashSessionId") REFERENCES "CashSession"("organizationId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "SupplierPayment" ADD CONSTRAINT "SupplierPayment_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "SupplierPayment" ADD CONSTRAINT "SupplierPayment_voidsId_fkey" FOREIGN KEY ("voidsId") REFERENCES "SupplierPayment"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE "SupplierPayment" ADD CONSTRAINT "SupplierPayment_amount_check"
CHECK (("voidsId" IS NULL AND "amount" > 0) OR ("voidsId" IS NOT NULL AND "amount" < 0 AND "reason" IS NOT NULL));
CREATE TRIGGER "SupplierPayment_immutable" BEFORE UPDATE OR DELETE ON "SupplierPayment"
FOR EACH ROW EXECUTE FUNCTION erp_reject_change();
