import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Actor, DomainService } from '../../../common/domain/domain.service';
import { dayKey } from '../../../common/domain/time';
import { Prisma } from '../../../generated/prisma/client';
import { CashService } from '../../cash/services/cash.service';
import {
  SupplierPaymentInput,
  VoidSupplierPaymentInput,
} from '../dto/purchases.input';

/** Lo que la tienda debe a cada proveedor: compras al crédito menos pagos. */
@Injectable()
export class SupplierAccountService {
  constructor(
    private readonly domain: DomainService,
    private readonly cash: CashService,
  ) {}

  /** Compras al crédito y lo ya descontado (pagos y devoluciones) por proveedor. */
  private async ledger(
    db: Prisma.TransactionClient,
    organizationId: string,
    ids: string[],
  ) {
    const zero = () => new Prisma.Decimal(0);
    const ledger = new Map<
      string,
      {
        credits: { id: string; amount: Prisma.Decimal; dueOn: string }[];
        settled: Prisma.Decimal;
      }
    >(ids.map((id) => [id, { credits: [], settled: zero() }]));
    if (!ids.length) return ledger;
    const [receipts, payments, returns] = await Promise.all([
      db.goodsReceipt.findMany({
        where: {
          organizationId,
          credit: { gt: 0 },
          order: { supplierId: { in: ids } },
        },
        select: {
          id: true,
          credit: true,
          dueOn: true,
          createdAt: true,
          order: { select: { supplierId: true } },
        },
      }),
      db.supplierPayment.groupBy({
        by: ['supplierId'],
        where: { organizationId, supplierId: { in: ids } },
        _sum: { amount: true },
      }),
      db.purchaseReturn.findMany({
        where: {
          organizationId,
          creditApplied: { gt: 0 },
          order: { supplierId: { in: ids } },
        },
        select: {
          creditApplied: true,
          order: { select: { supplierId: true } },
        },
      }),
    ]);
    for (const r of receipts)
      ledger.get(r.order.supplierId)?.credits.push({
        id: r.id,
        amount: r.credit,
        dueOn: (r.dueOn ?? r.createdAt).toISOString().slice(0, 10),
      });
    for (const r of returns) {
      const entry = ledger.get(r.order.supplierId);
      if (entry) entry.settled = entry.settled.plus(r.creditApplied);
    }
    for (const p of payments) {
      const entry = ledger.get(p.supplierId);
      if (entry) entry.settled = entry.settled.plus(p._sum.amount ?? zero());
    }
    return ledger;
  }

  /** Deuda por proveedor con pocas consultas para toda la lista. */
  async balances(
    db: Prisma.TransactionClient,
    organizationId: string,
    ids: string[],
  ): Promise<Map<string, Prisma.Decimal>> {
    const totals = new Map<string, Prisma.Decimal>();
    for (const [id, { credits, settled }] of await this.ledger(
      db,
      organizationId,
      ids,
    ))
      totals.set(
        id,
        credits
          .reduce((sum, c) => sum.plus(c.amount), new Prisma.Decimal(0))
          .minus(settled),
      );
    return totals;
  }

  /**
   * Lo pendiente de cada compra: lo pagado y devuelto se descuenta de la más
   * antigua primero. Devuelve solo lo que aún se debe.
   */
  async openItems(
    db: Prisma.TransactionClient,
    organizationId: string,
    ids: string[],
  ) {
    const open = new Map<
      string,
      { id: string; dueOn: string; open: Prisma.Decimal }[]
    >();
    for (const [id, { credits, settled }] of await this.ledger(
      db,
      organizationId,
      ids,
    )) {
      let left = settled;
      const items: { id: string; dueOn: string; open: Prisma.Decimal }[] = [];
      for (const c of [...credits].sort((a, b) =>
        a.dueOn.localeCompare(b.dueOn),
      )) {
        const covered = Prisma.Decimal.min(left, c.amount);
        left = left.minus(covered);
        if (c.amount.gt(covered))
          items.push({
            id: c.id,
            dueOn: c.dueOn,
            open: c.amount.minus(covered),
          });
      }
      open.set(id, items);
    }
    return open;
  }

