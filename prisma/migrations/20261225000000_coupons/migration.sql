-- Cupones de descuento: un código que da un % en toda la venta, con vigencia y tope de usos.
CREATE TABLE "Coupon" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "code" VARCHAR(30) NOT NULL,
  "percent" DECIMAL(5,2) NOT NULL,
  "validFrom" DATE,
  "validUntil" DATE,
  "maxUses" INTEGER,
  "uses" INTEGER NOT NULL DEFAULT 0,
  "archivedAt" TIMESTAMPTZ(3),
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  CONSTRAINT "Coupon_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "Coupon_percent_check" CHECK ("percent" > 0 AND "percent" <= 100),
  CONSTRAINT "Coupon_maxUses_check" CHECK ("maxUses" IS NULL OR "maxUses" > 0),
  CONSTRAINT "Coupon_uses_check" CHECK ("uses" >= 0 AND ("maxUses" IS NULL OR "uses" <= "maxUses")),
  CONSTRAINT "Coupon_code_check" CHECK ("code" ~ '^[A-Z0-9][A-Z0-9_-]{2,29}$'),
  CONSTRAINT "Coupon_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX "Coupon_organizationId_id_key" ON "Coupon"("organizationId", "id");
CREATE UNIQUE INDEX "Coupon_organizationId_code_key" ON "Coupon"("organizationId", "code");
ALTER TABLE "Sale" ADD COLUMN "couponId" UUID;
ALTER TABLE "Sale" ADD CONSTRAINT "Sale_coupon_fkey" FOREIGN KEY ("organizationId", "couponId") REFERENCES "Coupon"("organizationId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
