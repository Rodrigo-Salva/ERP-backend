-- Promociones programadas: un descuento, un "lleva X paga Y" o un precio especial para
-- ciertos artículos, vigente entre fechas y, si se quiere, solo ciertos días y horas.
CREATE TABLE "Promotion" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "name" VARCHAR(80) NOT NULL,
  "kind" VARCHAR(12) NOT NULL,
  "percent" DECIMAL(5,2),
  "buyQty" INTEGER,
  "payQty" INTEGER,
  "specialPrice" DECIMAL(18,4),
  "validFrom" DATE,
  "validUntil" DATE,
  "weekdays" INTEGER[] NOT NULL DEFAULT ARRAY[]::INTEGER[],
  "startTime" VARCHAR(5),
  "endTime" VARCHAR(5),
  "archivedAt" TIMESTAMPTZ(3),
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Promotion_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "Promotion_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "Promotion_kind_check" CHECK (
    ("kind" = 'PERCENT' AND "percent" > 0 AND "percent" <= 100 AND "buyQty" IS NULL AND "payQty" IS NULL AND "specialPrice" IS NULL)
    OR ("kind" = 'BUY_X_PAY_Y' AND "buyQty" > 1 AND "payQty" >= 0 AND "payQty" < "buyQty" AND "percent" IS NULL AND "specialPrice" IS NULL)
    OR ("kind" = 'PRICE' AND "specialPrice" >= 0 AND "percent" IS NULL AND "buyQty" IS NULL AND "payQty" IS NULL)
  ),
  CONSTRAINT "Promotion_dates_check" CHECK ("validFrom" IS NULL OR "validUntil" IS NULL OR "validFrom" <= "validUntil"),
  CONSTRAINT "Promotion_window_check" CHECK (
    ("startTime" IS NULL AND "endTime" IS NULL)
    OR ("startTime" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND "endTime" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$')
  )
);
CREATE UNIQUE INDEX "Promotion_organizationId_id_key" ON "Promotion"("organizationId", "id");

CREATE TABLE "PromotionItem" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "promotionId" UUID NOT NULL,
  "variantId" UUID NOT NULL,
  CONSTRAINT "PromotionItem_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "PromotionItem_promotion_fkey" FOREIGN KEY ("organizationId", "promotionId") REFERENCES "Promotion"("organizationId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "PromotionItem_variant_fkey" FOREIGN KEY ("organizationId", "variantId") REFERENCES "ProductVariant"("organizationId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX "PromotionItem_promotionId_variantId_key" ON "PromotionItem"("promotionId", "variantId");
