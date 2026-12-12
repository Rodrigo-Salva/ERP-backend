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
  save(actor: Actor, body: CustomerInput | CustomerPatch, id?: string) {
    return this.domain.run(
      actor,
      'sell',
      'customer.save',
      body,
      async (tx, member) => {
        const { consent, archived, ...data } = body as CustomerPatch;
        if (data.creditLimit !== undefined && member.role === 'CASHIER')
          throw new ForbiddenException(
            'El límite de fiado lo define un encargado',
          );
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
