-- Autorización del encargado: cada encargado puede fijar un PIN (guardado con hash) para
-- aprobar en el momento lo que el cajero no puede hacer solo (descuentos, anulaciones…).
ALTER TABLE "Membership" ADD COLUMN "approvalPinHash" TEXT;
-- Quién aprobó el descuento de una venta que el cajero no podía dar solo.
ALTER TABLE "Sale" ADD COLUMN "approvedById" UUID;
