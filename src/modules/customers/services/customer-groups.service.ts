import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Actor, DomainService } from '../../../common/domain/domain.service';
import { CustomerGroupInput, CustomerGroupPatch } from '../dto/customers.input';

/** Grupos de clientes con descuento y lista de precios compartidos. */
@Injectable()
export class CustomerGroupsService {
  constructor(private readonly domain: DomainService) {}

  async list(actor: Actor) {
    await this.domain.authorize(this.domain.db, actor, 'sell');
    return {
      items: await this.domain.db.customerGroup.findMany({
        where: { organizationId: actor.organizationId, archivedAt: null },
        orderBy: { name: 'asc' },
      }),
    };
  }

  save(
    actor: Actor,
    body: CustomerGroupInput | CustomerGroupPatch,
    id?: string,
  ) {
    return this.domain.run(
      actor,
      'manage',
      'customer-group.save',
      body,
      async (tx) => {
        const { archived, ...data } = body as CustomerGroupPatch;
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
        if (id) {
          if (
            !(await tx.customerGroup.findFirst({
              where: { id, organizationId: actor.organizationId },
            }))
          )
            throw new NotFoundException('Grupo no encontrado');
        } else if (
          await tx.customerGroup.findFirst({
            where: { organizationId: actor.organizationId, name: data.name },
          })
        )
          throw new ConflictException('Ya existe un grupo con ese nombre');
        const result = id
          ? await tx.customerGroup.update({
              where: { id },
              data: {
                ...data,
                ...(archived !== undefined
                  ? { archivedAt: archived ? new Date() : null }
                  : {}),
              },
            })
          : await tx.customerGroup.create({
              data: {
                ...data,
                name: (body as CustomerGroupInput).name,
                organizationId: actor.organizationId,
              },
            });
        await this.domain.audit(
          tx,
          actor,
          id ? 'customer-group.updated' : 'customer-group.created',
          result.id,
        );
        return result;
      },
    );
  }
}
