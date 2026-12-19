-- Saludo de cumpleaños (con permiso del cliente) y pedidos de compra enviados al proveedor por WhatsApp.
ALTER TABLE "Customer" ADD COLUMN "birthday" DATE;
ALTER TABLE "WhatsappNotification" DROP CONSTRAINT "WhatsappNotification_kind_check";
ALTER TABLE "WhatsappNotification" ADD CONSTRAINT "WhatsappNotification_kind_check" CHECK ("kind" IN ('ORDER_DISPATCH', 'DEBT_REMINDER', 'SALE_RECEIPT', 'OWNER_ALERT', 'ORDER_STATUS', 'INSTALLMENT', 'BIRTHDAY', 'SUPPLIER_ORDER'));
