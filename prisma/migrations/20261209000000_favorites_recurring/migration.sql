-- Artículos favoritos para vender con un toque.
ALTER TABLE "ProductVariant" ADD COLUMN "favorite" BOOLEAN NOT NULL DEFAULT false;

-- Gastos que se repiten cada mes (alquiler, luz, sueldos). No se registran solos:
-- "lastMonth" recuerda el último mes en que alguien confirmó el pago.
CREATE TABLE "RecurringExpense" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "branchId" UUID NOT NULL,
  "categoryId" UUID NOT NULL,
  "description" VARCHAR(300) NOT NULL,
  "amount" DECIMAL(18,4) NOT NULL,
  "dayOfMonth" INTEGER NOT NULL,
  "lastMonth" VARCHAR(7),
  "archivedAt" TIMESTAMPTZ(3),
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "RecurringExpense_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "RecurringExpense_organizationId_branchId_idx" ON "RecurringExpense"("organizationId", "branchId");
ALTER TABLE "RecurringExpense" ADD CONSTRAINT "RecurringExpense_branch_fkey" FOREIGN KEY ("organizationId", "branchId") REFERENCES "Branch"("organizationId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "RecurringExpense" ADD CONSTRAINT "RecurringExpense_category_fkey" FOREIGN KEY ("organizationId", "categoryId") REFERENCES "ExpenseCategory"("organizationId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "RecurringExpense" ADD CONSTRAINT "RecurringExpense_values_check" CHECK ("amount" > 0 AND "dayOfMonth" BETWEEN 1 AND 31);
