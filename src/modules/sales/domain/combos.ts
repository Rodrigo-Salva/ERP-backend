import { Prisma } from '../../../generated/prisma/client';

export interface ComboDefinition {
  price: Prisma.Decimal;
  items: Array<{ variantId: string; quantity: Prisma.Decimal }>;
}
export interface ComboLine {
  variantId: string;
  /** Solo las unidades sueltas participan; cajas y paquetes no. */
  factor: Prisma.Decimal;
  quantity: Prisma.Decimal;
  /** Precio por unidad vigente. */
  price: Prisma.Decimal;
}

/**
 * Descuento de cada línea por los combos completos que hay en el carrito. Un mismo
 * artículo no se cuenta en dos combos a la vez, y el combo nunca encarece la venta. El
 * ahorro se reparte entre las líneas según su peso en el precio de lista, y el último
 * absorbe el redondeo para que la suma sea exacta.
 */
export function comboDiscounts(
  lines: ComboLine[],
  combos: ComboDefinition[],
  precision: number,
): Prisma.Decimal[] {
  const extra = lines.map(() => new Prisma.Decimal(0));
  const free = lines.map((l) =>
    l.factor.eq(1) ? l.quantity : new Prisma.Decimal(0),
  );
  for (const combo of combos) {
    const parts = combo.items.map((item) => ({
      item,
      index: lines.findIndex(
        (l) => l.variantId === item.variantId && l.factor.eq(1),
      ),
    }));
    if (parts.some((p) => p.index < 0)) continue;
    const sets = Prisma.Decimal.min(
      ...parts.map((p) => free[p.index]!.div(p.item.quantity).floor()),
    );
    if (sets.lte(0)) continue;
    const list = parts.reduce(
      (sum, p) => sum.plus(lines[p.index]!.price.mul(p.item.quantity)),
      new Prisma.Decimal(0),
    );
    const total = list.minus(combo.price).mul(sets);
    if (total.lte(0)) continue;
    let given = new Prisma.Decimal(0);
    parts.forEach((p, order) => {
      const weight = lines[p.index]!.price.mul(p.item.quantity).div(list);
      const share =
        order === parts.length - 1
          ? total.minus(given)
          : total
              .mul(weight)
              .toDecimalPlaces(precision, Prisma.Decimal.ROUND_HALF_UP);
      given = given.plus(share);
      extra[p.index] = extra[p.index]!.plus(share);
      free[p.index] = free[p.index]!.minus(p.item.quantity.mul(sets));
    });
  }
  return extra;
}
