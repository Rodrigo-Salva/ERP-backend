-- Meta de ventas del mes (la diaria ya existía). Vacío = sin meta.
ALTER TABLE "Organization"
  ADD COLUMN "monthlyGoal" DECIMAL(18, 4),
  ADD CONSTRAINT "Organization_monthlyGoal_check" CHECK ("monthlyGoal" IS NULL OR "monthlyGoal" > 0);
