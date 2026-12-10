-- Promoción por cantidad: "3 por S/ 10". Cada grupo completo cuesta "promoPrice".
ALTER TABLE "ProductVariant" ADD COLUMN "promoPrice" DECIMAL(18,4);
ALTER TABLE "ProductVariant" ADD COLUMN "promoQty" DECIMAL(18,3);
ALTER TABLE "ProductVariant" ADD CONSTRAINT "ProductVariant_promo_check"
CHECK (("promoPrice" IS NULL AND "promoQty" IS NULL) OR ("promoPrice" >= 0 AND "promoQty" > 1));
