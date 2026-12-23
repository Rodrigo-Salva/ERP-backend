-- Asistencia y sueldos: empleados, asistencia diaria, ajustes del mes y sueldos pagados.
CREATE TABLE "Employee" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "branchId" UUID NOT NULL,
  "name" VARCHAR(160) NOT NULL,
  "phone" VARCHAR(40),
  "position" VARCHAR(80),
  "baseSalary" DECIMAL(18,4) NOT NULL,
  "archivedAt" TIMESTAMPTZ(3),
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  "updatedAt" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "Employee_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "Employee_salary_check" CHECK ("baseSalary" >= 0),
  CONSTRAINT "Employee_branch_fkey" FOREIGN KEY ("organizationId", "branchId") REFERENCES "Branch"("organizationId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX "Employee_organizationId_id_key" ON "Employee"("organizationId", "id");
CREATE INDEX "Employee_organizationId_branchId_name_idx" ON "Employee"("organizationId", "branchId", "name");

CREATE TABLE "Attendance" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "employeeId" UUID NOT NULL,
  "day" VARCHAR(10) NOT NULL,
  "status" VARCHAR(10) NOT NULL DEFAULT 'PRESENT',
  "checkIn" TIMESTAMPTZ(3),
  "checkOut" TIMESTAMPTZ(3),
  "note" VARCHAR(300),
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  "updatedAt" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "Attendance_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "Attendance_status_check" CHECK ("status" IN ('PRESENT', 'ABSENT', 'JUSTIFIED')),
  CONSTRAINT "Attendance_day_check" CHECK ("day" ~ '^\d{4}-\d{2}-\d{2}$'),
  CONSTRAINT "Attendance_hours_check" CHECK ("checkOut" IS NULL OR "checkIn" IS NULL OR "checkOut" >= "checkIn"),
  CONSTRAINT "Attendance_employee_fkey" FOREIGN KEY ("organizationId", "employeeId") REFERENCES "Employee"("organizationId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX "Attendance_organizationId_employeeId_day_key" ON "Attendance"("organizationId", "employeeId", "day");
CREATE INDEX "Attendance_organizationId_day_idx" ON "Attendance"("organizationId", "day");

CREATE TABLE "PayrollAdjustment" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "employeeId" UUID NOT NULL,
  "month" VARCHAR(7) NOT NULL,
  "kind" VARCHAR(10) NOT NULL,
  "amount" DECIMAL(18,4) NOT NULL,
  "note" VARCHAR(300),
  "actorId" UUID NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  CONSTRAINT "PayrollAdjustment_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "PayrollAdjustment_kind_check" CHECK ("kind" IN ('BONUS', 'ADVANCE', 'DEDUCTION')),
  CONSTRAINT "PayrollAdjustment_month_check" CHECK ("month" ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  CONSTRAINT "PayrollAdjustment_amount_check" CHECK ("amount" > 0),
  CONSTRAINT "PayrollAdjustment_employee_fkey" FOREIGN KEY ("organizationId", "employeeId") REFERENCES "Employee"("organizationId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "PayrollAdjustment_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "PayrollAdjustment_organizationId_employeeId_month_idx" ON "PayrollAdjustment"("organizationId", "employeeId", "month");

CREATE TABLE "Payslip" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "employeeId" UUID NOT NULL,
  "month" VARCHAR(7) NOT NULL,
  "baseSalary" DECIMAL(18,4) NOT NULL,
  "absentDays" INTEGER NOT NULL,
  "absenceDiscount" DECIMAL(18,4) NOT NULL,
  "bonuses" DECIMAL(18,4) NOT NULL,
  "advances" DECIMAL(18,4) NOT NULL,
  "deductions" DECIMAL(18,4) NOT NULL,
  "net" DECIMAL(18,4) NOT NULL,
  "expenseId" UUID,
  "actorId" UUID NOT NULL,
  "paidAt" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  CONSTRAINT "Payslip_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "Payslip_net_check" CHECK ("net" >= 0),
  CONSTRAINT "Payslip_employee_fkey" FOREIGN KEY ("organizationId", "employeeId") REFERENCES "Employee"("organizationId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "Payslip_expenseId_fkey" FOREIGN KEY ("expenseId") REFERENCES "Expense"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "Payslip_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX "Payslip_organizationId_employeeId_month_key" ON "Payslip"("organizationId", "employeeId", "month");
