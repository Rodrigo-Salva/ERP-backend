-- Respuestas automáticas a clientes que escriben por WhatsApp («¿cuánto debo?», «mis puntos»).
ALTER TABLE "WhatsappNotification" DROP CONSTRAINT "WhatsappNotification_kind_check";
ALTER TABLE "WhatsappNotification" ADD CONSTRAINT "WhatsappNotification_kind_check" CHECK ("kind" IN ('ORDER_DISPATCH', 'DEBT_REMINDER', 'SALE_RECEIPT', 'OWNER_ALERT', 'ORDER_STATUS', 'INSTALLMENT', 'BIRTHDAY', 'SUPPLIER_ORDER', 'AUTO_REPLY'));
