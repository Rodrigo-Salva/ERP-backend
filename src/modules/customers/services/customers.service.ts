import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '../../../generated/prisma/client';
import { CashService } from '../../cash/services/cash.service';
import { Actor, DomainService } from '../../../common/domain/domain.service';
import { PageInput, paging } from '../../../common/domain/input';
import {
  CustomerImportInput,
  CustomerInput,
  CustomerPatch,
  CustomerPaymentInput,
  VoidPaymentInput,
} from '../dto/customers.input';

@Injectable()
export class CustomersService {
  constructor(
    private readonly domain: DomainService,
    private readonly cash: CashService,
  ) {}

  private async find(actor: Actor, id: string) {
    const customer = await this.domain.db.customer.findFirst({
      where: { id, organizationId: actor.organizationId },
    });
    if (!customer) throw new NotFoundException('Cliente no encontrado');
    return customer;
  }

  /** Deuda actual y últimos movimientos de la cuenta del cliente. */
  async account(actor: Actor, id: string) {
    await this.domain.authorize(this.domain.db, actor, 'sell');
    const customer = await this.find(actor, id);
    const { organizationId } = actor;
    const [balance, sales, returns, payments] = await Promise.all([
      this.domain.customerBalance(this.domain.db, organizationId, id),
      this.domain.db.sale.findMany({
        where: { organizationId, customerId: id, credit: { gt: 0 } },
        orderBy: { confirmedAt: 'desc' },
        take: 50,
      }),
      this.domain.db.saleReturn.findMany({
        where: {
          organizationId,
          sale: { customerId: id },
          creditApplied: { gt: 0 },
        },
        include: { sale: { select: { folio: true } } },
        orderBy: { createdAt: 'desc' },
        take: 50,
      }),
      this.domain.db.customerPayment.findMany({
        where: { organizationId, customerId: id },
        orderBy: { createdAt: 'desc' },
        take: 50,
      }),
    ]);
    const entries = [
      ...sales.map((s) => ({
        id: s.id,
        kind: 'SALE',
        at: s.confirmedAt!,
        detail: s.folio ?? '',
        amount: s.credit,
      })),
      ...returns.map((r) => ({
        id: r.id,
        kind: 'RETURN',
        at: r.createdAt,
        detail: r.sale.folio ?? '',
        amount: r.creditApplied.negated(),
      })),
      ...payments.map((p) => ({
        id: p.id,
        kind: p.voidsId ? 'VOID' : 'PAYMENT',
        at: p.createdAt,
        detail: p.voidsId ? (p.reason ?? '') : p.methodName,
        amount: p.amount.negated(),
        ...(p.voidsId
          ? {}
          : { voided: payments.some((v) => v.voidsId === p.id) }),
      })),
    ].sort((a, b) => b.at.getTime() - a.at.getTime());
    return { balance, creditLimit: customer.creditLimit, entries };
  }

