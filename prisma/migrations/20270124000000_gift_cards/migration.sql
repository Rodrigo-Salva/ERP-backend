-- Tarjetas de regalo: el saldo es la suma de sus movimientos (inmutables).
CREATE TABLE "GiftCard" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "code" VARCHAR(24) NOT NULL,
  "initialAmount" DECIMAL(18,4) NOT NULL,
  "expiresAt" DATE,
  "customerId" UUID,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "GiftCard_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "GiftCard_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "GiftCard_amount_check" CHECK ("initialAmount" > 0)
);
CREATE UNIQUE INDEX "GiftCard_organizationId_id_key" ON "GiftCard"("organizationId", "id");
CREATE UNIQUE INDEX "GiftCard_organizationId_code_key" ON "GiftCard"("organizationId", "code");

CREATE TABLE "GiftCardMovement" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "giftCardId" UUID NOT NULL,
  "kind" VARCHAR(10) NOT NULL,
  "amount" DECIMAL(18,4) NOT NULL,
  "saleId" UUID,
  "actorId" UUID NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "GiftCardMovement_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "GiftCardMovement_card_fkey" FOREIGN KEY ("organizationId", "giftCardId") REFERENCES "GiftCard"("organizationId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "GiftCardMovement_kind_check" CHECK (
    ("kind" = 'ISSUE' AND "amount" > 0) OR ("kind" = 'USE' AND "amount" < 0)
  )
);
CREATE INDEX "GiftCardMovement_organizationId_giftCardId_idx" ON "GiftCardMovement"("organizationId", "giftCardId");
CREATE INDEX "GiftCardMovement_organizationId_saleId_idx" ON "GiftCardMovement"("organizationId", "saleId");
CREATE TRIGGER "GiftCardMovement_immutable" BEFORE UPDATE OR DELETE ON "GiftCardMovement"
FOR EACH ROW EXECUTE FUNCTION erp_reject_change();
