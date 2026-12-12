-- Separados: el cliente deja un adelanto y recoge después. El adelanto entra a la caja
-- al momento y, al entregar, cuenta como parte del pago de la venta.
CREATE TABLE "Layaway" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "branchId" UUID NOT NULL,
  "warehouseId" UUID NOT NULL,
  "customerId" UUID NOT NULL,
  "actorId" UUID NOT NULL,
  "status" VARCHAR(12) NOT NULL DEFAULT 'OPEN',
  "note" VARCHAR(300),
  "dueDate" DATE,
  "lines" JSONB NOT NULL,
  "total" DECIMAL(18,4) NOT NULL,
  "saleId" UUID,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "Layaway_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "Layaway_organizationId_id_key" ON "Layaway"("organizationId", "id");
CREATE INDEX "Layaway_organizationId_branchId_status_idx" ON "Layaway"("organizationId", "branchId", "status");
CREATE TABLE "LayawayPayment" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "layawayId" UUID NOT NULL,
  "cashSessionId" UUID,
  "methodId" UUID NOT NULL,
  "methodName" VARCHAR(80) NOT NULL,
  "actorId" UUID NOT NULL,
  "amount" DECIMAL(18,4) NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "LayawayPayment_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "LayawayPayment_organizationId_layawayId_idx" ON "LayawayPayment"("organizationId", "layawayId");
ALTER TABLE "Layaway" ADD CONSTRAINT "Layaway_branch_fkey" FOREIGN KEY ("organizationId", "branchId") REFERENCES "Branch"("organizationId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "Layaway" ADD CONSTRAINT "Layaway_customer_fkey" FOREIGN KEY ("organizationId", "customerId") REFERENCES "Customer"("organizationId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "Layaway" ADD CONSTRAINT "Layaway_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "LayawayPayment" ADD CONSTRAINT "LayawayPayment_layaway_fkey" FOREIGN KEY ("organizationId", "layawayId") REFERENCES "Layaway"("organizationId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "LayawayPayment" ADD CONSTRAINT "LayawayPayment_method_fkey" FOREIGN KEY ("organizationId", "methodId") REFERENCES "PaymentMethod"("organizationId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "LayawayPayment" ADD CONSTRAINT "LayawayPayment_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "Layaway" ADD CONSTRAINT "Layaway_status_check" CHECK ("status" IN ('OPEN', 'DELIVERED', 'CANCELLED'));
ALTER TABLE "Layaway" ADD CONSTRAINT "Layaway_total_check" CHECK ("total" >= 0);
