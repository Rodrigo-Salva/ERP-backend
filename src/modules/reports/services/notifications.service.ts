import { Injectable } from '@nestjs/common';
import { Actor, DomainService } from '../../../common/domain/domain.service';
import { ExpiryService } from '../../inventory/services/expiry.service';

export interface Notice {
  kind:
    | 'LOW_STOCK'
    | 'EXPIRED'
    | 'EXPIRING'
    | 'OVERDUE_DEBT'
    | 'OPEN_CASH'
    | 'BELOW_COST'
    | 'COST_RISE';
  severity: 'info' | 'warning' | 'danger';
  count: number;
  /** Pantalla donde se resuelve. */
  path: string;
}

/** Lo que hoy necesita atención, en un solo lugar. Solo cuenta lo que el usuario puede ver. */
@Injectable()
export class NotificationsService {
  constructor(
    private readonly domain: DomainService,
    private readonly expiry: ExpiryService,
  ) {}

  async notices(actor: Actor): Promise<{ items: Notice[] }> {
    const scope = await this.domain.scope(actor);
    const manager = this.domain.costs(scope.member);
    const org = actor.organizationId;
    const branches = scope.where.branchId.in;
    const { timeZone: tz } =
      await this.domain.db.organization.findUniqueOrThrow({
        where: { id: org },
        select: { timeZone: true },
      });
    const [low, expiring, overdue, open, belowCost, rises] = await Promise.all([
      this.domain.db.$queryRaw<Array<{ n: number }>>`
        SELECT COUNT(DISTINCT b."variantId")::int AS n
        FROM "InventoryBalance" b
        JOIN "ProductVariant" v ON v.id=b."variantId" AND v."organizationId"=b."organizationId"
        JOIN "Product" p ON p.id=v."productId" AND p."organizationId"=v."organizationId"
        WHERE b."organizationId"=${org}::uuid AND b."branchId"=ANY(${branches}::uuid[])
          AND v."archivedAt" IS NULL AND p."archivedAt" IS NULL
          AND p."lowStockThreshold" > 0 AND b.quantity <= p."lowStockThreshold"`,
      manager ? this.expiry.expiring(actor, { days: 7 }) : null,
      manager
        ? this.domain.db.$queryRaw<Array<{ n: number }>>`
        SELECT COUNT(*)::int AS n FROM (
          SELECT c.id,
            COALESCE((SELECT SUM(s.credit) FROM "Sale" s WHERE s."customerId"=c.id
              AND s."confirmedAt" < now() - interval '30 days'), 0) AS old,
            COALESCE((SELECT SUM(p.amount) FROM "CustomerPayment" p WHERE p."customerId"=c.id), 0)
            + COALESCE((SELECT SUM(r."creditApplied") FROM "SaleReturn" r
                JOIN "Sale" s ON s.id=r."saleId" WHERE s."customerId"=c.id), 0) AS paid
          FROM "Customer" c WHERE c."organizationId"=${org}::uuid
        ) t WHERE old > paid`
        : null,
      this.domain.db.$queryRaw<Array<{ n: number }>>`
        SELECT COUNT(*)::int AS n FROM "CashSession" c
        WHERE c."organizationId"=${org}::uuid AND c."branchId"=ANY(${branches}::uuid[])
          AND c."closedAt" IS NULL
          AND c."createdAt" < date_trunc('day', now() AT TIME ZONE ${tz}) AT TIME ZONE ${tz}`,
      manager
        ? this.domain.db.$queryRaw<Array<{ n: number }>>`
        SELECT COUNT(*)::int AS n FROM "ProductVariant" v
        JOIN "Product" p ON p.id=v."productId" AND p."organizationId"=v."organizationId"
        WHERE v."organizationId"=${org}::uuid AND v."archivedAt" IS NULL AND p."archivedAt" IS NULL
          AND v.cost > 0 AND v.price < v.cost`
        : null,
      manager
        ? this.domain.db.$queryRaw<Array<{ n: number }>>`
        SELECT COUNT(DISTINCT "variantId")::int AS n FROM (
          SELECT m."variantId", m."unitCost", m."createdAt",
            LAG(m."unitCost") OVER (PARTITION BY m."variantId" ORDER BY m."createdAt") AS previous
          FROM "InventoryMovement" m
          WHERE m."organizationId"=${org}::uuid AND m.kind='PURCHASE' AND m.delta > 0
        ) t WHERE "createdAt" >= now() - interval '30 days'
          AND previous > 0 AND "unitCost" > previous * 1.10`
        : null,
    ]);
    const expired = expiring?.items.filter((i) => i.expired).length ?? 0;
    const soon = (expiring?.items.length ?? 0) - expired;
    const items: Notice[] = [
      {
        kind: 'LOW_STOCK',
        severity: 'warning',
        count: low[0]?.n ?? 0,
        path: 'inventory',
      },
      {
        kind: 'EXPIRED',
        severity: 'danger',
        count: expired,
        path: 'inventory',
      },
      { kind: 'EXPIRING', severity: 'warning', count: soon, path: 'inventory' },
      {
        kind: 'OVERDUE_DEBT',
        severity: 'warning',
        count: overdue?.[0]?.n ?? 0,
        path: 'customers',
      },
      {
        kind: 'OPEN_CASH',
        severity: 'danger',
        count: open[0]?.n ?? 0,
        path: 'cash',
      },
      {
        kind: 'BELOW_COST',
        severity: 'danger',
        count: belowCost?.[0]?.n ?? 0,
        path: 'products',
      },
      {
        kind: 'COST_RISE',
        severity: 'warning',
        count: rises?.[0]?.n ?? 0,
        path: 'purchases',
      },
    ];
    return { items: items.filter((i) => i.count > 0) };
  }
}
