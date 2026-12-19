-- Verificación en dos pasos (TOTP): el secreto se guarda cifrado; los códigos de rescate, solo como huella.
ALTER TABLE "User" ADD COLUMN "totpSecret" VARCHAR(255);
ALTER TABLE "User" ADD COLUMN "totpEnabledAt" TIMESTAMPTZ(3);
ALTER TABLE "User" ADD COLUMN "totpLastStep" INTEGER;
ALTER TABLE "User" ADD COLUMN "totpRecoveryHashes" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