  /**
   * Cuentas por cobrar con su antigüedad. Los abonos y devoluciones saldan primero la deuda
   * más vieja; lo que queda pendiente se clasifica por los días desde la venta.
   */
  async receivables(actor: Actor) {
    await this.domain.authorize(this.domain.db, actor, 'manage');
    const org = actor.organizationId;
    const [charges, reductions] = await Promise.all([
      this.domain.db.$queryRaw<
        Array<{ id: string; amount: string; at: Date }>
      >`SELECT "customerId" AS id, credit::text AS amount, "confirmedAt" AS at FROM "Sale"
          WHERE "organizationId"=${org}::uuid AND "confirmedAt" IS NOT NULL AND credit > 0
            AND "customerId" IS NOT NULL ORDER BY "confirmedAt"`,
      this.domain.db.$queryRaw<Array<{ id: string; amount: string }>>`
        SELECT id, SUM(amount)::text AS amount FROM (
          SELECT s."customerId" AS id, r."creditApplied" AS amount FROM "SaleReturn" r
            JOIN "Sale" s ON s.id=r."saleId" WHERE r."organizationId"=${org}::uuid
          UNION ALL
          SELECT "customerId", amount FROM "CustomerPayment" WHERE "organizationId"=${org}::uuid
        ) t WHERE id IS NOT NULL GROUP BY id`,
    ]);
    const paid = new Map(
      reductions.map((r) => [r.id, new Prisma.Decimal(r.amount)]),
    );
    const now = Date.now();
    const rows = new Map<
      string,
      {
        customerId: string;
        balance: Prisma.Decimal;
        current: Prisma.Decimal;
        d31: Prisma.Decimal;
        d61: Prisma.Decimal;
        d90: Prisma.Decimal;
        oldestDays: number;
      }
    >();
    for (const charge of charges) {
      let amount = new Prisma.Decimal(charge.amount);
      const available = paid.get(charge.id) ?? new Prisma.Decimal(0);
      const used = Prisma.Decimal.min(available, amount);
      paid.set(charge.id, available.minus(used));
      amount = amount.minus(used);
      if (amount.lte(0)) continue;
      const days = Math.floor((now - charge.at.getTime()) / 86_400_000);
      const row = rows.get(charge.id) ?? {
        customerId: charge.id,
        balance: new Prisma.Decimal(0),
        current: new Prisma.Decimal(0),
        d31: new Prisma.Decimal(0),
        d61: new Prisma.Decimal(0),
        d90: new Prisma.Decimal(0),
        oldestDays: 0,
      };
      row.balance = row.balance.plus(amount);
      const bucket =
        days <= 30
          ? 'current'
          : days <= 60
            ? 'd31'
            : days <= 90
              ? 'd61'
              : 'd90';
      row[bucket] = row[bucket].plus(amount);
      row.oldestDays = Math.max(row.oldestDays, days);
      rows.set(charge.id, row);
    }
    const names = await this.domain.db.customer.findMany({
      where: { organizationId: org, id: { in: [...rows.keys()] } },
      select: { id: true, name: true, phone: true },
    });
    const items = [...rows.values()]
      .map((row) => ({
        ...row,
        name: names.find((n) => n.id === row.customerId)?.name ?? '',
        phone: names.find((n) => n.id === row.customerId)?.phone ?? null,
      }))
      .sort((a, b) => b.oldestDays - a.oldestDays);
    const sum = (key: 'balance' | 'current' | 'd31' | 'd61' | 'd90') =>
      items.reduce((t, i) => t.plus(i[key]), new Prisma.Decimal(0));
    return {
      totals: {
        balance: sum('balance'),
        current: sum('current'),
        d31: sum('d31'),
        d61: sum('d61'),
        d90: sum('d90'),
      },
      items,
    };
  }

  /** Qué compra el cliente y cuánto saldo de puntos tiene. */
  async profile(actor: Actor, id: string) {
    await this.domain.authorize(this.domain.db, actor, 'sell');
    await this.find(actor, id);
    const { organizationId } = actor;
    const where = {
      organizationId,
      customerId: id,
      confirmedAt: { not: null },
    };
    const [sales, last, top, rewards] = await Promise.all([
      this.domain.db.sale.aggregate({
        where,
        _count: true,
        _sum: { total: true },
        _min: { confirmedAt: true },
        _max: { confirmedAt: true },
      }),
      this.domain.db.sale.findMany({
        where,
        orderBy: { confirmedAt: 'desc' },
        take: 5,
        select: { id: true, folio: true, confirmedAt: true, total: true },
      }),
      this.domain.db.saleLine.groupBy({
        by: ['variantId', 'name'],
        where: { sale: where },
        _sum: { quantity: true },
        orderBy: { _sum: { quantity: 'desc' } },
        take: 5,
      }),
      this.domain.customerRewards(this.domain.db, organizationId, id),
    ]);
    const total = new Prisma.Decimal(sales._sum.total ?? 0);
    return {
      visits: sales._count,
      spent: total,
      averageTicket: sales._count
        ? total.div(sales._count).toDecimalPlaces(4)
        : new Prisma.Decimal(0),
      firstPurchaseAt: sales._min.confirmedAt,
      lastPurchaseAt: sales._max.confirmedAt,
      recent: last,
      topProducts: top.map((p) => ({
        variantId: p.variantId,
        name: p.name,
        quantity: p._sum.quantity,
      })),
      rewards,
    };
  }

