-- La línea de tiempo del pedido a domicilio también anota cuando se cancela.
ALTER TABLE "DeliveryEvent" DROP CONSTRAINT "DeliveryEvent_kind_check";
ALTER TABLE "DeliveryEvent" ADD CONSTRAINT "DeliveryEvent_kind_check" CHECK ("kind" IN ('ASSIGNED', 'ON_THE_WAY', 'FAILED', 'DELIVERED', 'CANCELLED'));
