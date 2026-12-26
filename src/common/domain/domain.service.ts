import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { verify } from 'argon2';
import { createHash } from 'node:crypto';
import { PrismaService } from '../../database/prisma.service';
import { Prisma, Membership } from '../../generated/prisma/client';
import { OrganizationAccessService } from '../../modules/organizations/services/organization-access.service';
import { json, PageInput } from './input';
import { dayBounds } from './time';

export interface Actor {
  organizationId: string;
  userId: string;
  requestId: string;
}
export const requestActor = (
  req: { auth: { userId: string }; requestId: string },
  organizationId: string,
): Actor => ({
  organizationId,
  userId: req.auth.userId,
  requestId: req.requestId,
});
export type AccessMode = 'read' | 'manage' | 'sell' | 'admin';
export const PERMISSIONS = [
  'inventory.adjust',
  'inventory.negative',
  'sales.discount',
  'sales.return',
  'sales.cancel',
  'cash.adjust',
] as const;
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object')
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`)
      .join(',')}}`;
  return JSON.stringify(value) ?? 'null';
}

@Injectable()
export class DomainService {
  constructor(
    readonly db: PrismaService,
    private readonly access: OrganizationAccessService,
  ) {}
  allowed(member: Membership, permission: string): boolean {
    return (
      ['OWNER', 'ADMIN'].includes(member.role) ||
      member.permissions.includes(permission)
    );
  }
  costs(member: Membership): boolean {
    return ['OWNER', 'ADMIN', 'MANAGER'].includes(member.role);
  }
  async authorize(
    tx: Prisma.TransactionClient,
    actor: Actor,
    mode: AccessMode = 'read',
    branchId?: string,
    permission?: string,
  ) {
    const member = await this.access.membership(
      actor.userId,
      actor.organizationId,
      tx,
    );
    const roles = {
      read: ['OWNER', 'ADMIN', 'MANAGER', 'CASHIER', 'VIEWER'],
      manage: ['OWNER', 'ADMIN', 'MANAGER'],
      sell: ['OWNER', 'ADMIN', 'MANAGER', 'CASHIER'],
      admin: ['OWNER', 'ADMIN'],
    };
    if (
      !roles[mode].includes(member.role) ||
      (permission && !this.allowed(member, permission))
    )
      throw new ForbiddenException('Permiso insuficiente');
    if (branchId) {
      const branch = await tx.branch.findFirst({
        where: {
          id: branchId,
          organizationId: actor.organizationId,
          ...(member.allBranches
            ? {}
            : { accessGrants: { some: { membershipId: member.id } } }),
        },
      });
      if (!branch) throw new NotFoundException('Sucursal no encontrada');
    }
    return member;
  }
  /**
   * Convierte `fromDay`/`toDay` (días completos) en `from`/`to` usando la zona horaria de
   * la sucursal consultada o, si no hay, la de la organización; así un mismo día significa
   * lo mismo sin importar el equipo o la zona del navegador.
   */
  async days<T extends PageInput>(actor: Actor, q: T): Promise<T> {
    if (!q.fromDay && !q.toDay) return q;
    const branch = q.branchId
      ? await this.db.branch.findFirst({
          where: { id: q.branchId, organizationId: actor.organizationId },
          select: { timeZone: true },
        })
      : null;
    const timeZone =
      branch?.timeZone ??
      (
        await this.db.organization.findUniqueOrThrow({
          where: { id: actor.organizationId },
          select: { timeZone: true },
        })
      ).timeZone;
    return { ...q, ...dayBounds(timeZone, q.fromDay, q.toDay) };
  }
  async scope(actor: Actor, branchId?: string) {
    const member = await this.authorize(this.db, actor, 'read', branchId);
    const branches = await this.db.branch.findMany({
      where: {
        organizationId: actor.organizationId,
        ...(branchId ? { id: branchId } : {}),
        ...(member.allBranches
          ? {}
          : { accessGrants: { some: { membershipId: member.id } } }),
      },
      select: { id: true },
    });
    return {
      member,
      where: {
        organizationId: actor.organizationId,
        branchId: { in: branches.map((b) => b.id) },
      },
    };
  }
  /**
   * Un encargado aprueba con su PIN lo que el cajero no puede hacer solo. Devuelve quién
   * aprobó. Los intentos fallidos quedan auditados (sin el PIN) y tras 5 en 15 minutos se
   * bloquea al usuario un rato.
   */
  async approve(actor: Actor, pin: string): Promise<string> {
    const since = new Date(Date.now() - 15 * 60_000);
    const failed = await this.db.auditEvent.count({
      where: {
        organizationId: actor.organizationId,
        actorId: actor.userId,
        action: 'approval.denied',
        createdAt: { gte: since },
      },
    });
    if (failed >= 5)
      throw new HttpException(
        'Demasiados intentos con un PIN incorrecto. Espera unos minutos.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    const approvers = await this.db.membership.findMany({
      where: {
        organizationId: actor.organizationId,
        revokedAt: null,
        role: { in: ['OWNER', 'ADMIN', 'MANAGER'] },
        approvalPinHash: { not: null },
      },
      select: { userId: true, approvalPinHash: true },
    });
    for (const approver of approvers)
      if (await verify(approver.approvalPinHash!, pin)) return approver.userId;
    await this.audit(this.db, actor, 'approval.denied', actor.userId);
    throw new ForbiddenException('PIN de encargado incorrecto');
  }
  async run<T>(
    actor: Actor,
    mode: AccessMode,
    operation: string,
    body: unknown,
    action: (tx: Prisma.TransactionClient, member: Membership) => Promise<T>,
    options: {
      branchId?: string;
      permission?: string;
      /** Si falta el permiso, un encargado puede aprobar con su PIN (`approvalPin`). */
      approvable?: boolean;
      approvalPin?: string;
      key?: string;
      idempotent?: boolean;
      /** Solo para cargas masivas; el resto usa transacciones cortas. */
      timeout?: number;
    } = {},
  ): Promise<T> {
    if (
      options.idempotent &&
      (!options.key || !/^[A-Za-z0-9._:-]{8,100}$/.test(options.key))
    )
      throw new BadRequestException(
        'Envía Idempotency-Key de 8 a 100 caracteres',
      );
    // El PIN nunca entra en la huella de idempotencia: un PIN corto se adivinaría desde ella.
    const plain =
      body && typeof body === 'object' && !Array.isArray(body)
        ? (body as Record<string, unknown>)
        : null;
    const fingerprint = createHash('sha256')
      .update(
        canonical(
          plain && 'approvalPin' in plain
            ? Object.fromEntries(
                Object.entries(plain).filter(([k]) => k !== 'approvalPin'),
              )
            : body,
        ),
      )
      .digest('hex');
    const approverId = options.approvalPin
      ? await this.approve(actor, options.approvalPin)
      : null;
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        return await this.db.$transaction(
          async (tx) => {
            const member = await this.authorize(
              tx,
              actor,
              mode,
              options.branchId,
              options.approvable ? undefined : options.permission,
            );
            if (options.approvable && options.permission) {
              if (approverId)
                await this.audit(tx, actor, 'approval.granted', actor.userId, {
                  permission: options.permission,
                  operation,
                  approverId,
                });
              else if (!this.allowed(member, options.permission))
                throw new ForbiddenException({
                  code: 'APPROVAL_REQUIRED',
                  message: 'Esto lo debe autorizar un encargado con su PIN',
                });
            }
            if (options.idempotent) {
              const previous = await tx.idempotencyRecord.findUnique({
                where: {
                  organizationId_operation_key: {
                    organizationId: actor.organizationId,
                    operation,
                    key: options.key!,
                  },
                },
              });
              if (previous) {
                if (
                  previous.actorId !== actor.userId ||
                  previous.fingerprint !== fingerprint
                )
                  throw new ConflictException(
                    'Clave de idempotencia utilizada con otros datos o usuario',
                  );
                if (this.costs(member)) return previous.response as T;
                const redact = (value: Prisma.JsonValue): Prisma.JsonValue => {
                  if (Array.isArray(value)) return value.map(redact);
                  if (value && typeof value === 'object')
                    return Object.fromEntries(
                      Object.entries(value)
                        .filter(
                          ([key]) =>
                            ![
                              'cost',
                              'unitCost',
                              'valueDelta',
                              'value',
                            ].includes(key),
                        )
                        .map(([key, nested]) => [key, redact(nested ?? null)]),
                    );
                  return value;
                };
                return redact(previous.response) as T;
              }
            }
            const result = await action(tx, member);
            if (options.idempotent)
              await tx.idempotencyRecord.create({
                data: {
                  organizationId: actor.organizationId,
                  actorId: actor.userId,
                  operation,
                  key: options.key!,
                  fingerprint,
                  response: json<Prisma.InputJsonValue>(result),
                },
              });
            return result;
          },
          {
            isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
            timeout: options.timeout ?? 15000,
          },
        );
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError) {
          if (
            (error.code === 'P2034' ||
              (options.idempotent && error.code === 'P2002')) &&
            attempt < 3
          )
            continue;
          if (['P2034', 'P2002'].includes(error.code))
            throw new ConflictException(
              'Operación duplicada o conflicto concurrente',
            );
          if (error.code === 'P2003')
            throw new BadRequestException(
              'Referencia inválida o registro en uso',
            );
          if (error.code === 'P2025')
            throw new NotFoundException('Registro no encontrado');
        }
        throw error;
      }
    }
    throw new ConflictException('No se pudo completar la operación');
  }
  audit(
    tx: Prisma.TransactionClient,
    actor: Actor,
    action: string,
    resourceId: string,
    changes?: unknown,
  ) {
    return tx.auditEvent.create({
      data: {
        organizationId: actor.organizationId,
        actorId: actor.userId,
        requestId: actor.requestId,
        action,
        resourceType: action.split('.')[0]!,
        resourceId,
        ...(changes ? { changes: json<Prisma.InputJsonValue>(changes) } : {}),
      },
    });
  }
  async warehouse(tx: Prisma.TransactionClient, actor: Actor, id: string) {
    const warehouse = await tx.warehouse.findFirst({
      where: {
        id,
        organizationId: actor.organizationId,
        archivedAt: null,
        branch: { archivedAt: null },
      },
    });
    if (!warehouse) throw new NotFoundException('Almacén no encontrado');
    await this.authorize(tx, actor, 'read', warehouse.branchId);
    return warehouse;
  }
  async variant(
    tx: Prisma.TransactionClient,
    organizationId: string,
    id: string,
    active = true,
  ) {
    const variant = await tx.productVariant.findFirst({
      where: {
        organizationId,
        id,
        ...(active ? { archivedAt: null, product: { archivedAt: null } } : {}),
      },
      include: { product: { include: { unit: true } } },
    });
    if (!variant) throw new NotFoundException('Artículo no encontrado');
    return variant;
  }
  /** Etiquetas legibles (SKU y nombre) de varias variantes en una sola consulta. */
  async variantLabels(
    db: Prisma.TransactionClient,
    organizationId: string,
    ids: string[],
  ): Promise<Map<string, { sku: string; name: string }>> {
    const unique = [...new Set(ids)];
    if (!unique.length) return new Map();
    const rows = await db.productVariant.findMany({
      where: { organizationId, id: { in: unique } },
      select: {
        id: true,
        sku: true,
        name: true,
        isDefault: true,
        product: { select: { name: true } },
      },
    });
    return new Map(
      rows.map((v) => [
        v.id,
        {
          sku: v.sku,
          name: v.isDefault ? v.product.name : `${v.product.name} - ${v.name}`,
        },
      ]),
    );
  }
  /** Nombres de almacenes en una sola consulta. */
  async warehouseNames(
    db: Prisma.TransactionClient,
    organizationId: string,
    ids: string[],
  ): Promise<Map<string, string>> {
    const unique = [...new Set(ids)];
    if (!unique.length) return new Map();
    const rows = await db.warehouse.findMany({
      where: { organizationId, id: { in: unique } },
      select: { id: true, name: true },
    });
    return new Map(rows.map((w) => [w.id, w.name]));
  }
  /** Deuda de un cliente: lo fiado menos lo devuelto contra la deuda y los abonos. */
  async customerBalance(
    tx: Prisma.TransactionClient,
    organizationId: string,
    customerId: string,
  ): Promise<Prisma.Decimal> {
    const [sold, returned, paid] = await Promise.all([
      tx.sale.aggregate({
        where: { organizationId, customerId, confirmedAt: { not: null } },
        _sum: { credit: true },
      }),
      tx.saleReturn.aggregate({
        where: { organizationId, sale: { customerId } },
        _sum: { creditApplied: true },
      }),
      tx.customerPayment.aggregate({
        where: { organizationId, customerId },
        _sum: { amount: true },
      }),
    ]);
    return new Prisma.Decimal(sold._sum.credit ?? 0)
      .minus(returned._sum.creditApplied ?? 0)
      .minus(paid._sum.amount ?? 0);
  }
  /**
   * Saldo a favor de un cliente: el porcentaje de la tienda sobre lo que compró (sin lo
   * devuelto) menos lo que ya pagó con puntos. Se calcula con las ventas, sin libro aparte.
   */
  async customerRewards(
    tx: Prisma.TransactionClient,
    organizationId: string,
    customerId: string,
  ) {
    const org = await tx.organization.findUniqueOrThrow({
      where: { id: organizationId },
      select: {
        loyaltyRate: true,
        loyaltyTiers: true,
        moneyPrecision: true,
      },
    });
    const [sold, returned, used] = await Promise.all([
      tx.sale.aggregate({
        where: { organizationId, customerId, confirmedAt: { not: null } },
        _sum: { total: true },
      }),
      tx.saleReturn.aggregate({
        where: { organizationId, sale: { customerId } },
        _sum: { total: true },
      }),
      tx.payment.aggregate({
        where: {
          organizationId,
          method: { code: 'REWARDS' },
          // Una venta anulada devolvió todo, también lo pagado con puntos.
          sale: { customerId, status: { not: 'CANCELLED' } },
        },
        _sum: { amount: true },
      }),
    ]);
    const spent = new Prisma.Decimal(sold._sum.total ?? 0).minus(
      returned._sum.total ?? 0,
    );
    // Niveles: el más alto cuyo gasto mínimo ya se alcanzó paga su propia tasa.
    const tiers = (
      (org.loyaltyTiers as Array<{
        name: string;
        minSpent: string;
        rate: string;
      }>) ?? []
    )
      .map((t) => ({
        name: t.name,
        minSpent: new Prisma.Decimal(t.minSpent),
        rate: new Prisma.Decimal(t.rate),
      }))
      .sort((a, b) => a.minSpent.comparedTo(b.minSpent));
    const reached = tiers.filter((t) => spent.gte(t.minSpent)).at(-1) ?? null;
    const next = tiers.find((t) => spent.lt(t.minSpent)) ?? null;
    const rate = reached ? reached.rate : org.loyaltyRate;
    const earned = spent
      .mul(rate)
      .div(100)
      .toDecimalPlaces(org.moneyPrecision, Prisma.Decimal.ROUND_DOWN);
    const redeemed = new Prisma.Decimal(used._sum.amount ?? 0);
    return {
      rate,
      tier: reached
        ? { name: reached.name, rate: reached.rate, minSpent: reached.minSpent }
        : null,
      nextTier: next
        ? {
            name: next.name,
            rate: next.rate,
            minSpent: next.minSpent,
            missing: next.minSpent.minus(spent),
          }
        : null,
      earned,
      redeemed,
      balance: Prisma.Decimal.max(earned.minus(redeemed), 0),
    };
  }
  quantity(value: string, precision: number): Prisma.Decimal {
    const quantity = new Prisma.Decimal(value);
    if (quantity.lte(0) || quantity.decimalPlaces() > precision)
      throw new BadRequestException('Cantidad incompatible con la unidad');
    return quantity;
  }
  money(value: string | Prisma.Decimal, precision: number): Prisma.Decimal {
    const amount = new Prisma.Decimal(value);
    if (amount.lt(0) || amount.decimalPlaces() > precision)
      throw new BadRequestException(
        'Importe incompatible con la precisión monetaria',
      );
    return amount;
  }
}
