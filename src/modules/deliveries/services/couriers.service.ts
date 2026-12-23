import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Actor, DomainService } from '../../../common/domain/domain.service';
import { PageInput, paging } from '../../../common/domain/input';
import { CourierInput, CourierPatch } from '../dto/deliveries.input';

/** Repartidores de la tienda: personas que llevan los pedidos, sin acceso al sistema. */
@Injectable()
export class CouriersService {
  constructor(private readonly domain: DomainService) {}

  async list(actor: Actor, query: PageInput) {
    await this.domain.authorize(this.domain.db, actor, 'sell');
    const couriers = await this.domain.db.courier.findMany({
      where: {
        organizationId: actor.organizationId,
        ...(query.status === 'archived'
          ? { archivedAt: { not: null } }
          : { archivedAt: null }),
        ...(query.q
          ? { name: { contains: query.q, mode: 'insensitive' } }
          : {}),
      },
      orderBy: { name: 'asc' },
      ...paging(query),
    });
    // Cuántos pedidos abiertos lleva cada uno, para repartir la carga.
    const open = await this.domain.db.layaway.groupBy({
      by: ['courierId'],
      where: {
        organizationId: actor.organizationId,
        status: 'OPEN',
        delivery: true,
        courierId: { in: couriers.map((c) => c.id) },
      },
      _count: { _all: true },
    });
    const counts = new Map(open.map((r) => [r.courierId, r._count._all]));
    return {
      items: couriers.map((c) => ({ ...c, openOrders: counts.get(c.id) ?? 0 })),
      page: query.page,
      limit: query.limit,
    };
  }

  save(actor: Actor, body: CourierInput | CourierPatch, id?: string) {
    return this.domain.run(
      actor,
      'manage',
      'courier.save',
      body,
      async (tx) => {
        const { archived, ...data } = body as CourierPatch;
        if (
          id &&
          !(await tx.courier.findFirst({
            where: { id, organizationId: actor.organizationId },
          }))
        )
          throw new NotFoundException('Repartidor no encontrado');
        if (
          id &&
          archived &&
          (await tx.layaway.count({
            where: {
              organizationId: actor.organizationId,
              courierId: id,
              status: 'OPEN',
              delivery: true,
            },
          })) > 0
        )
          throw new ConflictException(
            'Tiene pedidos abiertos: reasígnalos antes de archivarlo',
          );
        const result = id
          ? await tx.courier.update({
              where: { id },
              data: {
                ...data,
                ...(archived !== undefined
                  ? { archivedAt: archived ? new Date() : null }
                  : {}),
              },
            })
          : await tx.courier.create({
              data: {
                ...(body as CourierInput),
                organizationId: actor.organizationId,
              },
            });
        await this.domain.audit(
          tx,
          actor,
          id ? 'courier.updated' : 'courier.created',
          result.id,
        );
        return result;
      },
    );
  }
}
