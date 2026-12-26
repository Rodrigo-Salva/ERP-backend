-- Listas de precios: cada lista fija el precio de algunos artículos; un cliente o un grupo
-- de clientes puede tener una, y entonces paga esos precios en vez del precio normal.
CREATE TABLE "PriceList" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "name" VARCHAR(80) NOT NULL,
  "archivedAt" TIMESTAMPTZ(3),
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PriceList_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "PriceList_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX "PriceList_organizationId_id_key" ON "PriceList"("organizationId", "id");
CREATE UNIQUE INDEX "PriceList_organizationId_name_key" ON "PriceList"("organizationId", "name");

CREATE TABLE "PriceListItem" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "priceListId" UUID NOT NULL,
  "variantId" UUID NOT NULL,
  "price" DECIMAL(18,4) NOT NULL,
  CONSTRAINT "PriceListItem_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "PriceListItem_price_check" CHECK ("price" >= 0),
  CONSTRAINT "PriceListItem_list_fkey" FOREIGN KEY ("organizationId", "priceListId") REFERENCES "PriceList"("organizationId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "PriceListItem_variant_fkey" FOREIGN KEY ("organizationId", "variantId") REFERENCES "ProductVariant"("organizationId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX "PriceListItem_priceListId_variantId_key" ON "PriceListItem"("priceListId", "variantId");

ALTER TABLE "Customer" ADD COLUMN "priceListId" UUID;
ALTER TABLE "Customer" ADD CONSTRAINT "Customer_priceList_fkey" FOREIGN KEY ("organizationId", "priceListId") REFERENCES "PriceList"("organizationId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "CustomerGroup" ADD COLUMN "priceListId" UUID;
ALTER TABLE "CustomerGroup" ADD CONSTRAINT "CustomerGroup_priceList_fkey" FOREIGN KEY ("organizationId", "priceListId") REFERENCES "PriceList"("organizationId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
