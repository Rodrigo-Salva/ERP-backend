-- Una cotización queda aceptada cuando se cobra la venta que salió de ella.
ALTER TABLE "Quote" ADD COLUMN "acceptedAt" TIMESTAMPTZ(3), ADD COLUMN "saleId" UUID;
ALTER TABLE "Sale" ADD COLUMN "quoteId" UUID;
