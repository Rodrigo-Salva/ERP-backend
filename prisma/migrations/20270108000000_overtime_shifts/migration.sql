-- Turnos por día de la semana y horas extra.
-- shifts: {"1":{"start":"08:00","end":"17:00"}, ...} (0 = domingo); los días que faltan son de descanso.
ALTER TABLE "Employee"
  ADD COLUMN "shifts" JSONB,
  ADD COLUMN "overtimeMultiplier" DECIMAL(4,2) NOT NULL DEFAULT 0,
  ADD COLUMN "dailyHours" DECIMAL(4,2) NOT NULL DEFAULT 8,
  ADD CONSTRAINT "Employee_overtime_check" CHECK ("overtimeMultiplier" >= 0 AND "overtimeMultiplier" <= 10 AND "dailyHours" >= 1 AND "dailyHours" <= 24);

ALTER TABLE "Attendance" ADD COLUMN "overtimeMinutes" INTEGER NOT NULL DEFAULT 0,
  ADD CONSTRAINT "Attendance_overtime_check" CHECK ("overtimeMinutes" >= 0);

ALTER TABLE "Payslip"
  ADD COLUMN "overtimeMinutes" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "overtime" DECIMAL(18,4) NOT NULL DEFAULT 0;