  /** Resumen de vencimientos de un proveedor frente al día de hoy. */
  private due(items: { dueOn: string; open: Prisma.Decimal }[], today: string) {
    const late = items.filter((i) => i.dueOn < today);
    return {
      overdue: late.reduce((sum, i) => sum.plus(i.open), new Prisma.Decimal(0)),
      nextDueOn: items[0]?.dueOn ?? null,
      oldestDueOn: late[0]?.dueOn ?? null,
    };
  }

  /** Lo que se debe a cada proveedor, con lo vencido primero. */
  async payables(actor: Actor) {
    await this.domain.authorize(this.domain.db, actor, 'manage');
    return this.payablesOf(actor.organizationId);
  }

  /** Lo mismo sin permisos: para quien ya los validó (el panel de inicio). */
  async payablesOf(organizationId: string, now = new Date()) {
    const { timeZone } = await this.domain.db.organization.findUniqueOrThrow({
      where: { id: organizationId },
      select: { timeZone: true },
    });
    const today = dayKey(now, timeZone);
    const suppliers = await this.domain.db.supplier.findMany({
      where: { organizationId },
      select: { id: true, name: true, phone: true, paymentTermDays: true },
    });
    const open = await this.openItems(
      this.domain.db,
      organizationId,
      suppliers.map((s) => s.id),
    );
    const zero = new Prisma.Decimal(0);
    const items = suppliers
      .map((s) => {
        const list = open.get(s.id) ?? [];
        return {
          ...s,
          balance: list.reduce((sum, i) => sum.plus(i.open), zero),
          ...this.due(list, today),
        };
      })
      .filter((s) => s.balance.gt(0))
      .sort(
        (a, b) =>
          Number(b.overdue.gt(0)) - Number(a.overdue.gt(0)) ||
          (a.nextDueOn ?? '').localeCompare(b.nextDueOn ?? '') ||
          a.name.localeCompare(b.name),
      );
    return {
      today,
      total: items.reduce((sum, s) => sum.plus(s.balance), zero),
      overdue: items.reduce((sum, s) => sum.plus(s.overdue), zero),
      items,
    };
  }

  async balance(
    db: Prisma.TransactionClient,
    organizationId: string,
    id: string,
  ): Promise<Prisma.Decimal> {
    return (
      (await this.balances(db, organizationId, [id])).get(id) ??
      new Prisma.Decimal(0)
    );
  }

  private async find(actor: Actor, id: string) {
    const supplier = await this.domain.db.supplier.findFirst({
      where: { id, organizationId: actor.organizationId },
    });
    if (!supplier) throw new NotFoundException('Proveedor no encontrado');
    return supplier;
  }

  async account(actor: Actor, id: string) {
    await this.domain.authorize(this.domain.db, actor, 'manage');
    await this.find(actor, id);
    const { organizationId } = actor;
    const { timeZone } = await this.domain.db.organization.findUniqueOrThrow({
      where: { id: organizationId },
      select: { timeZone: true },
    });
    const [balance, open, receipts, payments, returns] = await Promise.all([
      this.balance(this.domain.db, organizationId, id),
      this.openItems(this.domain.db, organizationId, [id]),
      this.domain.db.goodsReceipt.findMany({
        where: {
          organizationId,
          credit: { gt: 0 },
          order: { supplierId: id },
        },
        orderBy: { createdAt: 'desc' },
        take: 50,
      }),
      this.domain.db.supplierPayment.findMany({
        where: { organizationId, supplierId: id },
        orderBy: { createdAt: 'desc' },
        take: 50,
        include: { voidedBy: { select: { id: true } } },
      }),
      this.domain.db.purchaseReturn.findMany({
        where: {
          organizationId,
          creditApplied: { gt: 0 },
          order: { supplierId: id },
        },
        orderBy: { createdAt: 'desc' },
        take: 50,
      }),
    ]);
    const entries = [
      ...receipts.map((r) => ({
        id: r.id,
        kind: 'PURCHASE',
        at: r.createdAt,
        detail: '',
        amount: r.credit,
        dueOn: (r.dueOn ?? r.createdAt).toISOString().slice(0, 10),
        fromCash: false,
        voided: false,
      })),
      ...returns.map((r) => ({
        id: r.id,
        kind: 'RETURN',
        at: r.createdAt,
        detail: r.reason,
        amount: r.creditApplied.negated(),
        fromCash: false,
        voided: false,
      })),
      ...payments.map((p) => ({
        id: p.id,
        kind: p.voidsId ? 'VOID' : 'PAYMENT',
        at: p.createdAt,
        detail: (p.voidsId ? p.reason : p.note) ?? '',
        amount: p.amount.negated(),
        fromCash: p.cashSessionId !== null,
        voided: p.voidedBy !== null,
      })),
    ].sort((a, b) => b.at.getTime() - a.at.getTime());
    const items = open.get(id) ?? [];
    return {
      balance,
      ...this.due(items, dayKey(new Date(), timeZone)),
      entries,
    };
  }

