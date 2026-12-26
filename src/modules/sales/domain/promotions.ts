import { Prisma } from '../../../generated/prisma/client';
import { round } from './calculations';

export interface PromotionRule {
  kind: 'PERCENT' | 'BUY_X_PAY_Y' | 'PRICE';
  percent: Prisma.Decimal | null;
  buyQty: number | null;
  payQty: number | null;
  specialPrice: Prisma.Decimal | null;
  /** AAAA-MM-DD en la zona de la tienda. */
  validFrom: string | null;
  validUntil: string | null;
  /** Días de la semana (0 = domingo); vacío = todos. */
  weekdays: number[];
  /** «HH:MM»; ambos o ninguno. */
  startTime: string | null;
  endTime: string | null;
  variantIds: Set<string>;
}

const toMinutes = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return h! * 60 + m!;
};

/** ¿Está vigente en este instante (ya convertido a la hora de la tienda)? */
export function isActiveAt(
  rule: PromotionRule,
  clock: { day: string; minutes: number; weekday: number },
): boolean {
  if (rule.validFrom && clock.day < rule.validFrom) return false;
  if (rule.validUntil && clock.day > rule.validUntil) return false;
  if (rule.weekdays.length && !rule.weekdays.includes(clock.weekday))
    return false;
  if (rule.startTime && rule.endTime) {
    const start = toMinutes(rule.startTime);
    const end = toMinutes(rule.endTime);
    if (start < end) return clock.minutes >= start && clock.minutes < end;
    // Franja que cruza la medianoche (p. ej. 22:00 a 02:00).
    if (start > end) return clock.minutes >= start || clock.minutes < end;
  }
  return true;
}

/** Cuánto se ahorra en una línea con esta promoción; nunca encarece. */
export function promotionSaving(
  rule: PromotionRule,
  price: Prisma.Decimal,
  quantity: Prisma.Decimal,
  precision: number,
): Prisma.Decimal {
  const zero = new Prisma.Decimal(0);
  if (rule.kind === 'PERCENT')
    return round(
      price
        .mul(quantity)
        .mul(rule.percent ?? 0)
        .div(100),
      precision,
    );
  if (rule.kind === 'BUY_X_PAY_Y') {
    const sets = quantity.div(rule.buyQty!).floor();
    return round(price.mul(rule.buyQty! - rule.payQty!).mul(sets), precision);
  }
  return Prisma.Decimal.max(
    round(price.minus(rule.specialPrice!).mul(quantity), precision),
    zero,
  );
}

/** El mayor ahorro entre las promociones vigentes que incluyen el artículo. */
export function bestPromotionSaving(
  rules: PromotionRule[],
  clock: { day: string; minutes: number; weekday: number },
  variantId: string,
  price: Prisma.Decimal,
  quantity: Prisma.Decimal,
  precision: number,
): Prisma.Decimal {
  let best = new Prisma.Decimal(0);
  for (const rule of rules) {
    if (!rule.variantIds.has(variantId) || !isActiveAt(rule, clock)) continue;
    const saving = promotionSaving(rule, price, quantity, precision);
    if (saving.gt(best)) best = saving;
  }
  return best;
}
