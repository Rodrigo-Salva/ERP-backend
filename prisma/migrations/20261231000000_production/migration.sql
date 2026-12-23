-- Producción: recetas (insumos por tanda) y corridas que consumen insumos y suman producto terminado.
CREATE TABLE "Recipe" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "outputVariantId" UUID NOT NULL,
  "yield" DECIMAL(18,3) NOT NULL,
  "note" VARCHAR(300),
  "archivedAt" TIMESTAMPTZ(3),
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  "updatedAt" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "Recipe_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "Recipe_yield_check" CHECK ("yield" > 0),
  CONSTRAINT "Recipe_output_fkey" FOREIGN KEY ("organizationId", "outputVariantId") REFERENCES "ProductVariant"("organizationId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX "Recipe_organizationId_id_key" ON "Recipe"("organizationId", "id");
CREATE UNIQUE INDEX "Recipe_organizationId_outputVariantId_key" ON "Recipe"("organizationId", "outputVariantId");

CREATE TABLE "RecipeIngredient" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "recipeId" UUID NOT NULL,
  "variantId" UUID NOT NULL,
  "quantity" DECIMAL(18,3) NOT NULL,
  CONSTRAINT "RecipeIngredient_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "RecipeIngredient_quantity_check" CHECK ("quantity" > 0),
  CONSTRAINT "RecipeIngredient_recipe_fkey" FOREIGN KEY ("organizationId", "recipeId") REFERENCES "Recipe"("organizationId", "id") ON DELETE CASCADE ON UPDATE RESTRICT,
  CONSTRAINT "RecipeIngredient_variant_fkey" FOREIGN KEY ("organizationId", "variantId") REFERENCES "ProductVariant"("organizationId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX "RecipeIngredient_recipeId_variantId_key" ON "RecipeIngredient"("recipeId", "variantId");
CREATE INDEX "RecipeIngredient_variant_idx" ON "RecipeIngredient"("organizationId", "variantId");

CREATE TABLE "ProductionRun" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "branchId" UUID NOT NULL,
  "warehouseId" UUID NOT NULL,
  "recipeId" UUID NOT NULL,
  "outputVariantId" UUID NOT NULL,
  "actorId" UUID NOT NULL,
  "batches" DECIMAL(18,3) NOT NULL,
  "quantity" DECIMAL(18,3) NOT NULL,
  "totalCost" DECIMAL(18,4) NOT NULL,
  "unitCost" DECIMAL(18,4) NOT NULL,
  "consumed" JSONB NOT NULL,
  "note" VARCHAR(300),
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  CONSTRAINT "ProductionRun_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ProductionRun_amounts_check" CHECK ("batches" > 0 AND "quantity" > 0 AND "totalCost" >= 0 AND "unitCost" >= 0),
  CONSTRAINT "ProductionRun_warehouse_fkey" FOREIGN KEY ("organizationId", "branchId", "warehouseId") REFERENCES "Warehouse"("organizationId", "branchId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "ProductionRun_recipe_fkey" FOREIGN KEY ("organizationId", "recipeId") REFERENCES "Recipe"("organizationId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "ProductionRun_output_fkey" FOREIGN KEY ("organizationId", "outputVariantId") REFERENCES "ProductVariant"("organizationId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "ProductionRun_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "ProductionRun_branch_idx" ON "ProductionRun"("organizationId", "branchId", "createdAt");
