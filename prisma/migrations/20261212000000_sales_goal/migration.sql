-- Meta de ventas por día de la tienda; sin valor, no se muestra avance.
ALTER TABLE "Organization" ADD COLUMN "dailyGoal" DECIMAL(18,4);
ALTER TABLE "Organization" ADD CONSTRAINT "Organization_dailyGoal_check" CHECK ("dailyGoal" IS NULL OR "dailyGoal" > 0);
