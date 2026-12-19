import { Injectable } from '@nestjs/common';
import { Actor, DomainService } from '../../../common/domain/domain.service';
import { Prisma } from '../../../generated/prisma/client';

type Money = { month: string; value: string | null };

/**
 * Estado de resultados por mes (ventas, costo, gastos y merma), cuánto vendió cada persona
 * este mes y el avance de hoy contra la meta diaria.
 */
@Injectable()
export class MonthlyResultsService {
  constructor(private readonly domain: DomainService) {}

  async results(actor: Actor, months: number, branchId?: string) {
    await this.domain.authorize(this.domain.db, actor, 'manage', branchId);
    const scope = await this.domain.scope(actor, branchId);
    const branches = scope.where.branchId.in;
    const org = actor.organizationId;
    const { timeZone: tz, dailyGoal } =
      await this.domain.db.organization.findUniqueOrThrow({
        where: { id: org },
        select: { timeZone: true, dailyGoal: true },
      });
    const since = Prisma.sql`(date_trunc('month', now() AT TIME ZONE ${tz}) - make_interval(months => ${months - 1})) AT TIME ZONE ${tz}`;
    const key = (column: string) =>
      Prisma.sql`to_char(${Prisma.raw(column)} AT TIME ZONE ${tz}, 'YYYY-MM')`;
    const query = (rows: Promise<Money[]>) => rows;
    const [sales, refunds, cost, restocked, expenses, shrinkage] =
      await Promise.all([
        query(this.domain.db.$queryRaw<Money[]>`
          SELECT ${key('s."confirmedAt"')} AS month, SUM(s.total - s.tax)::text AS value
          FROM "Sale" s WHERE s."organizationId"=${org}::uuid AND s."branchId"=ANY(${branches}::uuid[])
            AND s."confirmedAt" >= ${since} GROUP BY 1`),
        query(this.domain.db.$queryRaw<Money[]>`
          SELECT ${key('r."createdAt"')} AS month, SUM(r.total - r.tax)::text AS value
          FROM "SaleReturn" r JOIN "Sale" s ON s.id=r."saleId"
          WHERE r."organizationId"=${org}::uuid AND s."branchId"=ANY(${branches}::uuid[])
            AND r."createdAt" >= ${since} GROUP BY 1`),
        query(this.domain.db.$queryRaw<Money[]>`
          SELECT ${key('s."confirmedAt"')} AS month, SUM(l.cost * l.quantity)::text AS value
          FROM "SaleLine" l JOIN "Sale" s ON s.id=l."saleId"
          WHERE s."organizationId"=${org}::uuid AND s."branchId"=ANY(${branches}::uuid[])
            AND s."confirmedAt" >= ${since} GROUP BY 1`),
        query(this.domain.db.$queryRaw<Money[]>`
          SELECT ${key('r."createdAt"')} AS month,
            SUM((x->>'unitCost')::numeric * (x->>'quantity')::numeric)::text AS value
          FROM "SaleReturn" r JOIN "Sale" s ON s.id=r."saleId",
            LATERAL jsonb_array_elements(r.lines) x
          WHERE r."organizationId"=${org}::uuid AND s."branchId"=ANY(${branches}::uuid[])
            AND r."createdAt" >= ${since} AND (x->>'restock')::boolean GROUP BY 1`),
        query(this.domain.db.$queryRaw<Money[]>`
          SELECT ${key('e."occurredAt"')} AS month, SUM(e.amount)::text AS value
          FROM "Expense" e WHERE e."organizationId"=${org}::uuid AND e."branchId"=ANY(${branches}::uuid[])
            AND e."occurredAt" >= ${since} GROUP BY 1`),
        query(this.domain.db.$queryRaw<Money[]>`
          SELECT ${key('m."createdAt"')} AS month, SUM(-m."valueDelta")::text AS value
          FROM "InventoryMovement" m WHERE m."organizationId"=${org}::uuid
            AND m."branchId"=ANY(${branches}::uuid[]) AND m.kind='ADJUSTMENT' AND m.delta < 0
            AND m."createdAt" >= ${since} GROUP BY 1`),
      ]);
    const by = (rows: Money[]) =>
      new Map(rows.map((r) => [r.month, new Prisma.Decimal(r.value ?? 0)]));
    const maps = {
      sales: by(sales),
      refunds: by(refunds),
      cost: by(cost),
      restocked: by(restocked),
      expenses: by(expenses),
      shrinkage: by(shrinkage),
    };
    const zero = new Prisma.Decimal(0);
    const [year, month] = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
    })
      .format(new Date())
      .slice(0, 7)
      .split('-')
      .map(Number) as [number, number];
    const keys: string[] = [];
    for (let i = months - 1; i >= 0; i--)
      keys.push(
        new Date(Date.UTC(year, month - 1 - i, 1)).toISOString().slice(0, 7),
      );
    const unique = [...new Set(keys)];
    const rows = unique.map((month) => {
      const get = (name: keyof typeof maps) => maps[name].get(month) ?? zero;
      const revenue = get('sales').minus(get('refunds'));
      const costOfSales = get('cost').minus(get('restocked'));
      const grossProfit = revenue.minus(costOfSales);
      const netProfit = grossProfit
        .minus(get('expenses'))
        .minus(get('shrinkage'));
      return {
        month,
        revenue,
        cost: costOfSales,
        grossProfit,
        expenses: get('expenses'),
        shrinkage: get('shrinkage'),
        netProfit,
      };
    });

    const monthStart = Prisma.sql`date_trunc('month', now() AT TIME ZONE ${tz}) AT TIME ZONE ${tz}`;
    const dayStart = Prisma.sql`date_trunc('day', now() AT TIME ZONE ${tz}) AT TIME ZONE ${tz}`;
    const [staff, today, reasons, shifts] = await Promise.all([
      this.domain.db.$queryRaw<
        Array<{ id: string; name: string; sales: number; total: string }>
      >`
        SELECT u.id, u.name, COUNT(*)::int AS sales, SUM(s.total)::text AS total
        FROM "Sale" s JOIN "User" u ON u.id=s."actorId"
        WHERE s."organizationId"=${org}::uuid AND s."branchId"=ANY(${branches}::uuid[])
          AND s."confirmedAt" >= ${monthStart}
        GROUP BY u.id, u.name ORDER BY SUM(s.total) DESC LIMIT 20`,
      this.domain.db.$queryRaw<Array<{ total: string | null }>>`
        SELECT SUM(s.total)::text AS total FROM "Sale" s
        WHERE s."organizationId"=${org}::uuid AND s."branchId"=ANY(${branches}::uuid[])
          AND s."confirmedAt" >= ${dayStart}`,
      this.domain.db.$queryRaw<
        Array<{ reason: string; units: string; value: string }>
      >`
        SELECT m.reason, SUM(-m.delta)::text AS units, SUM(-m."valueDelta")::text AS value
        FROM "InventoryMovement" m WHERE m."organizationId"=${org}::uuid
          AND m."branchId"=ANY(${branches}::uuid[]) AND m.kind='ADJUSTMENT' AND m.delta < 0
          AND m."createdAt" >= ${since}
        GROUP BY m.reason ORDER BY SUM(-m."valueDelta") DESC LIMIT 10`,
      this.domain.db.$queryRaw<
        Array<{
          id: string;
          name: string;
          sessions: number;
          hours: string;
          difference: string;
          shortages: number;
        }>
      >`
        SELECT u.id, u.name, COUNT(*)::int AS sessions,
          COALESCE(ROUND(SUM(EXTRACT(EPOCH FROM (c."closedAt" - c."createdAt")) / 3600)::numeric, 1), 0)::text AS hours,
          COALESCE(SUM(c.difference), 0)::text AS difference,
          COUNT(*) FILTER (WHERE c.difference < 0)::int AS shortages
        FROM "CashSession" c JOIN "User" u ON u.id=c."actorId"
        WHERE c."organizationId"=${org}::uuid AND c."branchId"=ANY(${branches}::uuid[])
          AND c."createdAt" >= ${monthStart}
        GROUP BY u.id, u.name ORDER BY SUM(c.difference) ASC NULLS LAST LIMIT 20`,
    ]);
    return {
      timeZone: tz,
      months: rows,
      staff,
      /** Turnos de caja del mes por persona: horas, diferencias y veces que faltó dinero. */
      shifts,
      shrinkageReasons: reasons,
      goal: {
        daily: dailyGoal,
        today: new Prisma.Decimal(today[0]?.total ?? 0),
      },
    };
  }
}