  async pay(
    actor: Actor,
    id: string,
    body: SupplierPaymentInput,
    key?: string,
  ) {
    await this.find(actor, id);
    return this.domain.run(
      actor,
      'manage',
      `supplier.payment:${id}`,
      body,
      async (tx) => {
        const { organizationId } = actor;
        const { moneyPrecision } = await tx.organization.findUniqueOrThrow({
          where: { id: organizationId },
        });
        const amount = this.domain.money(body.amount, moneyPrecision);
        if (amount.lte(0))
          throw new BadRequestException('El pago debe ser mayor que cero');
        const owed = await this.balance(tx, organizationId, id);
        if (amount.gt(owed))
          throw new ConflictException(
            `El pago supera la deuda (${owed.toString()})`,
          );
        const payment = await tx.supplierPayment.create({
          data: {
            organizationId,
            supplierId: id,
            cashSessionId: body.cashSessionId,
            actorId: actor.userId,
            amount,
            note: body.note,
          },
        });
        // El movimiento valida que la caja esté abierta y sea accesible.
        if (body.cashSessionId)
          await this.cash.movement(
            tx,
            actor,
            body.cashSessionId,
            amount.negated(),
            'SUPPLIER_PAYMENT',
            payment.id,
            'Pago a proveedor',
          );
        await this.domain.audit(tx, actor, 'supplier.paid', id, { amount });
        return { id: payment.id, balance: owed.minus(amount) };
      },
      {
        permission: body.cashSessionId ? 'cash.adjust' : undefined,
        idempotent: true,
        key,
      },
    );
  }

  /** Anula un pago con un registro contrario; si salió de caja, el efectivo vuelve. */
  async voidPayment(
    actor: Actor,
    supplierId: string,
    paymentId: string,
    body: VoidSupplierPaymentInput,
    key?: string,
  ) {
    await this.find(actor, supplierId);
    return this.domain.run(
      actor,
      'manage',
      `supplier.payment.void:${paymentId}`,
      body,
      async (tx) => {
        const { organizationId } = actor;
        const original = await tx.supplierPayment.findFirst({
          where: { id: paymentId, organizationId, supplierId, voidsId: null },
          include: { voidedBy: true, session: true },
        });
        if (!original) throw new NotFoundException('Pago no encontrado');
        if (original.voidedBy)
          throw new ConflictException('El pago ya fue anulado');
        let cashSessionId: string | undefined;
        if (original.session) {
          if (!body.cashSessionId)
            throw new BadRequestException(
              'Indica la caja abierta donde vuelve el efectivo',
            );
          const session = await this.cash.session(
            tx,
            actor,
            body.cashSessionId,
          );
          if (session.branchId !== original.session.branchId)
            throw new BadRequestException(
              'La caja debe ser de la sucursal de donde salió el pago',
            );
          cashSessionId = session.id;
        }
        const reversal = await tx.supplierPayment.create({
          data: {
            organizationId,
            supplierId,
            cashSessionId,
            actorId: actor.userId,
            amount: original.amount.negated(),
            voidsId: original.id,
            reason: body.reason,
          },
        });
        if (cashSessionId)
          await this.cash.movement(
            tx,
            actor,
            cashSessionId,
            original.amount,
            'SUPPLIER_PAYMENT_VOID',
            reversal.id,
            body.reason,
          );
        await this.domain.audit(
          tx,
          actor,
          'supplier.payment_voided',
          supplierId,
          { paymentId, amount: original.amount, reason: body.reason },
        );
        return {
          id: reversal.id,
          balance: await this.balance(tx, organizationId, supplierId),
        };
      },
      { permission: 'cash.adjust', idempotent: true, key },
    );
  }
}
