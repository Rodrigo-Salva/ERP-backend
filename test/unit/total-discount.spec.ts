import { Prisma } from '../../src/generated/prisma/client';
import {
  allocateDiscount,
  lineTotals,
} from '../../src/modules/sales/domain/calculations';

const D = (value: string | number) => new Prisma.Decimal(value);
const text = (values: Prisma.Decimal[]) => values.map((v) => v.toString());

describe('Descuento de monto fijo sobre la venta', () => {
  it('reparte en proporción a lo que vale cada línea', () => {
    expect(text(allocateDiscount([D(30), D(10)], D(8), 2))).toEqual(['6', '2']);
  });

  it('cuadra al centavo cuando el reparto no es exacto', () => {
    const shares = allocateDiscount([D(10), D(10), D(10)], D(10), 2);
    expect(shares.reduce((a, b) => a.plus(b), D(0)).toString()).toBe('10');
    // Ninguna línea recibe más de lo que vale.
    expect(shares.every((s) => s.lte(10))).toBe(true);
  });

  it('no deja una línea en negativo y pasa el resto a las demás', () => {
    expect(text(allocateDiscount([D(1), D(99)], D(60), 2))).toEqual([
      '0.6',
      '59.4',
    ]);
    expect(text(allocateDiscount([D(5), D(5)], D(10), 2))).toEqual(['5', '5']);
  });

  it('ventas de valor cero no reciben descuento', () => {
    expect(text(allocateDiscount([D(0), D(0)], D(3), 2))).toEqual(['0', '0']);
  });

  it('se suma al descuento por porcentaje y antes del impuesto', () => {
    const totals = lineTotals(
      D(100),
      D(1),
      D(10),
      D(18),
      false,
      2,
      null,
      undefined,
      D(15),
    );
    // 100 - 10 % = 90; menos 15 fijos = 75; impuesto 13.50.
    expect(totals.discount.toString()).toBe('25');
    expect(totals.extraDiscount.toString()).toBe('15');
    expect(totals.tax.toString()).toBe('13.5');
    expect(totals.total.toString()).toBe('88.5');
  });

  it('no baja de cero aunque el monto fijo sea mayor', () => {
    const totals = lineTotals(
      D(10),
      D(1),
      D(0),
      D(18),
      false,
      2,
      null,
      undefined,
      D(50),
    );
    expect(totals.total.toString()).toBe('0');
    expect(totals.extraDiscount.toString()).toBe('10');
  });
});
