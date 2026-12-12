-- Combos: varios artículos distintos a un precio conjunto. Se detectan solos en la venta.
CREATE TABLE "Combo" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "name" VARCHAR(120) NOT NULL,
  "price" DECIMAL(18,4) NOT NULL,
  "archivedAt" TIMESTAMPTZ(3),
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Combo_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "Combo_organizationId_id_key" ON "Combo"("organizationId", "id");
CREATE TABLE "ComboItem" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "comboId" UUID NOT NULL,
  "variantId" UUID NOT NULL,
  "quantity" DECIMAL(18,3) NOT NULL,
  CONSTRAINT "ComboItem_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ComboItem_comboId_variantId_key" ON "ComboItem"("comboId", "variantId");
ALTER TABLE "Combo" ADD CONSTRAINT "Combo_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "ComboItem" ADD CONSTRAINT "ComboItem_combo_fkey" FOREIGN KEY ("organizationId", "comboId") REFERENCES "Combo"("organizationId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "ComboItem" ADD CONSTRAINT "ComboItem_variant_fkey" FOREIGN KEY ("organizationId", "variantId") REFERENCES "ProductVariant"("organizationId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "Combo" ADD CONSTRAINT "Combo_price_check" CHECK ("price" >= 0);
ALTER TABLE "ComboItem" ADD CONSTRAINT "ComboItem_quantity_check" CHECK ("quantity" > 0);
