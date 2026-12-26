import { Prisma } from '../../generated/prisma/client';
import { dayBounds } from './time';

/** Lo mínimo del cliente de base de datos que se necesita (también sirve dentro de una transacción). */
interface Db {
  sale: Pick<Prisma.TransactionClient['sale'], 'aggregate'>;
  saleReturn: Pick<Prisma.TransactionClient['saleReturn'], 'aggregate'>;
}

/** Ventas cobradas menos lo devuelto entre dos días (incluidos), en la zona horaria dada. */
export async function netSold(
  db: Db,
  organizationId: string,
  timeZone: string,
  fromDay: string,
  toDay: string,
  branchIds?: string[],
): Promise<Prisma.Decimal> {
  const bounds = dayBounds(timeZone, fromDay, toDay);
  const range = { gte: new Date(bounds.from!), lte: new Date(bounds.to!) };
  const branch = branchIds ? { branchId: { in: branchIds } } : {};
  const [sales, returns] = await Promise.all([
    db.sale.aggregate({
      where: {
        organizationId,
        ...branch,
        status: { in: ['CONFIRMED', 'PARTIAL_RETURN', 'RETURNED'] },
        confirmedAt: range,
      },
      _sum: { total: true },
    }),
    db.saleReturn.aggregate({
      where: { organizationId, ...branch, createdAt: range },
      _sum: { total: true },
    }),
  ]);
  return new Prisma.Decimal(sales._sum.total ?? 0).minus(
    returns._sum.total ?? 0,
  );
}

/** Primer día del mes de una fecha AAAA-MM-DD. */
export const monthStartKey = (day: string): string => `${day.slice(0, 8)}01`;
