-- Presentaciones: otra forma de vender la misma variante (caja, paquete, rollo).
CREATE TABLE "ProductPresentation" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "variantId" UUID NOT NULL,
  "name" VARCHAR(80) NOT NULL,
  "factor" DECIMAL(18,3) NOT NULL,
  "price" DECIMAL(18,4) NOT NULL,
  "barcode" VARCHAR(64),
  "archivedAt" TIMESTAMPTZ(3),
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "ProductPresentation_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ProductPresentation_organizationId_variantId_factor_key" ON "ProductPresentation"("organizationId", "variantId", "factor");
CREATE UNIQUE INDEX "ProductPresentation_organizationId_barcode_key" ON "ProductPresentation"("organizationId", "barcode");
ALTER TABLE "ProductPresentation" ADD CONSTRAINT "ProductPresentation_variant_fkey" FOREIGN KEY ("organizationId", "variantId") REFERENCES "ProductVariant"("organizationId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "ProductPresentation" ADD CONSTRAINT "ProductPresentation_values_check" CHECK ("factor" > 0 AND "factor" <> 1 AND "price" >= 0);

-- La línea guarda el factor vendido; una venta puede llevar unidades y cajas del mismo artículo.
ALTER TABLE "SaleLine" ADD COLUMN "factor" DECIMAL(18,3) NOT NULL DEFAULT 1;
ALTER TABLE "SaleLine" ADD CONSTRAINT "SaleLine_factor_check" CHECK ("factor" > 0);
DROP INDEX "SaleLine_organizationId_saleId_variantId_key";
CREATE UNIQUE INDEX "SaleLine_organizationId_saleId_variantId_factor_key" ON "SaleLine"("organizationId", "saleId", "variantId", "factor");

-- Venta al fiado.
ALTER TABLE "Customer" ADD COLUMN "creditLimit" DECIMAL(18,4);
ALTER TABLE "Customer" ADD CONSTRAINT "Customer_creditLimit_check" CHECK ("creditLimit" IS NULL OR "creditLimit" >= 0);
ALTER TABLE "Sale" ADD COLUMN "credit" DECIMAL(18,4) NOT NULL DEFAULT 0;
ALTER TABLE "Sale" ADD CONSTRAINT "Sale_credit_check" CHECK ("credit" >= 0 AND ("credit" = 0 OR "customerId" IS NOT NULL));
ALTER TABLE "SaleReturn" ADD COLUMN "creditApplied" DECIMAL(18,4) NOT NULL DEFAULT 0;
ALTER TABLE "SaleReturn" ADD CONSTRAINT "SaleReturn_credit_check" CHECK ("creditApplied" >= 0 AND "creditApplied" <= "total");

CREATE TABLE "CustomerPayment" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "branchId" UUID NOT NULL,
  "customerId" UUID NOT NULL,
  "cashSessionId" UUID NOT NULL,
  "methodId" UUID NOT NULL,
  "methodName" VARCHAR(80) NOT NULL,
  "actorId" UUID NOT NULL,
  "amount" DECIMAL(18,4) NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CustomerPayment_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "CustomerPayment_organizationId_customerId_createdAt_idx" ON "CustomerPayment"("organizationId", "customerId", "createdAt");
ALTER TABLE "CustomerPayment" ADD CONSTRAINT "CustomerPayment_customer_fkey" FOREIGN KEY ("organizationId", "customerId") REFERENCES "Customer"("organizationId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "CustomerPayment" ADD CONSTRAINT "CustomerPayment_session_fkey" FOREIGN KEY ("organizationId", "cashSessionId") REFERENCES "CashSession"("organizationId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "CustomerPayment" ADD CONSTRAINT "CustomerPayment_method_fkey" FOREIGN KEY ("organizationId", "methodId") REFERENCES "PaymentMethod"("organizationId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "CustomerPayment" ADD CONSTRAINT "CustomerPayment_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "CustomerPayment" ADD CONSTRAINT "CustomerPayment_amount_check" CHECK ("amount" > 0);
CREATE TRIGGER "CustomerPayment_immutable" BEFORE UPDATE OR DELETE ON "CustomerPayment"
FOR EACH ROW EXECUTE FUNCTION erp_reject_change();
