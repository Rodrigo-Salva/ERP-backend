import { Injectable } from '@nestjs/common';
import { Actor, DomainService } from '../../../common/domain/domain.service';
import { Prisma } from '../../../generated/prisma/client';

const DAY = 24 * 60 * 60 * 1000;
const zero = () => new Prisma.Decimal(0);

interface Bucket {
  revenue: Prisma.Decimal;
  cost: Prisma.Decimal;
  sales: Set<string>;
}

/** Cuánto deja cada cliente y cada categoría, y cómo se ve la caja de las próximas semanas. */
@Injectable()
export class ProfitabilityService {
  constructor(private readonly domain: DomainService) {}

  private rows(buckets: Map<string, Bucket>) {
    return [...buckets]
      .map(([key, b]) => {
        const profit = b.revenue.minus(b.cost);
        return {
          key,
          sales: b.sales.size,
          revenue: b.revenue.toDecimalPlaces(4),
          profit: profit.toDecimalPlaces(4),
          margin: b.revenue.gt(0)
            ? profit.div(b.revenue).mul(100).toDecimalPlaces(1)
            : zero(),
        };
      })
      .sort((a, b) => b.profit.cmp(a.profit));
  }

  /** Ganancia (sin impuestos ni lo devuelto) por cliente y por categoría. Muestra costos: solo gestión. */
  async profitability(actor: Actor, days: number, branchId?: string) {
    await this.domain.authorize(this.domain.db, actor, 'manage', branchId);
    const scope = await this.domain.scope(actor, branchId);
    const since = new Date(Date.now() - days * DAY);
    const lines = await this.domain.db.saleLine.findMany({
      where: { sale: { ...scope.where, confirmedAt: { gte: since } } },
      select: {
        saleId: true,
        variantId: true,
        quantity: true,
        returned: true,
        total: true,
        tax: true,
        cost: true,
        sale: { select: { customerId: true } },
      },
    });
    const variants = await this.domain.db.productVariant.findMany({
      where: {
        organizationId: actor.organizationId,
        id: { in: [...new Set(lines.map((l) => l.variantId))] },
      },
      select: {
        id: true,
        product: { select: { category: { select: { name: true } } } },
      },
    });
    const categoryOf = new Map(
      variants.map((v) => [v.id, v.product.category?.name ?? 'Sin categoría']),
    );
    const byCustomer = new Map<string, Bucket>();
    const byCategory = new Map<string, Bucket>();
    const add = (
      map: Map<string, Bucket>,
      key: string,
      saleId: string,
      revenue: Prisma.Decimal,
      cost: Prisma.Decimal,
    ) => {
      const b = map.get(key) ?? {
        revenue: zero(),
        cost: zero(),
        sales: new Set(),
      };
      b.revenue = b.revenue.plus(revenue);
      b.cost = b.cost.plus(cost);
      b.sales.add(saleId);
      map.set(key, b);
    };
    for (const line of lines) {
      const kept = line.quantity.minus(line.returned);
      if (kept.lte(0)) continue;
      const revenue = line.total.minus(line.tax).mul(kept).div(line.quantity);
      const cost = line.cost.mul(kept);
      add(byCustomer, line.sale.customerId ?? '', line.saleId, revenue, cost);
      add(
        byCategory,
        categoryOf.get(line.variantId) ?? 'Sin categoría',
        line.saleId,
        revenue,
        cost,
      );
    }
    const customerRows = this.rows(byCustomer);
    const names = new Map(
      (
        await this.domain.db.customer.findMany({
          where: {
            organizationId: actor.organizationId,
            id: { in: customerRows.map((r) => r.key).filter(Boolean) },
          },
          select: { id: true, name: true },
        })
      ).map((c) => [c.id, c.name]),
    );
    return {
      days,
      customers: customerRows.slice(0, 50).map(({ key, ...r }) => ({
        customerId: key || null,
        name: key ? (names.get(key) ?? 'Cliente') : 'Sin cliente (mostrador)',
        ...r,
      })),
      categories: this.rows(byCategory).map(({ key, ...r }) => ({
        category: key,
        ...r,
      })),
    };
  }

  /**
   * Proyección simple de los próximos 30 días: lo que hay en cajas abiertas, lo que deben los
   * clientes, los gastos fijos que faltan pagar este mes y el promedio de venta diaria.
   */
  async cashProjection(actor: Actor, branchId?: string) {
    await this.domain.authorize(this.domain.db, actor, 'manage', branchId);
    const scope = await this.domain.scope(actor, branchId);
    const db = this.domain.db;
    const thirty = new Date(Date.now() - 30 * DAY);
    const org = actor.organizationId;
    const [open, sales, recurring, receivable] = await Promise.all([
      db.cashSession.findMany({
        where: { ...scope.where, closedAt: null },
        select: { id: true, opening: true },
      }),
      db.sale.aggregate({
        where: { ...scope.where, confirmedAt: { gte: thirty } },
        _sum: { total: true },
      }),
      db.recurringExpense.findMany({
        where: { ...scope.where, archivedAt: null },
        select: { amount: true, dayOfMonth: true, lastMonth: true },
      }),
      db.$queryRaw<Array<{ balance: string | null }>>`
        SELECT SUM(amount)::text AS balance FROM (
          SELECT credit AS amount FROM "Sale"
            WHERE "organizationId"=${org}::uuid AND "confirmedAt" IS NOT NULL
          UNION ALL
          SELECT -r."creditApplied" FROM "SaleReturn" r
            WHERE r."organizationId"=${org}::uuid
          UNION ALL
          SELECT -amount FROM "CustomerPayment" WHERE "organizationId"=${org}::uuid
        ) t`,
    ]);
    let inDrawers = zero();
    for (const session of open) {
      const movements = await db.cashMovement.aggregate({
        where: { organizationId: org, cashSessionId: session.id },
        _sum: { amount: true },
      });
      inDrawers = inDrawers
        .plus(session.opening)
        .plus(movements._sum.amount ?? 0);
    }
    const currentMonth = new Date().toISOString().slice(0, 7);
    const fixedPending = recurring
      .filter((r) => r.lastMonth !== currentMonth)
      .reduce((sum, r) => sum.plus(r.amount), zero());
    const fixedMonthly = recurring.reduce(
      (sum, r) => sum.plus(r.amount),
      zero(),
    );
    const dailySales = new Prisma.Decimal(sales._sum.total ?? 0).div(30);
    const owed = new Prisma.Decimal(receivable[0]?.balance ?? 0);
    return {
      inOpenDrawers: inDrawers.toDecimalPlaces(4),
      receivables: owed.toDecimalPlaces(4),
      fixedExpensesPending: fixedPending.toDecimalPlaces(4),
      fixedExpensesMonthly: fixedMonthly.toDecimalPlaces(4),
      dailySalesAverage: dailySales.toDecimalPlaces(4),
      /** Venta esperada en 30 días si se mantiene el ritmo de los últimos 30. */
      expectedSales30d: dailySales.mul(30).toDecimalPlaces(4),
      /** Ventas esperadas menos gastos fijos del mes; no descuenta compras ni costos de mercadería. */
      expectedAfterFixedExpenses: dailySales
        .mul(30)
        .minus(fixedMonthly)
        .toDecimalPlaces(4),
    };
  }
}

export type ProfitabilityResult = Awaited<
  ReturnType<ProfitabilityService['profitability']>
>;
export type CashProjectionResult = Awaited<
  ReturnType<ProfitabilityService['cashProjection']>
>;
