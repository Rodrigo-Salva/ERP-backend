import { Prisma } from '../../../generated/prisma/client';
export const round = (value: Prisma.Decimal, precision: number) =>
  value.toDecimalPlaces(precision, Prisma.Decimal.ROUND_HALF_UP);
export interface Promo {
  quantity: Prisma.Decimal;
  price: Prisma.Decimal;
}
/** Ahorro por cada grupo completo de la promoción; nunca encarece la venta. */
export function promoSavings(
  price: Prisma.Decimal,
  quantity: Prisma.Decimal,
  promo?: Promo | null,
): Prisma.Decimal {
  if (!promo) return new Prisma.Decimal(0);
  const perGroup = price.mul(promo.quantity).minus(promo.price);
  return Prisma.Decimal.max(
    perGroup.mul(quantity.div(promo.quantity).floor()),
    0,
  );
}
/** Impuesto de una línea: el propio del producto o, si no tiene, el general de la organización. */
export const taxRateOf = (
  product: { taxRate: Prisma.Decimal | null },
  settings: { taxRate: Prisma.Decimal },
): Prisma.Decimal => product.taxRate ?? settings.taxRate;
export function lineTotals(
  price: Prisma.Decimal,
  quantity: Prisma.Decimal,
  discountRate: Prisma.Decimal,
  taxRate: Prisma.Decimal,
  included: boolean,
  precision: number,
  promo?: Promo | null,
  /** Descuento fijo que le toca a esta línea por un combo. */
  combo?: Prisma.Decimal,
  /** Parte que le toca de un descuento de monto fijo sobre toda la venta. */
  extra?: Prisma.Decimal,
) {
  const gross = round(price.mul(quantity), precision);
  // Los combos y las promociones no se acumulan por encima del precio de lista.
  const saved = Prisma.Decimal.min(
    gross,
    round(promoSavings(price, quantity, promo), precision).plus(combo ?? 0),
  );
  // El descuento manual se aplica sobre lo que queda después de la promoción.
  const byRate = saved.plus(
    round(gross.minus(saved).mul(discountRate).div(100), precision),
  );
  // El descuento de monto fijo nunca deja la línea en negativo.
  const extraDiscount = Prisma.Decimal.min(extra ?? 0, gross.minus(byRate));
  const discount = byRate.plus(extraDiscount);
  const net = gross.minus(discount);
  const tax = round(
    included
      ? net.minus(net.div(new Prisma.Decimal(1).plus(taxRate.div(100))))
      : net.mul(taxRate).div(100),
    precision,
  );
  return {
    gross,
    discount,
    extraDiscount,
    tax,
    total: included ? net : net.plus(tax),
  };
}
/**
 * Reparte un descuento de monto fijo entre las líneas en proporción a lo que valen. Cada una
 * recibe a lo sumo su propio valor; lo que sobre por redondeo se le suma a las que aún caben.
 */
export function allocateDiscount(
  nets: Prisma.Decimal[],
  discount: Prisma.Decimal,
  precision: number,
): Prisma.Decimal[] {
  const sum = nets.reduce((a, b) => a.plus(b), new Prisma.Decimal(0));
  if (sum.lte(0)) return nets.map(() => new Prisma.Decimal(0));
  const shares = nets.map((net) =>
    Prisma.Decimal.min(net, round(discount.mul(net).div(sum), precision)),
  );
  let left = discount.minus(
    shares.reduce((a, b) => a.plus(b), new Prisma.Decimal(0)),
  );
  return shares.map((share, index) => {
    const extra = Prisma.Decimal.min(left, nets[index]!.minus(share));
    left = left.minus(extra);
    return share.plus(extra);
  });
}
export function returnPart(
  total: Prisma.Decimal,
  quantity: Prisma.Decimal,
  already: Prisma.Decimal,
  returned: Prisma.Decimal,
  precision: number,
) {
  return round(
    total.mul(already.plus(returned)).div(quantity),
    precision,
  ).minus(round(total.mul(already).div(quantity), precision));
}
