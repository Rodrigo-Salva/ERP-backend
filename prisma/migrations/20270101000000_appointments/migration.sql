-- Citas y reservas: servicios con duración y precio, profesionales con horario y las citas.
CREATE TABLE "Service" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "name" VARCHAR(120) NOT NULL,
  "durationMin" INTEGER NOT NULL,
  "price" DECIMAL(18,4) NOT NULL,
  "archivedAt" TIMESTAMPTZ(3),
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  "updatedAt" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "Service_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "Service_values_check" CHECK ("durationMin" BETWEEN 5 AND 480 AND "price" >= 0)
);
CREATE UNIQUE INDEX "Service_organizationId_id_key" ON "Service"("organizationId", "id");
CREATE INDEX "Service_organizationId_name_idx" ON "Service"("organizationId", "name");

CREATE TABLE "Professional" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "branchId" UUID NOT NULL,
  "name" VARCHAR(120) NOT NULL,
  "phone" VARCHAR(40),
  "workStart" VARCHAR(5) NOT NULL DEFAULT '09:00',
  "workEnd" VARCHAR(5) NOT NULL DEFAULT '18:00',
  "workDays" INTEGER[] NOT NULL DEFAULT ARRAY[1, 2, 3, 4, 5, 6],
  "archivedAt" TIMESTAMPTZ(3),
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  "updatedAt" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "Professional_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "Professional_hours_check" CHECK ("workStart" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND "workEnd" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND "workStart" < "workEnd"),
  CONSTRAINT "Professional_branch_fkey" FOREIGN KEY ("organizationId", "branchId") REFERENCES "Branch"("organizationId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX "Professional_organizationId_id_key" ON "Professional"("organizationId", "id");
CREATE INDEX "Professional_organizationId_branchId_name_idx" ON "Professional"("organizationId", "branchId", "name");

CREATE TABLE "Appointment" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "branchId" UUID NOT NULL,
  "customerId" UUID NOT NULL,
  "professionalId" UUID NOT NULL,
  "serviceId" UUID NOT NULL,
  "actorId" UUID NOT NULL,
  "startsAt" TIMESTAMPTZ(3) NOT NULL,
  "endsAt" TIMESTAMPTZ(3) NOT NULL,
  "status" VARCHAR(10) NOT NULL DEFAULT 'SCHEDULED',
  "serviceName" VARCHAR(120) NOT NULL,
  "price" DECIMAL(18,4) NOT NULL,
  "note" VARCHAR(300),
  "cancelReason" VARCHAR(300),
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  "updatedAt" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "Appointment_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "Appointment_status_check" CHECK ("status" IN ('SCHEDULED', 'CONFIRMED', 'COMPLETED', 'CANCELLED', 'NO_SHOW')),
  CONSTRAINT "Appointment_time_check" CHECK ("endsAt" > "startsAt" AND "price" >= 0),
  CONSTRAINT "Appointment_branch_fkey" FOREIGN KEY ("organizationId", "branchId") REFERENCES "Branch"("organizationId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "Appointment_customer_fkey" FOREIGN KEY ("organizationId", "customerId") REFERENCES "Customer"("organizationId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "Appointment_professional_fkey" FOREIGN KEY ("organizationId", "professionalId") REFERENCES "Professional"("organizationId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "Appointment_service_fkey" FOREIGN KEY ("organizationId", "serviceId") REFERENCES "Service"("organizationId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "Appointment_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX "Appointment_organizationId_id_key" ON "Appointment"("organizationId", "id");
CREATE INDEX "Appointment_professional_idx" ON "Appointment"("organizationId", "professionalId", "startsAt");
CREATE INDEX "Appointment_branch_idx" ON "Appointment"("organizationId", "branchId", "startsAt");

ALTER TABLE "WhatsappNotification" DROP CONSTRAINT "WhatsappNotification_kind_check";
ALTER TABLE "WhatsappNotification" ADD CONSTRAINT "WhatsappNotification_kind_check" CHECK ("kind" IN ('ORDER_DISPATCH', 'DEBT_REMINDER', 'SALE_RECEIPT', 'OWNER_ALERT', 'ORDER_STATUS', 'INSTALLMENT', 'BIRTHDAY', 'SUPPLIER_ORDER', 'AUTO_REPLY', 'APPOINTMENT'));
