import { Prisma } from '../../../generated/prisma/client';

type Prices = { price: Prisma.Decimal; cost: Prisma.Decimal };

/** Anota lo que cambió de precio o costo entre dos estados de una variante. */
export async function recordPriceChanges(
  tx: Prisma.TransactionClient,
  organizationId: string,
  actorId: string,
  variantId: string,
  before: Prices,
  after: Partial<Prices>,
) {
  const rows = (['price', 'cost'] as const)
    .filter((field) => after[field] && !after[field].eq(before[field]))
    .map((field) => ({
      organizationId,
      variantId,
      actorId,
      field,
      before: before[field],
      after: after[field]!,
    }));
  if (rows.length) await tx.priceChange.createMany({ data: rows });
}
