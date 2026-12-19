-- Beneficios fijos del cliente: descuento permanente y precio por mayor en toda compra.
ALTER TABLE "Customer" ADD COLUMN "discountRate" DECIMAL(5,2) NOT NULL DEFAULT 0;
ALTER TABLE "Customer" ADD COLUMN "wholesale" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Customer" ADD CONSTRAINT "Customer_discountRate_check" CHECK ("discountRate" BETWEEN 0 AND 100);
