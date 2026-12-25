-- Comisiones del personal: porcentaje sobre lo que atiende (profesional vinculado)
-- o lo que vende (usuario vinculado); se suma al sueldo del mes y queda en la boleta.
ALTER TABLE "Employee"
  ADD COLUMN "commissionRate" DECIMAL(7,4) NOT NULL DEFAULT 0,
  ADD COLUMN "professionalId" UUID,
  ADD COLUMN "userId" UUID,
  ADD CONSTRAINT "Employee_commission_check" CHECK ("commissionRate" >= 0 AND "commissionRate" <= 100),
  ADD CONSTRAINT "Employee_professional_fkey" FOREIGN KEY ("organizationId", "professionalId") REFERENCES "Professional"("organizationId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "Employee_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "Payslip"
  ADD COLUMN "commission" DECIMAL(18,4) NOT NULL DEFAULT 0,
  ADD COLUMN "commissionBase" DECIMAL(18,4) NOT NULL DEFAULT 0;
