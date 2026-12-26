import { Prisma } from '../../src/generated/prisma/client';
import {
  bestPromotionSaving,
  isActiveAt,
  promotionSaving,
  PromotionRule,
} from '../../src/modules/sales/domain/promotions';

const D = (v: string | number) => new Prisma.Decimal(v);
const rule = (patch: Partial<PromotionRule>): PromotionRule => ({
  kind: 'PERCENT',
  percent: D(10),
  buyQty: null,
  payQty: null,
  specialPrice: null,
  validFrom: null,
  validUntil: null,
  weekdays: [],
  startTime: null,
  endTime: null,
  variantIds: new Set(['v1']),
  ...patch,
});
const at = (day: string, hhmm: string, weekday: number) => {
  const [h, m] = hhmm.split(':').map(Number);
  return { day, minutes: h! * 60 + m!, weekday };
};

describe('Vigencia de una promoción', () => {
  it('respeta fechas, días de la semana y franja horaria', () => {
    const r = rule({
      validFrom: '2026-12-01',
      validUntil: '2026-12-31',
      weekdays: [5, 6],
      startTime: '18:00',
      endTime: '21:00',
    });
    expect(isActiveAt(r, at('2026-12-25', '19:30', 5))).toBe(true);
    expect(isActiveAt(r, at('2026-12-25', '21:00', 5))).toBe(false); // el fin no entra
    expect(isActiveAt(r, at('2026-12-25', '17:59', 5))).toBe(false);
    expect(isActiveAt(r, at('2026-12-24', '19:30', 4))).toBe(false); // otro día
    expect(isActiveAt(r, at('2027-01-01', '19:30', 5))).toBe(false); // fuera de fechas
    expect(isActiveAt(r, at('2026-11-30', '19:30', 5))).toBe(false);
  });

  it('una franja que cruza la medianoche funciona', () => {
    const r = rule({ startTime: '22:00', endTime: '02:00' });
    expect(isActiveAt(r, at('2026-12-25', '23:00', 5))).toBe(true);
    expect(isActiveAt(r, at('2026-12-26', '01:30', 6))).toBe(true);
    expect(isActiveAt(r, at('2026-12-26', '12:00', 6))).toBe(false);
  });

  it('sin condiciones está siempre vigente', () => {
    expect(isActiveAt(rule({}), at('2026-12-25', '03:00', 5))).toBe(true);
  });
});

describe('Ahorro de una promoción', () => {
  it('porcentaje sobre la línea', () => {
    expect(promotionSaving(rule({}), D('10'), D('3'), 2).toString()).toBe('3');
  });
  it('lleva X paga Y solo por grupos completos', () => {
    const r = rule({
      kind: 'BUY_X_PAY_Y',
      percent: null,
      buyQty: 3,
      payQty: 2,
    });
    expect(promotionSaving(r, D('10'), D('2'), 2).toString()).toBe('0'); // no completa un grupo
    expect(promotionSaving(r, D('10'), D('3'), 2).toString()).toBe('10');
    expect(promotionSaving(r, D('10'), D('7'), 2).toString()).toBe('20'); // dos grupos
  });
  it('2x1 deja uno gratis por cada par', () => {
    const r = rule({
      kind: 'BUY_X_PAY_Y',
      percent: null,
      buyQty: 2,
      payQty: 1,
    });
    expect(promotionSaving(r, D('8.50'), D('5'), 2).toString()).toBe('17');
  });
  it('precio especial: nunca encarece', () => {
    const cheap = rule({ kind: 'PRICE', percent: null, specialPrice: D('7') });
    expect(promotionSaving(cheap, D('10'), D('2'), 2).toString()).toBe('6');
    const dear = rule({ kind: 'PRICE', percent: null, specialPrice: D('12') });
    expect(promotionSaving(dear, D('10'), D('2'), 2).toString()).toBe('0');
  });
  it('redondea a la precisión de la moneda', () => {
    expect(
      promotionSaving(
        rule({ percent: D(15) }),
        D('0.99'),
        D('1'),
        2,
      ).toString(),
    ).toBe('0.15');
  });
});

describe('Mejor promoción de un artículo', () => {
  const now = at('2026-12-25', '12:00', 5);
  it('toma la que más ahorra entre las vigentes que incluyen el artículo', () => {
    const rules = [
      rule({ percent: D(10) }),
      rule({ percent: D(30) }),
      rule({ percent: D(90), variantIds: new Set(['otro']) }),
      rule({ percent: D(80), validUntil: '2020-01-01' }),
    ];
    expect(
      bestPromotionSaving(rules, now, 'v1', D('10'), D('1'), 2).toString(),
    ).toBe('3');
  });
  it('sin promociones aplicables ahorra 0', () => {
    expect(
      bestPromotionSaving([], now, 'v1', D('10'), D('1'), 2).toString(),
    ).toBe('0');
  });
});
