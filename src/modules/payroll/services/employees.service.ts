import { Injectable, NotFoundException } from '@nestjs/common';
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

  save(actor: Actor, body: EmployeeInput | EmployeePatch, id?: string) {
    return this.domain.run(
      actor,
      'manage',
      'employee.save',
      body,
      async (tx) => {
        const { archived, baseSalary, ...rest } = body as EmployeePatch;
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
        const result = id
          ? await tx.employee.update({
              where: { id },
              data: {
                ...rest,
                ...(salary ? { baseSalary: salary } : {}),
                ...(archived !== undefined
                  ? { archivedAt: archived ? new Date() : null }
                  : {}),
              },
            })
          : await tx.employee.create({
              data: {
                ...(rest as Omit<EmployeeInput, 'baseSalary'>),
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
