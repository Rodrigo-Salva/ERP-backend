-- Boleta por WhatsApp al cliente y alertas al dueño (caja con diferencia, stock bajo).
ALTER TABLE "Organization" ADD COLUMN "whatsappReceipts" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Organization" ADD COLUMN "whatsappOwnerAlerts" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Organization" ADD COLUMN "whatsappOwnerPhone" VARCHAR(40);
ALTER TABLE "WhatsappNotification" ALTER COLUMN "customerId" DROP NOT NULL;
ALTER TABLE "WhatsappNotification" DROP CONSTRAINT "WhatsappNotification_kind_check";
ALTER TABLE "WhatsappNotification" ADD CONSTRAINT "WhatsappNotification_kind_check" CHECK ("kind" IN ('ORDER_DISPATCH', 'DEBT_REMINDER', 'SALE_RECEIPT', 'OWNER_ALERT'));