  async pay(
    actor: Actor,
    id: string,
    body: CustomerPaymentInput,
    key?: string,
  ) {
    await this.find(actor, id);
    return this.domain.run(
      actor,
      'sell',
      `customer.payment:${id}`,
      body,
      async (tx) => {
        const session = await this.cash.session(tx, actor, body.cashSessionId);
        const method = await tx.paymentMethod.findFirst({
          where: {
            id: body.methodId,
            organizationId: actor.organizationId,
            archivedAt: null,
          },
        });
        if (!method)
          throw new NotFoundException('Método de pago no encontrado');
        const { moneyPrecision } = await tx.organization.findUniqueOrThrow({
          where: { id: actor.organizationId },
        });
        const amount = this.domain.money(body.amount, moneyPrecision);
        if (amount.lte(0))
          throw new BadRequestException('El abono debe ser mayor que cero');
        const owed = await this.domain.customerBalance(
          tx,
          actor.organizationId,
          id,
        );
        if (amount.gt(owed))
          throw new ConflictException(
            `El abono supera la deuda (${owed.toString()})`,
          );
        const payment = await tx.customerPayment.create({
          data: {
            organizationId: actor.organizationId,
            branchId: session.branchId,
            customerId: id,
            cashSessionId: session.id,
            methodId: method.id,
            methodName: method.name,
            actorId: actor.userId,
            amount,
          },
        });
        if (method.isCash)
          await this.cash.movement(
            tx,
            actor,
            session.id,
            amount,
            'CREDIT_PAYMENT',
            payment.id,
            'Abono de cliente',
          );
        await this.domain.audit(tx, actor, 'customer.paid', id, { amount });
        return { id: payment.id, balance: owed.minus(amount) };
      },
      { idempotent: true, key },
    );
  }

  /**
   * Anula un abono mal registrado con un registro contrario. El efectivo sale de la caja
   * indicada; los dos registros quedan visibles en la cuenta.
   */
  async voidPayment(
    actor: Actor,
    customerId: string,
    paymentId: string,
    body: VoidPaymentInput,
    key?: string,
  ) {
    const customer = await this.find(actor, customerId);
    return this.domain.run(
      actor,
      'sell',
      `customer.payment.void:${paymentId}`,
      body,
      async (tx) => {
        const { organizationId } = actor;
        const original = await tx.customerPayment.findFirst({
          where: { id: paymentId, organizationId, customerId, voidsId: null },
          include: { voidedBy: true, method: true },
        });
        if (!original) throw new NotFoundException('Abono no encontrado');
        if (original.voidedBy)
          throw new ConflictException('El abono ya fue anulado');
        if (customer.archivedAt)
          throw new ConflictException('Restaura al cliente antes de anular');
        const session = await this.cash.session(tx, actor, body.cashSessionId);
        if (session.branchId !== original.branchId)
          throw new BadRequestException(
            'La caja debe ser de la sucursal donde se cobró el abono',
          );
        const reversal = await tx.customerPayment.create({
          data: {
            organizationId,
            branchId: original.branchId,
            customerId,
            cashSessionId: session.id,
            methodId: original.methodId,
            methodName: original.methodName,
            actorId: actor.userId,
            amount: original.amount.negated(),
            voidsId: original.id,
            reason: body.reason,
          },
        });
        if (original.method.isCash)
          await this.cash.movement(
            tx,
            actor,
            session.id,
            original.amount.negated(),
            'CREDIT_PAYMENT_VOID',
            reversal.id,
            body.reason,
          );
        await this.domain.audit(
          tx,
          actor,
          'customer.payment_voided',
          customerId,
          { paymentId, amount: original.amount, reason: body.reason },
        );
        return {
          id: reversal.id,
          balance: await this.domain.customerBalance(
            tx,
            organizationId,
            customerId,
          ),
        };
      },
      { permission: 'cash.adjust', idempotent: true, key },
    );
  }

