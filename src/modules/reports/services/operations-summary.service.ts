import { Injectable } from '@nestjs/common';
import { DomainService } from '../../../common/domain/domain.service';
import { dayKey } from '../../../common/domain/time';
import { SupplierAccountService } from '../../purchases/services/supplier-account.service';
import { Prisma } from '../../../generated/prisma/client';

type Scope = {
  member: { role: string };
  where: { organizationId: string; branchId: { in: string[] } };
};

/** Lo operativo del día para el panel: citas, reparto, asistencia y producción. */
@Injectable()
export class OperationsSummaryService {
  constructor(
    private readonly domain: DomainService,
    private readonly suppliers: SupplierAccountService,
  ) {}

  async summarize(
    scope: Scope,
    period: { from: string; to: string },
    zone: string,
  ) {
    const manages = ['OWNER', 'ADMIN', 'MANAGER'].includes(scope.member.role);
    const [appointments, deliveries, attendance, production, payables] =
      await Promise.all([
        this.appointments(scope, period),
        this.deliveries(scope),
        manages ? this.attendance(scope, zone) : null,
        manages ? this.production(scope, period) : null,
        manages ? this.payables(scope.where.organizationId) : null,
      ]);
    return { appointments, deliveries, attendance, production, payables };
  }

  private async appointments(
    scope: Scope,
    period: { from: string; to: string },
  ) {
    const db = this.domain.db;
    const today = {
      ...scope.where,
      startsAt: { gte: new Date(period.from), lte: new Date(period.to) },
    };
    const [grouped, unpaid, next] = await Promise.all([
      db.appointment.groupBy({
        by: ['status'],
        where: today,
        _count: { _all: true },
      }),
      db.appointment.count({
        where: { ...today, status: 'COMPLETED', paidAt: null },
      }),
      db.appointment.findFirst({
        where: {
          ...scope.where,
          status: { in: ['SCHEDULED', 'CONFIRMED'] },
          startsAt: { gte: new Date() },
        },
        orderBy: { startsAt: 'asc' },
        include: {
          customer: { select: { name: true } },
          professional: { select: { name: true } },
        },
      }),
    ]);
    const count = (...statuses: string[]) =>
      grouped
        .filter((g) => statuses.includes(g.status))
        .reduce((sum, g) => sum + g._count._all, 0);
    return {
      /** Citas de hoy sin contar las canceladas. */
      today: count('SCHEDULED', 'CONFIRMED', 'COMPLETED', 'NO_SHOW'),
      pending: count('SCHEDULED', 'CONFIRMED'),
      completed: count('COMPLETED'),
      unpaid,
      next: next
        ? {
            startsAt: next.startsAt,
            customerName: next.customer.name,
            serviceName: next.serviceName,
            professionalName: next.professional.name,
          }
        : null,
    };
  }

  private async deliveries(scope: Scope) {
    const open = { ...scope.where, status: 'OPEN', delivery: true };
    const db = this.domain.db;
    const [pending, assigned, onTheWay] = await Promise.all([
      db.layaway.count({ where: { ...open, courierId: null } }),
      db.layaway.count({
        where: { ...open, courierId: { not: null }, onTheWayAt: null },
      }),
      db.layaway.count({ where: { ...open, onTheWayAt: { not: null } } }),
    ]);
    return { pending, assigned, onTheWay };
  }

  private async attendance(scope: Scope, zone: string) {
    const db = this.domain.db;
    const employees = await db.employee.findMany({
      where: { ...scope.where, archivedAt: null },
      select: { id: true },
    });
    const records = await db.attendance.groupBy({
      by: ['status'],
      where: {
        organizationId: scope.where.organizationId,
        day: dayKey(new Date(), zone),
        employeeId: { in: employees.map((e) => e.id) },
      },
      _count: { _all: true },
    });
    const late = await db.attendance.count({
      where: {
        organizationId: scope.where.organizationId,
        day: dayKey(new Date(), zone),
        employeeId: { in: employees.map((e) => e.id) },
        lateMinutes: { gt: 0 },
      },
    });
    const count = (status: string) =>
      records.find((r) => r.status === status)?._count._all ?? 0;
    const marked = records.reduce((sum, r) => sum + r._count._all, 0);
    return {
      employees: employees.length,
      present: count('PRESENT'),
      absent: count('ABSENT'),
      justified: count('JUSTIFIED'),
      notMarked: employees.length - marked,
      late,
    };
  }

  private async production(scope: Scope, period: { from: string; to: string }) {
    const sum = await this.domain.db.productionRun.aggregate({
      where: {
        ...scope.where,
        createdAt: { gte: new Date(period.from), lte: new Date(period.to) },
      },
      _count: { _all: true },
      _sum: { quantity: true },
    });
    return {
      runsToday: sum._count._all,
      unitsToday: sum._sum.quantity ?? new Prisma.Decimal(0),
    };
  }

  private async payables(organizationId: string) {
    const { total, overdue, items } =
      await this.suppliers.payablesOf(organizationId);
    return {
      total,
      overdue,
      suppliers: items.length,
      overdueSuppliers: items.filter((s) => s.overdue.gt(0)).length,
    };
  }
}
