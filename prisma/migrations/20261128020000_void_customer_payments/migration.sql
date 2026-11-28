-- Un abono es inmutable: se anula con un registro contrario que apunta al original.
ALTER TABLE "CustomerPayment" ADD COLUMN "voidsId" UUID;
ALTER TABLE "CustomerPayment" ADD COLUMN "reason" VARCHAR(300);
ALTER TABLE "CustomerPayment" DROP CONSTRAINT "CustomerPayment_amount_check";
ALTER TABLE "CustomerPayment" ADD CONSTRAINT "CustomerPayment_amount_check"
CHECK (("voidsId" IS NULL AND "amount" > 0) OR ("voidsId" IS NOT NULL AND "amount" < 0 AND "reason" IS NOT NULL));
-- Un abono solo se puede anular una vez.
CREATE UNIQUE INDEX "CustomerPayment_voidsId_key" ON "CustomerPayment"("voidsId");
ALTER TABLE "CustomerPayment" ADD CONSTRAINT "CustomerPayment_voidsId_fkey" FOREIGN KEY ("voidsId") REFERENCES "CustomerPayment"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;