  async list(actor: Actor, q: PageInput) {
    await this.domain.authorize(this.domain.db, actor);
    const customers = await this.domain.db.customer.findMany({
      where: {
        organizationId: actor.organizationId,
        archivedAt: q.status === 'archived' ? { not: null } : null,
        ...(q.q ? { name: { contains: q.q, mode: 'insensitive' } } : {}),
      },
      ...paging(q),
      orderBy: { name: 'asc' },
    });
    const balances = await this.balances(
      actor.organizationId,
      customers.map((c) => c.id),
    );
    return {
      items: customers.map((c) => ({
        ...c,
        balance: balances.get(c.id) ?? new Prisma.Decimal(0),
      })),
      page: q.page,
      limit: q.limit,
    };
  }
  /** Deuda de una página de clientes con tres consultas, no tres por cliente. */
  private async balances(organizationId: string, ids: string[]) {
    const totals = new Map<string, Prisma.Decimal>();
    if (!ids.length) return totals;
    const rows = await this.domain.db.$queryRaw<
      Array<{ id: string; balance: string }>
    >`
      SELECT id, SUM(amount)::text AS balance FROM (
        SELECT "customerId" AS id, credit AS amount FROM "Sale"
          WHERE "organizationId"=${organizationId}::uuid AND "confirmedAt" IS NOT NULL
        UNION ALL
        SELECT s."customerId", -r."creditApplied" FROM "SaleReturn" r
          JOIN "Sale" s ON s.id=r."saleId" WHERE r."organizationId"=${organizationId}::uuid
        UNION ALL
        SELECT "customerId", -amount FROM "CustomerPayment"
          WHERE "organizationId"=${organizationId}::uuid
      ) t WHERE id IN (${Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`))})
      GROUP BY id`;
    for (const row of rows) totals.set(row.id, new Prisma.Decimal(row.balance));
    return totals;
  }
  /** Carga masiva: los nombres que ya existen se saltan, no se duplican. */
  import(actor: Actor, body: CustomerImportInput) {
    return this.domain.run(
      actor,
      'manage',
      'customer.import',
      body,
      async (tx) => {
        const existing = new Set(
          (
            await tx.customer.findMany({
              where: { organizationId: actor.organizationId },
              select: { name: true },
            })
          ).map((c) => c.name.toLowerCase()),
        );
        const fresh = [];
        let skipped = 0;
        for (const row of body.rows) {
          const key = row.name.toLowerCase();
          if (existing.has(key)) {
            skipped += 1;
            continue;
          }
          existing.add(key);
          fresh.push({
            organizationId: actor.organizationId,
            name: row.name,
            phone: row.phone ?? null,
            email: row.email ?? null,
            creditLimit: row.creditLimit ?? null,
            consentAt: new Date(),
          });
        }
        await tx.customer.createMany({ data: fresh });
        await this.domain.audit(
          tx,
          actor,
          'customer.imported',
          actor.organizationId,
        );
        return { created: fresh.length, skipped };
      },
    );
  }
  save(actor: Actor, body: CustomerInput | CustomerPatch, id?: string) {
    return this.domain.run(
      actor,
      'sell',
      'customer.save',
      body,
      async (tx, member) => {
        const { consent, archived, birthday, ...rest } = body as CustomerPatch;
        const data = {
          ...rest,
          ...(birthday !== undefined
            ? { birthday: birthday ? new Date(birthday) : null }
            : {}),
        };
        if (
          (data.creditLimit !== undefined ||
            data.discountRate !== undefined ||
            data.wholesale !== undefined ||
            data.groupId !== undefined ||
            data.priceListId !== undefined) &&
          member.role === 'CASHIER'
        )
          throw new ForbiddenException(
            'El fiado y los beneficios del cliente los define un encargado',
          );
        if (
          data.groupId &&
          !(await tx.customerGroup.findFirst({
            where: {
              id: data.groupId,
              organizationId: actor.organizationId,
              archivedAt: null,
            },
          }))
        )
          throw new NotFoundException('Grupo no encontrado');
        if (
          data.priceListId &&
          !(await tx.priceList.findFirst({
            where: {
              id: data.priceListId,
              organizationId: actor.organizationId,
              archivedAt: null,
            },
          }))
        )
          throw new NotFoundException('Lista de precios no encontrada');
        if (
          id &&
          archived &&
          (await this.domain.customerBalance(tx, actor.organizationId, id)).gt(
            0,
          )
        )
          throw new ConflictException('El cliente tiene deuda pendiente');
        if (
          id &&
          !(await tx.customer.findFirst({
            where: { id, organizationId: actor.organizationId },
          }))
        )
          throw new NotFoundException('Cliente no encontrado');
        const result = id
          ? await tx.customer.update({
              where: { id },
              data: {
                ...data,
                ...(consent ? { consentAt: new Date() } : {}),
                ...(archived !== undefined
                  ? { archivedAt: archived ? new Date() : null }
                  : {}),
              },
            })
          : await tx.customer.create({
              data: {
                ...data,
                name: body.name!,
                organizationId: actor.organizationId,
                consentAt: new Date(),
              },
            });
        await this.domain.audit(
          tx,
          actor,
          id ? 'customer.updated' : 'customer.created',
          result.id,
        );
        return result;
      },
    );
  }
}
