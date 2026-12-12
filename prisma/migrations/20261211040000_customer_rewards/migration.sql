-- Puntos de cliente: este porcentaje de lo que compra queda como saldo para pagar compras
-- futuras. Con 0 el programa está apagado.
ALTER TABLE "Organization" ADD COLUMN "loyaltyRate" DECIMAL(5,2) NOT NULL DEFAULT 0;
ALTER TABLE "Organization" ADD CONSTRAINT "Organization_loyaltyRate_check" CHECK ("loyaltyRate" BETWEEN 0 AND 100);
