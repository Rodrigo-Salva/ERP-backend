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
) {
  const gross = round(price.mul(quantity), precision);
  // Los combos y las promociones no se acumulan por encima del precio de lista.
  const saved = Prisma.Decimal.min(
    gross,
    round(promoSavings(price, quantity, promo), precision).plus(combo ?? 0),
  );
  // El descuento manual se aplica sobre lo que queda después de la promoción.
  const discount = saved.plus(
    round(gross.minus(saved).mul(discountRate).div(100), precision),
  );
  const net = gross.minus(discount);
  const tax = round(
    included
      ? net.minus(net.div(new Prisma.Decimal(1).plus(taxRate.div(100))))
      : net.mul(taxRate).div(100),
    precision,
  );
  return { gross, discount, tax, total: included ? net : net.plus(tax) };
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
