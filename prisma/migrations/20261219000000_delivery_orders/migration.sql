-- Pedidos a domicilio: un separado con dirección que puede salir "en camino".
ALTER TABLE "Layaway" ADD COLUMN "address" VARCHAR(300);
ALTER TABLE "Layaway" ADD COLUMN "delivery" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Layaway" ADD COLUMN "onTheWayAt" TIMESTAMPTZ(3);
ALTER TABLE "Layaway" ADD CONSTRAINT "Layaway_delivery_address_check" CHECK (NOT "delivery" OR "address" IS NOT NULL);
