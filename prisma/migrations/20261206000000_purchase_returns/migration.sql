-- Devolución a proveedor: saca stock, reduce la deuda y, si ya no se debe nada, registra un reembolso.
ALTER TABLE "PurchaseOrderLine" ADD COLUMN "returned" DECIMAL(18,3) NOT NULL DEFAULT 0;
ALTER TABLE "PurchaseOrderLine" ADD CONSTRAINT "PurchaseOrderLine_returned_check" CHECK ("returned" >= 0 AND "returned" <= "received");

CREATE TABLE "PurchaseReturn" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "purchaseOrderId" UUID NOT NULL,
  "actorId" UUID NOT NULL,
  "cashSessionId" UUID,
  "lines" JSONB NOT NULL,
  "total" DECIMAL(18,4) NOT NULL,
  "creditApplied" DECIMAL(18,4) NOT NULL,
  "refund" DECIMAL(18,4) NOT NULL,
  "reason" VARCHAR(300) NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PurchaseReturn_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "PurchaseReturn_organizationId_purchaseOrderId_idx" ON "PurchaseReturn"("organizationId", "purchaseOrderId");
ALTER TABLE "PurchaseReturn" ADD CONSTRAINT "PurchaseReturn_order_fkey" FOREIGN KEY ("organizationId", "purchaseOrderId") REFERENCES "PurchaseOrder"("organizationId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "PurchaseReturn" ADD CONSTRAINT "PurchaseReturn_session_fkey" FOREIGN KEY ("organizationId", "cashSessionId") REFERENCES "CashSession"("organizationId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "PurchaseReturn" ADD CONSTRAINT "PurchaseReturn_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "PurchaseReturn" ADD CONSTRAINT "PurchaseReturn_amounts_check"
CHECK ("total" > 0 AND "creditApplied" >= 0 AND "refund" >= 0 AND "creditApplied" + "refund" = "total");
CREATE TRIGGER "PurchaseReturn_immutable" BEFORE UPDATE OR DELETE ON "PurchaseReturn"
FOR EACH ROW EXECUTE FUNCTION erp_reject_change();
