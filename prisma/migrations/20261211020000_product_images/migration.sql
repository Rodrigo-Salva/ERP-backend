-- Foto pequeña de cada producto. Va en su propia tabla para que las listas de productos
-- no carguen los bytes; "imageUpdatedAt" sirve para saber si hay foto y renovar la caché.
ALTER TABLE "Product" ADD COLUMN "imageUpdatedAt" TIMESTAMPTZ(3);
CREATE TABLE "ProductImage" (
  "organizationId" UUID NOT NULL,
  "productId" UUID NOT NULL,
  "contentType" VARCHAR(30) NOT NULL,
  "data" BYTEA NOT NULL,
  CONSTRAINT "ProductImage_pkey" PRIMARY KEY ("organizationId", "productId")
);
ALTER TABLE "ProductImage" ADD CONSTRAINT "ProductImage_product_fkey" FOREIGN KEY ("organizationId", "productId") REFERENCES "Product"("organizationId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "ProductImage" ADD CONSTRAINT "ProductImage_size_check" CHECK (octet_length("data") <= 150000);
