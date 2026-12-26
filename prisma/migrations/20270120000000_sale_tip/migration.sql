-- Propina: se cobra con la venta pero no es parte de su total (ni lleva impuesto ni puntos).
ALTER TABLE "Sale" ADD COLUMN "tip" DECIMAL(18,4) NOT NULL DEFAULT 0;
ALTER TABLE "Sale" ADD CONSTRAINT "Sale_tip_check" CHECK ("tip" >= 0);
