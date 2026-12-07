import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Actor, DomainService } from '../../../common/domain/domain.service';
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

  /** Deuda por proveedor con dos consultas para toda la lista. */
  async balances(
    db: Prisma.TransactionClient,
    organizationId: string,
    ids: string[],
  ): Promise<Map<string, Prisma.Decimal>> {
    const totals = new Map<string, Prisma.Decimal>();
    if (!ids.length) return totals;
    const [receipts, payments, returns] = await Promise.all([
      db.goodsReceipt.findMany({
        where: {
          organizationId,
          credit: { gt: 0 },
          order: { supplierId: { in: ids } },
        },
        select: { credit: true, order: { select: { supplierId: true } } },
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
    const add = (id: string, amount: Prisma.Decimal) =>
      totals.set(id, (totals.get(id) ?? new Prisma.Decimal(0)).plus(amount));
    for (const r of receipts) add(r.order.supplierId, r.credit);
    for (const r of returns) add(r.order.supplierId, r.creditApplied.negated());
    for (const p of payments)
      add(p.supplierId, (p._sum.amount ?? new Prisma.Decimal(0)).negated());
    return totals;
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
    const [balance, receipts, payments, returns] = await Promise.all([
      this.balance(this.domain.db, organizationId, id),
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
    return { balance, entries };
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
