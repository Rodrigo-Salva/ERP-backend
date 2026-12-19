-- Avisos por WhatsApp: el cliente debe aceptarlos y la tienda elige cuáles enviar.
ALTER TABLE "Customer" ADD COLUMN "whatsappOptIn" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Organization" ADD COLUMN "whatsappOrderUpdates" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Organization" ADD COLUMN "whatsappDebtReminders" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "WhatsappNotification" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "customerId" UUID NOT NULL,
  "kind" VARCHAR(20) NOT NULL,
  "reference" VARCHAR(100) NOT NULL,
  "status" VARCHAR(8) NOT NULL,
  "error" VARCHAR(200),
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  CONSTRAINT "WhatsappNotification_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "WhatsappNotification_kind_check" CHECK ("kind" IN ('ORDER_DISPATCH', 'DEBT_REMINDER')),
  CONSTRAINT "WhatsappNotification_status_check" CHECK ("status" IN ('SENT', 'FAILED')),
  CONSTRAINT "WhatsappNotification_customer_fkey" FOREIGN KEY ("organizationId", "customerId") REFERENCES "Customer"("organizationId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX "WhatsappNotification_organizationId_reference_key" ON "WhatsappNotification"("organizationId", "reference");
CREATE INDEX "WhatsappNotification_customer_kind_idx" ON "WhatsappNotification"("organizationId", "customerId", "kind", "createdAt");
