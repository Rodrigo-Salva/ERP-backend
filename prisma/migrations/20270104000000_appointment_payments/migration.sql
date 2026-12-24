-- Cobro de citas: cuánto, con qué medio y cuándo se pagó cada cita.
ALTER TABLE "Appointment"
  ADD COLUMN "paidAt" TIMESTAMPTZ(3),
  ADD COLUMN "paidAmount" DECIMAL(18,4),
  ADD COLUMN "paymentMethodId" UUID,
  ADD COLUMN "paymentMethodName" VARCHAR(80),
  ADD COLUMN "paymentReference" VARCHAR(60),
  ADD CONSTRAINT "Appointment_payment_check" CHECK (
    ("paidAt" IS NULL AND "paidAmount" IS NULL AND "paymentMethodId" IS NULL AND "paymentMethodName" IS NULL)
    OR ("paidAt" IS NOT NULL AND "paidAmount" > 0 AND "paymentMethodId" IS NOT NULL AND "paymentMethodName" IS NOT NULL)
  ),
  ADD CONSTRAINT "Appointment_paymentMethod_fkey" FOREIGN KEY ("organizationId", "paymentMethodId") REFERENCES "PaymentMethod"("organizationId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
