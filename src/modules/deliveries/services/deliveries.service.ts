import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Actor, DomainService } from '../../../common/domain/domain.service';
import { Prisma } from '../../../generated/prisma/client';
import { AssignInput, DeliveryQuery, FailInput } from '../dto/deliveries.input';
import { DeliveryEventsService } from './delivery-events.service';

export type DeliveryStage = 'PENDING' | 'ASSIGNED' | 'ON_THE_WAY';

/** Tablero de pedidos a domicilio: por asignar, asignados y en camino. */
@Injectable()
export class DeliveriesService {
  constructor(
    private readonly domain: DomainService,
    private readonly events: DeliveryEventsService,
  ) {}

  private stage(l: {
    courierId: string | null;
    onTheWayAt: Date | null;
  }): DeliveryStage {
    return l.onTheWayAt ? 'ON_THE_WAY' : l.courierId ? 'ASSIGNED' : 'PENDING';
  }

  async board(actor: Actor, query: DeliveryQuery) {
    await this.domain.authorize(this.domain.db, actor, 'sell');
    const scope = await this.domain.scope(actor, query.branchId);
    const layaways = await this.domain.db.layaway.findMany({
      where: {
        ...scope.where,
        status: 'OPEN',
        delivery: true,
        // Por separado para que la etapa no pise el filtro de repartidor.
        AND: [
          query.courierId ? { courierId: query.courierId } : {},
          query.stage === 'PENDING'
            ? { courierId: null }
            : query.stage === 'ASSIGNED'
              ? { courierId: { not: null }, onTheWayAt: null }
              : query.stage === 'ON_THE_WAY'
                ? { onTheWayAt: { not: null } }
                : {},
        ],
      },
      orderBy: [
        { dueDate: { sort: 'asc', nulls: 'last' } },
        { createdAt: 'asc' },
      ],
      take: 200,
    });
    const ids = layaways.map((l) => l.id);
    const [customers, couriers, deposits] = await Promise.all([
      this.domain.db.customer.findMany({
        where: {
          organizationId: actor.organizationId,
          id: { in: [...new Set(layaways.map((l) => l.customerId))] },
        },
        select: { id: true, name: true, phone: true },
      }),
      this.domain.db.courier.findMany({
        where: {
          organizationId: actor.organizationId,
          id: {
            in: [...new Set(layaways.flatMap((l) => l.courierId ?? []))],
          },
        },
        select: { id: true, name: true, phone: true },
      }),
      this.domain.db.layawayPayment.groupBy({
        by: ['layawayId'],
        where: { organizationId: actor.organizationId, layawayId: { in: ids } },
        _sum: { amount: true },
      }),
    ]);
    const customerById = new Map(customers.map((c) => [c.id, c]));
    const courierById = new Map(couriers.map((c) => [c.id, c]));
    const paid = new Map(
      deposits.map((d) => [
        d.layawayId,
        new Prisma.Decimal(d._sum.amount ?? 0),
      ]),
    );
    return {
      items: layaways.map((l) => {
        const deposited = paid.get(l.id) ?? new Prisma.Decimal(0);
        const customer = customerById.get(l.customerId);
        const courier = l.courierId ? courierById.get(l.courierId) : undefined;
        return {
          id: l.id,
          stage: this.stage(l),
          customerName: customer?.name ?? '',
          customerPhone: customer?.phone ?? null,
          address: l.address,
          note: l.note,
          dueDate: l.dueDate,
          lines: l.lines,
          total: l.total,
          deposited,
          /** Lo que el repartidor debe cobrar al entregar. */
          toCollect: l.total.minus(deposited),
          courierId: l.courierId,
          courierName: courier?.name ?? null,
          courierPhone: courier?.phone ?? null,
          assignedAt: l.assignedAt,
          onTheWayAt: l.onTheWayAt,
          attempts: l.attempts,
          createdAt: l.createdAt,
        };
      }),
    };
  }

  /** Pedido a domicilio abierto, o el error que corresponda. */
  private async open(tx: Prisma.TransactionClient, actor: Actor, id: string) {
    const layaway = await tx.layaway.findFirst({
      where: { id, organizationId: actor.organizationId },
    });
    if (!layaway) throw new NotFoundException('Pedido no encontrado');
    if (!layaway.delivery || layaway.status !== 'OPEN')
      throw new ConflictException('Solo un pedido a domicilio abierto');
    return layaway;
  }

  async assign(actor: Actor, id: string, body: AssignInput) {
    const found = await this.domain.db.layaway.findFirst({
      where: { id, organizationId: actor.organizationId },
    });
    if (!found) throw new NotFoundException('Pedido no encontrado');
    return this.domain.run(
      actor,
      'sell',
      `delivery.assign:${id}`,
      body,
      async (tx) => {
        const layaway = await this.open(tx, actor, id);
        if (layaway.onTheWayAt)
          throw new ConflictException(
            'Ya salió: márcalo como no entregado para reasignarlo',
          );
        const courier = await tx.courier.findFirst({
          where: {
            id: body.courierId,
            organizationId: actor.organizationId,
            archivedAt: null,
          },
        });
        if (!courier) throw new NotFoundException('Repartidor no encontrado');
        if (layaway.courierId === courier.id) return layaway;
        const updated = await tx.layaway.update({
          where: { id },
          data: { courierId: courier.id, assignedAt: new Date() },
        });
        await this.events.record(tx, actor, id, 'ASSIGNED', courier.id);
        await this.domain.audit(tx, actor, 'delivery.assigned', id, {
          courierId: courier.id,
        });
        return updated;
      },
      { branchId: found.branchId },
    );
  }

  /** El repartidor no pudo entregar: vuelve a "asignado" y queda el motivo. */
  async fail(actor: Actor, id: string, body: FailInput) {
    const found = await this.domain.db.layaway.findFirst({
      where: { id, organizationId: actor.organizationId },
    });
    if (!found) throw new NotFoundException('Pedido no encontrado');
    return this.domain.run(
      actor,
      'sell',
      `delivery.fail:${id}`,
      body,
      async (tx) => {
        const layaway = await this.open(tx, actor, id);
        if (!layaway.onTheWayAt)
          throw new ConflictException('Solo un pedido que ya está en camino');
        const updated = await tx.layaway.update({
          where: { id },
          data: { onTheWayAt: null, attempts: { increment: 1 } },
        });
        await this.events.record(
          tx,
          actor,
          id,
          'FAILED',
          layaway.courierId,
          body.reason,
        );
        await this.domain.audit(tx, actor, 'delivery.failed', id, {
          reason: body.reason,
        });
        return updated;
      },
      { branchId: found.branchId },
    );
  }

  /** Línea de tiempo de un pedido, del más reciente al más antiguo. */
  async timeline(actor: Actor, id: string) {
    await this.domain.authorize(this.domain.db, actor, 'sell');
    const layaway = await this.domain.db.layaway.findFirst({
      where: { id, organizationId: actor.organizationId },
      select: { id: true, branchId: true },
    });
    if (!layaway) throw new NotFoundException('Pedido no encontrado');
    await this.domain.scope(actor, layaway.branchId);
    const events = await this.domain.db.deliveryEvent.findMany({
      where: { organizationId: actor.organizationId, layawayId: id },
      orderBy: { createdAt: 'desc' },
      include: {
        courier: { select: { name: true } },
        actor: { select: { name: true } },
      },
    });
    return {
      items: events.map((e) => ({
        id: e.id,
        kind: e.kind,
        note: e.note,
        courierName: e.courier?.name ?? null,
        actorName: e.actor.name,
        createdAt: e.createdAt,
      })),
    };
  }
}
