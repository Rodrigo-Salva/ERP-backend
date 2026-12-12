-- Cuántos billetes y monedas de cada tipo se contaron al cerrar la caja.
ALTER TABLE "CashSession" ADD COLUMN "countBreakdown" JSONB;
