-- Pagos con billetera (Yape, Plin…) o transferencia: el método puede exigir el número de operación.
ALTER TABLE "PaymentMethod" ADD COLUMN "requiresReference" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Payment" ADD COLUMN "reference" VARCHAR(60);
