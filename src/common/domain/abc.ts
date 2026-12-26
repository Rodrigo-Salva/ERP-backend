import { Prisma } from '../../generated/prisma/client';

export type AbcClass = 'A' | 'B' | 'C';

/**
 * Clasificación ABC por ventas: A son los que juntos hacen el 80 % de lo vendido, B el
 * siguiente 15 % y C el resto. Un artículo cae en la clase donde EMPIEZA su aporte
 * (el que cruza el 80 % sigue siendo A). Devuelve la lista ordenada de mayor a menor.
 */
export function classifyAbc<T extends { revenue: Prisma.Decimal }>(
  items: T[],
): Array<T & { share: Prisma.Decimal; abc: AbcClass }> {
  const sorted = [...items]
    .filter((i) => i.revenue.gt(0))
    .sort((a, b) => b.revenue.comparedTo(a.revenue));
  const total = sorted.reduce(
    (sum, i) => sum.plus(i.revenue),
    new Prisma.Decimal(0),
  );
  let before = new Prisma.Decimal(0);
  return sorted.map((item) => {
    const startShare = before.div(total).mul(100);
    before = before.plus(item.revenue);
    const abc: AbcClass = startShare.lt(80)
      ? 'A'
      : startShare.lt(95)
        ? 'B'
        : 'C';
    return {
      ...item,
      share: item.revenue.div(total).mul(100).toDecimalPlaces(2),
      abc,
    };
  });
}
