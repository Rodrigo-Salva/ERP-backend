import { Injectable } from '@nestjs/common';
import { Actor, DomainService } from '../../../common/domain/domain.service';
import { Prisma } from '../../../generated/prisma/client';

const DAY = 24 * 60 * 60 * 1000;
const zero = () => new Prisma.Decimal(0);

/** Qué productos dejan ganancia y cuáles tienen dinero parado sin venderse. */
@Injectable()
export class ProductInsightsService {
  constructor(private readonly domain: DomainService) {}

  async insights(actor: Actor, days: number, branchId?: string) {
    // Muestra costos: solo roles de gestión.
    await this.domain.authorize(this.domain.db, actor, 'manage', branchId);
    const scope = await this.domain.scope(actor, branchId);
    const since = new Date(Date.now() - days * DAY);
    const [lines, balances] = await Promise.all([
      this.domain.db.saleLine.findMany({
        where: { sale: { ...scope.where, confirmedAt: { gte: since } } },
        select: {
          variantId: true,
          quantity: true,
          returned: true,
          factor: true,
          total: true,
          tax: true,
          cost: true,
        },
      }),
      this.domain.db.inventoryBalance.findMany({
        where: { ...scope.where, quantity: { gt: 0 } },
        select: { variantId: true, quantity: true, value: true },
      }),
    ]);

    const sold = new Map<
      string,
      { units: Prisma.Decimal; revenue: Prisma.Decimal; cost: Prisma.Decimal }
    >();
    for (const line of lines) {
      const kept = line.quantity.minus(line.returned);
      if (kept.lte(0)) continue;
      const entry = sold.get(line.variantId) ?? {
        units: zero(),
        revenue: zero(),
        cost: zero(),
      };
      sold.set(line.variantId, {
        units: entry.units.plus(kept.mul(line.factor)),
        // Sin impuestos y solo por la parte que no se devolvió.
        revenue: entry.revenue.plus(
          line.total.minus(line.tax).mul(kept).div(line.quantity),
        ),
        cost: entry.cost.plus(line.cost.mul(kept)),
      });
    }

    const stock = new Map<
      string,
      { quantity: Prisma.Decimal; value: Prisma.Decimal }
    >();
    for (const b of balances) {
      const entry = stock.get(b.variantId) ?? {
        quantity: zero(),
        value: zero(),
      };
      stock.set(b.variantId, {
        quantity: entry.quantity.plus(b.quantity),
        value: entry.value.plus(b.value),
      });
    }
    // Un producto recién creado todavía no tuvo tiempo de venderse.
    const stale = await this.domain.db.productVariant.findMany({
      where: {
        organizationId: actor.organizationId,
        id: { in: [...stock.keys()].filter((id) => !sold.has(id)) },
        createdAt: { lt: since },
        archivedAt: null,
      },
      select: { id: true },
    });

    const products = [...sold].map(([variantId, s]) => {
      const profit = s.revenue.minus(s.cost);
      return {
        variantId,
        units: s.units,
        revenue: s.revenue.toDecimalPlaces(4),
        profit: profit.toDecimalPlaces(4),
        /** Porcentaje del precio que queda como ganancia. */
        margin: s.revenue.gt(0)
          ? profit.div(s.revenue).mul(100).toDecimalPlaces(1)
          : zero(),
      };
    });
    const best = [...products]
      .sort((a, b) => b.profit.cmp(a.profit))
      .slice(0, 10);
    const weakest = [...products]
      .sort((a, b) => a.margin.cmp(b.margin))
      .slice(0, 10);
    const idle = stale
      .map((v) => ({ variantId: v.id, ...stock.get(v.id)! }))
      .sort((a, b) => b.value.cmp(a.value));

    const shown = [...best, ...weakest, ...idle.slice(0, 50)];
    const labels = await this.domain.variantLabels(
      this.domain.db,
      actor.organizationId,
      shown.map((p) => p.variantId),
    );
    const named = <T extends { variantId: string }>(item: T) => ({
      ...item,
      sku: labels.get(item.variantId)?.sku ?? '',
      name: labels.get(item.variantId)?.name ?? '',
    });
    return {
      days,
      best: best.map(named),
      weakest: weakest.map(named),
      idle: idle.slice(0, 50).map(named),
      idleCount: idle.length,
      idleValue: idle
        .reduce((total, i) => total.plus(i.value), zero())
        .toDecimalPlaces(4),
    };
  }
}
