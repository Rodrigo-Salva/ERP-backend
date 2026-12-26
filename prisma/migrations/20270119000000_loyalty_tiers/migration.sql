-- Niveles de fidelización: [{ name, minSpent, rate }]; vacío = una sola tasa para todos.
ALTER TABLE "Organization" ADD COLUMN "loyaltyTiers" JSONB NOT NULL DEFAULT '[]';
