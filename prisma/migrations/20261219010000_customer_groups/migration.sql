-- Grupos de clientes (mayorista, familiar, empleado…) con beneficios compartidos.
CREATE TABLE "CustomerGroup" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "name" VARCHAR(80) NOT NULL,
  "discountRate" DECIMAL(5,2) NOT NULL DEFAULT 0,
  "wholesale" BOOLEAN NOT NULL DEFAULT false,
  "archivedAt" TIMESTAMPTZ(3),
  CONSTRAINT "CustomerGroup_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "CustomerGroup_discountRate_check" CHECK ("discountRate" BETWEEN 0 AND 100),
  CONSTRAINT "CustomerGroup_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX "CustomerGroup_organizationId_id_key" ON "CustomerGroup"("organizationId", "id");
CREATE UNIQUE INDEX "CustomerGroup_organizationId_name_key" ON "CustomerGroup"("organizationId", "name");
ALTER TABLE "Customer" ADD COLUMN "groupId" UUID;
ALTER TABLE "Customer" ADD CONSTRAINT "Customer_group_fkey" FOREIGN KEY ("organizationId", "groupId") REFERENCES "CustomerGroup"("organizationId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
