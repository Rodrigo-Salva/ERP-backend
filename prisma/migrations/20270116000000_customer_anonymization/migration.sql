-- Marca de cuándo se borraron los datos personales de un cliente (derecho de supresión).
ALTER TABLE "Customer" ADD COLUMN "anonymizedAt" TIMESTAMPTZ(3);
