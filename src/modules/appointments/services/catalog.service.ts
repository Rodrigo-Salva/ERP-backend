import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Actor, DomainService } from '../../../common/domain/domain.service';
import { PageInput, paging } from '../../../common/domain/input';
import { Prisma } from '../../../generated/prisma/client';
import {
  ProfessionalInput,
  ProfessionalPatch,
  ServiceInput,
  ServicePatch,
} from '../dto/appointments.input';

/** Servicios que se agendan y profesionales que los atienden. */
@Injectable()
export class AppointmentsCatalogService {
  constructor(private readonly domain: DomainService) {}

  private archivedFilter(query: PageInput) {
    return query.status === 'archived'
      ? { archivedAt: { not: null } }
      : { archivedAt: null };
  }

  async services(actor: Actor, query: PageInput) {
    await this.domain.authorize(this.domain.db, actor, 'sell');
    const items = await this.domain.db.service.findMany({
      where: {
        organizationId: actor.organizationId,
        ...this.archivedFilter(query),
        ...(query.q
          ? { name: { contains: query.q, mode: 'insensitive' } }
          : {}),
      },
      orderBy: { name: 'asc' },
      ...paging(query),
    });
    return { items, page: query.page, limit: query.limit };
  }

  saveService(actor: Actor, body: ServiceInput | ServicePatch, id?: string) {
    return this.domain.run(
      actor,
      'manage',
      'service.save',
      body,
      async (tx) => {
        const { archived, price, ...rest } = body as ServicePatch;
        if (price !== undefined)
          this.domain.money(
            price,
            (
              await tx.organization.findUniqueOrThrow({
                where: { id: actor.organizationId },
                select: { moneyPrecision: true },
              })
            ).moneyPrecision,
          );
        if (
          id &&
          !(await tx.service.findFirst({
            where: { id, organizationId: actor.organizationId },
          }))
        )
          throw new NotFoundException('Servicio no encontrado');
        const data = {
          ...rest,
          ...(price !== undefined ? { price: new Prisma.Decimal(price) } : {}),
        };
        const result = id
          ? await tx.service.update({
              where: { id },
              data: {
                ...data,
                ...(archived !== undefined
                  ? { archivedAt: archived ? new Date() : null }
                  : {}),
              },
            })
          : await tx.service.create({
              data: {
                ...(data as Required<ServiceInput> & { price: Prisma.Decimal }),
                organizationId: actor.organizationId,
              },
            });
        // El artículo con el que se factura sigue el nombre del servicio (archivarlo no lo bloquea: sus citas pendientes aún se cobran).
        if (id && result.variantId) {
          const variant = await tx.productVariant.findFirstOrThrow({
            where: {
              id: result.variantId,
              organizationId: actor.organizationId,
            },
          });
          await tx.product.update({
            where: { id: variant.productId },
            data: { name: result.name },
          });
        }
        await this.domain.audit(
          tx,
          actor,
          id ? 'service.updated' : 'service.created',
          result.id,
        );
        return result;
      },
    );
  }

  async professionals(actor: Actor, query: PageInput) {
    await this.domain.authorize(this.domain.db, actor, 'sell');
    const scope = await this.domain.scope(actor, query.branchId);
    const items = await this.domain.db.professional.findMany({
      where: {
        ...scope.where,
        ...this.archivedFilter(query),
        ...(query.q
          ? { name: { contains: query.q, mode: 'insensitive' } }
          : {}),
      },
      orderBy: { name: 'asc' },
      ...paging(query),
    });
    return { items, page: query.page, limit: query.limit };
  }

  async saveProfessional(
    actor: Actor,
    body: ProfessionalInput | ProfessionalPatch,
    id?: string,
  ) {
    // La sede decide quién puede tocarlo: un gerente de otra sede no.
    const existing = id
      ? await this.domain.db.professional.findFirst({
          where: { id, organizationId: actor.organizationId },
          select: { branchId: true },
        })
      : null;
    if (id && !existing)
      throw new NotFoundException('Profesional no encontrado');
    return this.domain.run(
      actor,
      'manage',
      'professional.save',
      body,
      async (tx) => {
        const { archived, ...rest } = body as ProfessionalPatch;
        const found = id
          ? await tx.professional.findFirst({
              where: { id, organizationId: actor.organizationId },
            })
          : null;
        if (id && !found)
          throw new NotFoundException('Profesional no encontrado');
        if (!id) {
          const branchId = (body as ProfessionalInput).branchId;
          if (
            !(await tx.branch.findFirst({
              where: {
                id: branchId,
                organizationId: actor.organizationId,
                archivedAt: null,
              },
            }))
          )
            throw new NotFoundException('Sucursal no encontrada');
        }
        // Un horario editado tiene que seguir siendo coherente (entrada antes que salida).
        const start = rest.workStart ?? found?.workStart;
        const end = rest.workEnd ?? found?.workEnd;
        if (start && end && start >= end)
          throw new ConflictException('La hora de salida debe ser posterior');
        if (
          id &&
          archived &&
          (await tx.appointment.count({
            where: {
              organizationId: actor.organizationId,
              professionalId: id,
              status: { in: ['SCHEDULED', 'CONFIRMED'] },
              startsAt: { gte: new Date() },
            },
          })) > 0
        )
          throw new ConflictException(
            'Tiene citas pendientes: cancélalas o reprográmalas antes de archivarlo',
          );
        const result = id
          ? await tx.professional.update({
              where: { id },
              data: {
                ...rest,
                ...(archived !== undefined
                  ? { archivedAt: archived ? new Date() : null }
                  : {}),
              },
            })
          : await tx.professional.create({
              data: {
                ...(body as ProfessionalInput),
                organizationId: actor.organizationId,
              },
            });
        await this.domain.audit(
          tx,
          actor,
          id ? 'professional.updated' : 'professional.created',
          result.id,
        );
        return result;
      },
      {
        branchId: existing?.branchId ?? (body as ProfessionalInput).branchId,
      },
    );
  }
}
