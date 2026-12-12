import { Injectable } from '@nestjs/common';
import { Actor, DomainService } from '../../../common/domain/domain.service';
import { Prisma } from '../../../generated/prisma/client';

const DAY = 24 * 60 * 60 * 1000;
const zero = () => new Prisma.Decimal(0);

/** Cuándo se vende más y qué pocos productos sostienen el negocio. */
@Injectable()
export class SalesInsightsService {
  constructor(private readonly domain: DomainService) {}

  async insights(actor: Actor, days: number, branchId?: string) {
    await this.domain.authorize(this.domain.db, actor, 'manage', branchId);
    const scope = await this.domain.scope(actor, branchId);
    const branches = scope.where.branchId.in;
    const { timeZone } = await this.domain.db.organization.findUniqueOrThrow({
      where: { id: actor.organizationId },
      select: { timeZone: true },
    });
    const since = new Date(Date.now() - days * DAY);

    const slots = (column: 'HOUR' | 'ISODOW') =>
      this.domain.db.$queryRaw<
        Array<{ slot: number; sales: number; total: string }>
      >`
        SELECT EXTRACT(${Prisma.raw(column)} FROM s."confirmedAt" AT TIME ZONE ${timeZone})::int AS slot,
          COUNT(*)::int AS sales, SUM(s.total)::text AS total
        FROM "Sale" s
        WHERE s."organizationId" = ${actor.organizationId}::uuid
          AND s."branchId" = ANY(${branches}::uuid[])
          AND s."confirmedAt" >= ${since}
        GROUP BY slot ORDER BY slot`;
    const [hours, weekdays, lines] = await Promise.all([
      slots('HOUR'),
      slots('ISODOW'),
      this.domain.db.saleLine.findMany({
        where: {
          sale: { ...scope.where, confirmedAt: { gte: since } },
        },
        select: {
          variantId: true,
          quantity: true,
          returned: true,
          total: true,
          tax: true,
        },
      }),
    ]);

    // Ingreso sin impuestos y solo por lo que no se devolvió.
    const revenue = new Map<string, Prisma.Decimal>();
    for (const line of lines) {
      const kept = line.quantity.minus(line.returned);
      if (kept.lte(0)) continue;
      const part = line.total.minus(line.tax).mul(kept).div(line.quantity);
      revenue.set(
        line.variantId,
        (revenue.get(line.variantId) ?? zero()).plus(part),
      );
    }
    const ranked = [...revenue].sort(([, a], [, b]) => b.cmp(a));
    const all = ranked.reduce((sum, [, value]) => sum.plus(value), zero());
    let running = zero();
    const classified = ranked.map(([variantId, value]) => {
      // La clase la decide lo acumulado ANTES de este producto: el primero siempre es A.
      const before = all.gt(0) ? running.div(all).mul(100) : zero();
      running = running.plus(value);
      return {
        variantId,
        revenue: value.toDecimalPlaces(4),
        share: all.gt(0) ? value.div(all).mul(100).toDecimalPlaces(1) : zero(),
        class: before.lt(80) ? 'A' : before.lt(95) ? 'B' : 'C',
      };
    });
    const shown = classified.slice(0, 100);
    const labels = await this.domain.variantLabels(
      this.domain.db,
      actor.organizationId,
      shown.map((p) => p.variantId),
    );
    const summary = (cls: string) => {
      const rows = classified.filter((p) => p.class === cls);
      return {
        products: rows.length,
        share: rows
          .reduce((sum, p) => sum.plus(p.share), zero())
          .toDecimalPlaces(1),
      };
    };
    return {
      days,
      timeZone,
      /** Ventas por hora del día (0 a 23). */
      hours: hours.map((h) => ({
        hour: h.slot,
        sales: h.sales,
        total: h.total,
      })),
      /** Ventas por día de la semana (1 = lunes … 7 = domingo). */
      weekdays: weekdays.map((d) => ({
        day: d.slot,
        sales: d.sales,
        total: d.total,
      })),
      classes: { A: summary('A'), B: summary('B'), C: summary('C') },
      products: shown.map((p) => ({
        ...p,
        sku: labels.get(p.variantId)?.sku ?? '',
        name: labels.get(p.variantId)?.name ?? '',
      })),
    };
  }
}
