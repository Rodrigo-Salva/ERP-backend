-- Reparto: repartidores, asignación de pedidos a domicilio y línea de tiempo de cada entrega.
CREATE TABLE "Courier" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "name" VARCHAR(160) NOT NULL,
  "phone" VARCHAR(40),
  "archivedAt" TIMESTAMPTZ(3),
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  "updatedAt" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "Courier_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "Courier_organizationId_id_key" ON "Courier"("organizationId", "id");
CREATE INDEX "Courier_organizationId_name_idx" ON "Courier"("organizationId", "name");

ALTER TABLE "Layaway"
  ADD COLUMN "courierId" UUID,
  ADD COLUMN "assignedAt" TIMESTAMPTZ(3),
  ADD COLUMN "attempts" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Layaway" ADD CONSTRAINT "Layaway_courier_fkey" FOREIGN KEY ("organizationId", "courierId") REFERENCES "Courier"("organizationId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
CREATE INDEX "Layaway_courier_idx" ON "Layaway"("organizationId", "courierId");

CREATE TABLE "DeliveryEvent" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "layawayId" UUID NOT NULL,
  "kind" VARCHAR(12) NOT NULL,
  "courierId" UUID,
  "actorId" UUID NOT NULL,
  "note" VARCHAR(300),
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  CONSTRAINT "DeliveryEvent_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "DeliveryEvent_kind_check" CHECK ("kind" IN ('ASSIGNED', 'ON_THE_WAY', 'FAILED', 'DELIVERED')),
  CONSTRAINT "DeliveryEvent_layaway_fkey" FOREIGN KEY ("organizationId", "layawayId") REFERENCES "Layaway"("organizationId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "DeliveryEvent_courier_fkey" FOREIGN KEY ("organizationId", "courierId") REFERENCES "Courier"("organizationId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "DeliveryEvent_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "DeliveryEvent_layaway_idx" ON "DeliveryEvent"("organizationId", "layawayId", "createdAt");
