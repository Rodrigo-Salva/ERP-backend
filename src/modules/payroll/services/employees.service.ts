import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Actor, DomainService } from '../../../common/domain/domain.service';
import { PageInput, paging } from '../../../common/domain/input';
import { Prisma } from '../../../generated/prisma/client';
import { EmployeeInput, EmployeePatch } from '../dto/payroll.input';

/** Personal de la tienda con su sueldo base; no necesita acceso al sistema. */
@Injectable()
export class EmployeesService {
  constructor(private readonly domain: DomainService) {}

  async list(actor: Actor, query: PageInput) {
    await this.domain.authorize(this.domain.db, actor, 'manage');
    // Solo el personal de las sucursales a las que tiene acceso.
    const scope = await this.domain.scope(actor);
    const items = await this.domain.db.employee.findMany({
      where: {
        ...scope.where,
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
    return { items, page: query.page, limit: query.limit };
  }

  /** El profesional y el usuario vinculados existen, son de esta tienda y no cobran comisión en dos fichas. */
  private async validateLinks(
    tx: Prisma.TransactionClient,
    actor: Actor,
    found: { id: string; branchId: string } | null,
    body: EmployeePatch & { branchId?: string },
  ) {
    const org = actor.organizationId;
    const branchId = found?.branchId ?? body.branchId;
    if (body.professionalId) {
      const professional = await tx.professional.findFirst({
        where: { id: body.professionalId, organizationId: org },
      });
      if (!professional)
        throw new NotFoundException('Profesional no encontrado');
      if (professional.branchId !== branchId)
        throw new BadRequestException(
          'El profesional trabaja en otra sucursal que el empleado',
        );
      if (
        await tx.employee.findFirst({
          where: {
            organizationId: org,
            professionalId: professional.id,
            archivedAt: null,
            ...(found ? { id: { not: found.id } } : {}),
          },
        })
      )
        throw new ConflictException(
          'Ese profesional ya está vinculado a otro empleado',
        );
    }
    if (body.userId) {
      if (
        !(await tx.membership.findFirst({
          where: { organizationId: org, userId: body.userId, revokedAt: null },
        }))
      )
        throw new NotFoundException('Usuario no encontrado en esta tienda');
      if (
        await tx.employee.findFirst({
          where: {
            organizationId: org,
            userId: body.userId,
            archivedAt: null,
            ...(found ? { id: { not: found.id } } : {}),
          },
        })
      )
        throw new ConflictException(
          'Ese usuario ya está vinculado a otro empleado',
        );
    }
  }

  save(actor: Actor, body: EmployeeInput | EmployeePatch, id?: string) {
    return this.domain.run(
      actor,
      'manage',
      'employee.save',
      body,
      async (tx) => {
        const { archived, baseSalary, shifts, ...rest } = body as EmployeePatch;
        // Json nulo se guarda con su valor especial; sin el campo, no se toca.
        const shiftData =
          shifts === undefined
            ? {}
            : { shifts: shifts === null ? Prisma.DbNull : shifts };
        const settings = await tx.organization.findUniqueOrThrow({
          where: { id: actor.organizationId },
        });
        const salary =
          baseSalary !== undefined
            ? this.domain.money(baseSalary, settings.moneyPrecision)
            : undefined;
        const found = id
          ? await tx.employee.findFirst({
              where: { id, organizationId: actor.organizationId },
            })
          : null;
        if (id && !found) throw new NotFoundException('Empleado no encontrado');
        if (found)
          await this.domain.authorize(tx, actor, 'manage', found.branchId);
        if (
          !id &&
          !(await tx.branch.findFirst({
            where: {
              id: (body as EmployeeInput).branchId,
              organizationId: actor.organizationId,
              archivedAt: null,
            },
          }))
        )
          throw new NotFoundException('Sucursal no encontrada');
        await this.validateLinks(tx, actor, found, body);
        const result = id
          ? await tx.employee.update({
              where: { id },
              data: {
                ...rest,
                ...shiftData,
                ...(salary ? { baseSalary: salary } : {}),
                ...(archived !== undefined
                  ? { archivedAt: archived ? new Date() : null }
                  : {}),
              },
            })
          : await tx.employee.create({
              data: {
                ...(rest as Omit<EmployeeInput, 'baseSalary' | 'shifts'>),
                ...shiftData,
                baseSalary: salary ?? new Prisma.Decimal(0),
                organizationId: actor.organizationId,
              },
            });
        await this.domain.audit(
          tx,
          actor,
          id ? 'employee.updated' : 'employee.created',
          result.id,
        );
        return result;
      },
      // Dar de alta personal exige acceso a esa sucursal.
      id ? {} : { branchId: (body as EmployeeInput).branchId },
    );
  }
}
