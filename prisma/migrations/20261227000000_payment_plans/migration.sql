-- Calendario de cuotas para la deuda de un cliente. Cada abono del cliente cubre las cuotas en orden.
CREATE TABLE "PaymentPlan" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "customerId" UUID NOT NULL,
  "installments" JSONB NOT NULL,
  "createdBy" UUID NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  "archivedAt" TIMESTAMPTZ(3),
  CONSTRAINT "PaymentPlan_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "PaymentPlan_customer_fkey" FOREIGN KEY ("organizationId", "customerId") REFERENCES "Customer"("organizationId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "PaymentPlan_createdBy_fkey" FOREIGN KEY ("createdBy") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX "PaymentPlan_organizationId_id_key" ON "PaymentPlan"("organizationId", "id");
CREATE INDEX "PaymentPlan_organizationId_customerId_idx" ON "PaymentPlan"("organizationId", "customerId");
ALTER TABLE "WhatsappNotification" DROP CONSTRAINT "WhatsappNotification_kind_check";
ALTER TABLE "WhatsappNotification" ADD CONSTRAINT "WhatsappNotification_kind_check" CHECK ("kind" IN ('ORDER_DISPATCH', 'DEBT_REMINDER', 'SALE_RECEIPT', 'OWNER_ALERT', 'ORDER_STATUS', 'INSTALLMENT'));
