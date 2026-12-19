-- Pedidos que llegan desde el catálogo público; la tienda los acepta o los rechaza.
CREATE TABLE "CatalogOrder" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "customerName" VARCHAR(120) NOT NULL,
  "phone" VARCHAR(40) NOT NULL,
  "note" VARCHAR(300),
  "lines" JSONB NOT NULL,
  "total" DECIMAL(18,4) NOT NULL,
  "status" VARCHAR(10) NOT NULL DEFAULT 'PENDING',
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  "decidedAt" TIMESTAMPTZ(3),
  "decidedBy" UUID,
  CONSTRAINT "CatalogOrder_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "CatalogOrder_status_check" CHECK ("status" IN ('PENDING', 'ACCEPTED', 'REJECTED')),
  CONSTRAINT "CatalogOrder_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "CatalogOrder_decidedBy_fkey" FOREIGN KEY ("decidedBy") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX "CatalogOrder_organizationId_id_key" ON "CatalogOrder"("organizationId", "id");
CREATE INDEX "CatalogOrder_organizationId_status_createdAt_idx" ON "CatalogOrder"("organizationId", "status", "createdAt");
ALTER TABLE "WhatsappNotification" DROP CONSTRAINT "WhatsappNotification_kind_check";
ALTER TABLE "WhatsappNotification" ADD CONSTRAINT "WhatsappNotification_kind_check" CHECK ("kind" IN ('ORDER_DISPATCH', 'DEBT_REMINDER', 'SALE_RECEIPT', 'OWNER_ALERT', 'ORDER_STATUS'));
