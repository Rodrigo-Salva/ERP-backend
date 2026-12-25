-- Opción para no vender mercadería vencida: con ella encendida, una venta se rechaza
-- mientras el artículo tenga unidades vencidas sin dar de baja.
ALTER TABLE "Organization" ADD COLUMN "blockExpiredSales" BOOLEAN NOT NULL DEFAULT false;
