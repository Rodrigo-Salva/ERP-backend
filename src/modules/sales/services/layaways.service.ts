import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Actor, DomainService } from '../../../common/domain/domain.service';
import { json, PageInput, paging } from '../../../common/domain/input';
import { Prisma } from '../../../generated/prisma/client';
import { CashService } from '../../cash/services/cash.service';
import {
  LayawayCancelInput,
  LayawayDepositInput,
  LayawayInput,
} from '../dto/layaway.input';
import { DeliveryEventsService } from '../../deliveries/services/delivery-events.service';
import { WhatsappNotifierService } from '../../whatsapp/services/whatsapp-notifier.service';
import { SalesService } from './sales.service';

/** Separados: apartan lo que el cliente va a recoger, con un adelanto que entra a caja. */
@Injectable()
export class LayawaysService {
  constructor(
    private readonly domain: DomainService,
    private readonly cash: CashService,
    private readonly sales: SalesService,
    private readonly whatsapp: WhatsappNotifierService,
    private readonly deliveryEvents: DeliveryEventsService,
  ) {}

  /** Lo adelantado menos lo devuelto de cada separado. */
  private async deposits(
    db: Prisma.TransactionClient,
    organizationId: string,
    ids: string[],
  ) {
    const rows = await db.layawayPayment.groupBy({
      by: ['layawayId'],
      where: { organizationId, layawayId: { in: ids } },
      _sum: { amount: true },
    });
    return new Map(
      rows.map((r) => [r.layawayId, new Prisma.Decimal(r._sum.amount ?? 0)]),
    );
  }

  async list(actor: Actor, q: PageInput) {
    await this.domain.authorize(this.domain.db, actor, 'sell');
    const scope = await this.domain.scope(actor, q.branchId);
    const layaways = await this.domain.db.layaway.findMany({
      where: { ...scope.where, status: q.status ?? 'OPEN' },
      orderBy: { createdAt: 'desc' },
      ...paging(q),
    });
    const deposits = await this.deposits(
      this.domain.db,
      actor.organizationId,
      layaways.map((l) => l.id),
    );
    const customers = new Map(
      (
        await this.domain.db.customer.findMany({
          where: {
            organizationId: actor.organizationId,
            id: { in: [...new Set(layaways.map((l) => l.customerId))] },
          },
          select: { id: true, name: true },
        })
      ).map((c) => [c.id, c.name]),
    );
    return {
      items: layaways.map((l) => {
        const deposited = deposits.get(l.id) ?? new Prisma.Decimal(0);
        return {
          ...l,
          customerName: customers.get(l.customerId) ?? '',
          deposited,
          balance: l.total.minus(deposited),
        };
      }),
      page: q.page,
      limit: q.limit,
    };
  }

