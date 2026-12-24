-- Tardanzas: hora de entrada del turno de cada empleado, su tolerancia y los minutos de retraso de cada día.
ALTER TABLE "Employee"
  ADD COLUMN "shiftStart" VARCHAR(5),
  ADD COLUMN "lateToleranceMin" INTEGER NOT NULL DEFAULT 5,
  ADD CONSTRAINT "Employee_shiftStart_check" CHECK ("shiftStart" IS NULL OR "shiftStart" ~ '^([01]\d|2[0-3]):[0-5]\d$'),
  ADD CONSTRAINT "Employee_tolerance_check" CHECK ("lateToleranceMin" BETWEEN 0 AND 120);

ALTER TABLE "Attendance"
  ADD COLUMN "lateMinutes" INTEGER NOT NULL DEFAULT 0,
  ADD CONSTRAINT "Attendance_late_check" CHECK ("lateMinutes" >= 0);