  /** Registra un adelanto o devolución (monto negativo) y, si es efectivo, mueve la caja. */
  private async addPayment(
    tx: Prisma.TransactionClient,
    actor: Actor,
    layawayId: string,
    methodId: string,
    cashSessionId: string,
    amount: Prisma.Decimal,
  ) {
    const method = await tx.paymentMethod.findFirst({
      where: {
        id: methodId,
        organizationId: actor.organizationId,
        archivedAt: null,
      },
    });
    if (!method) throw new NotFoundException('Método de pago no encontrado');
    if (['REWARDS', 'DEPOSIT', 'GIFT'].includes(method.code))
      throw new BadRequestException('Ese método no sirve para adelantos');
    // Comprueba que la caja esté abierta, también para pagos que no son efectivo.
    await this.cash.session(tx, actor, cashSessionId);
    const payment = await tx.layawayPayment.create({
      data: {
        organizationId: actor.organizationId,
        layawayId,
        cashSessionId: method.isCash ? cashSessionId : null,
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
        cashSessionId,
        amount,
        amount.gt(0) ? 'LAYAWAY_DEPOSIT' : 'LAYAWAY_REFUND',
        payment.id,
        amount.gt(0) ? 'Adelanto de separado' : 'Devolución de adelanto',
      );
    return payment;
  }

  create(actor: Actor, body: LayawayInput, key?: string) {
    return this.domain.run(
      actor,
      'sell',
      'layaway.create',
      body,
      async (tx, member) => {
        const warehouse = await this.domain.warehouse(
          tx,
          actor,
          body.warehouseId,
        );
        if (
          !(await tx.customer.findFirst({
            where: {
              id: body.customerId,
              organizationId: actor.organizationId,
              archivedAt: null,
            },
          }))
        )
          throw new NotFoundException('Cliente no encontrado');
        const settings = await tx.organization.findUniqueOrThrow({
          where: { id: actor.organizationId },
        });
        const priced = await this.sales.priceLines(
          tx,
          actor,
          member,
          body.lines,
          settings,
          body.customerId,
        );
        const total = priced.reduce(
          (sum, l) => sum.plus(l.total),
          new Prisma.Decimal(0),
        );
        const deposit = body.deposit
          ? this.domain.money(body.deposit.amount, settings.moneyPrecision)
          : new Prisma.Decimal(0);
        if (deposit.gt(total))
          throw new BadRequestException('El adelanto supera el total');
        const layaway = await tx.layaway.create({
          data: {
            organizationId: actor.organizationId,
            branchId: warehouse.branchId,
            warehouseId: warehouse.id,
            customerId: body.customerId,
            actorId: actor.userId,
            note: body.note,
            dueDate: body.dueDate ? new Date(body.dueDate) : null,
            delivery: Boolean(body.delivery),
            address: body.delivery?.address ?? null,
            // Lo necesario para volver a armar el carrito al entregar.
            lines: json<Prisma.InputJsonValue>(
              body.lines.map((line, index) => ({
                variantId: line.variantId,
                presentationId: line.presentationId ?? null,
                quantity: line.quantity,
                factor: priced[index]!.factor.toString(),
                discountRate: line.discountRate,
                sku: priced[index]!.sku,
                name: priced[index]!.name,
                price: priced[index]!.price,
              })),
            ),
            total,
            updatedAt: new Date(),
          },
        });
        if (body.deposit && deposit.gt(0))
          await this.addPayment(
            tx,
            actor,
            layaway.id,
            body.deposit.methodId,
            body.cashSessionId,
            deposit,
          );
        await this.domain.audit(tx, actor, 'layaway.created', layaway.id, {
          total,
          deposit,
        });
        return layaway;
      },
      { idempotent: true, key },
    );
  }

  private async open(tx: Prisma.TransactionClient, actor: Actor, id: string) {
    const layaway = await tx.layaway.findFirst({
      where: { id, organizationId: actor.organizationId },
    });
    if (!layaway) throw new NotFoundException('Separado no encontrado');
    if (layaway.status !== 'OPEN')
      throw new ConflictException('El separado ya fue entregado o cancelado');
    return layaway;
  }

  async deposit(
    actor: Actor,
    id: string,
    body: LayawayDepositInput,
    key?: string,
  ) {
    const found = await this.domain.db.layaway.findFirst({
      where: { id, organizationId: actor.organizationId },
    });
    if (!found) throw new NotFoundException('Separado no encontrado');
    return this.domain.run(
      actor,
      'sell',
      `layaway.deposit:${id}`,
      body,
      async (tx) => {
        const layaway = await this.open(tx, actor, id);
        const { moneyPrecision } = await tx.organization.findUniqueOrThrow({
          where: { id: actor.organizationId },
        });
        const amount = this.domain.money(body.amount, moneyPrecision);
        if (amount.lte(0))
          throw new BadRequestException('El adelanto debe ser mayor que cero');
        const paid =
          (await this.deposits(tx, actor.organizationId, [id])).get(id) ??
          new Prisma.Decimal(0);
        if (paid.plus(amount).gt(layaway.total))
          throw new ConflictException(
            `El adelanto supera lo que falta (${layaway.total.minus(paid).toString()})`,
          );
        const payment = await this.addPayment(
          tx,
          actor,
          id,
          body.methodId,
          body.cashSessionId,
          amount,
        );
        await this.domain.audit(tx, actor, 'layaway.deposit', id, { amount });
        return payment;
      },
      { branchId: found.branchId, idempotent: true, key },
    );
  }

  /** Marca el pedido a domicilio como "en camino". */
  async dispatch(actor: Actor, id: string) {
    const updated = await this.domain.run(
      actor,
      'sell',
      'layaway.dispatch',
      { id },
      async (tx) => {
        const found = await tx.layaway.findFirst({
          where: { id, organizationId: actor.organizationId },
        });
        if (!found) throw new NotFoundException('Pedido no encontrado');
        if (!found.delivery || found.status !== 'OPEN')
          throw new ConflictException('Solo un pedido a domicilio abierto');
        if (found.onTheWayAt) return found;
        const updated = await tx.layaway.update({
          where: { id },
          data: { onTheWayAt: new Date() },
        });
        await this.deliveryEvents.record(
          tx,
          actor,
          id,
          'ON_THE_WAY',
          found.courierId,
        );
        await this.domain.audit(tx, actor, 'layaway.dispatched', id);
        return updated;
      },
    );
    // Ya confirmado el despacho, se avisa al cliente (si la tienda y él lo aceptaron).
    await this.whatsapp.orderOnTheWay(actor, id);
    return updated;
  }

  async cancel(
    actor: Actor,
    id: string,
    body: LayawayCancelInput,
    key?: string,
  ) {
    const found = await this.domain.db.layaway.findFirst({
      where: { id, organizationId: actor.organizationId },
    });
    if (!found) throw new NotFoundException('Separado no encontrado');
    return this.domain.run(
      actor,
      'sell',
      `layaway.cancel:${id}`,
      body,
      async (tx) => {
        await this.open(tx, actor, id);
        const paid =
          (await this.deposits(tx, actor.organizationId, [id])).get(id) ??
          new Prisma.Decimal(0);
        if (paid.gt(0)) {
          if (!body.methodId || !body.cashSessionId)
            throw new BadRequestException(
              'Indica cómo y desde qué caja se devuelve el adelanto',
            );
          await this.addPayment(
            tx,
            actor,
            id,
            body.methodId,
            body.cashSessionId,
            paid.negated(),
          );
        }
        const updated = await tx.layaway.update({
          where: { id },
          data: { status: 'CANCELLED' },
        });
        if (found.delivery)
          await this.deliveryEvents.record(
            tx,
            actor,
            id,
            'CANCELLED',
            found.courierId,
          );
        await this.domain.audit(tx, actor, 'layaway.cancelled', id, {
          refunded: paid,
        });
        return updated;
      },
      { branchId: found.branchId, idempotent: true, key },
    );
  }
}
