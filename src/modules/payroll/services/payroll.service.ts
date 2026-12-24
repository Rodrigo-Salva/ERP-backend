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
import { AdjustmentInput, MonthQuery, PayInput } from '../dto/payroll.input';

const DAYS_PER_MONTH = 30;
const EXPENSE_CATEGORY = 'Sueldos';

type Db = Prisma.TransactionClient;

/** Planilla mensual: sueldo base − faltas ± bonos, adelantos y descuentos. */
@Injectable()
export class PayrollService {
  constructor(
    private readonly domain: DomainService,
    private readonly cash: CashService,
  ) {}

  private async precision(db: Db, org: string) {
    return (
      await db.organization.findUniqueOrThrow({
        where: { id: org },
        select: { moneyPrecision: true },
      })
    ).moneyPrecision;
  }

  /** Cifras del mes de un empleado: las congeladas si ya se pagó, o las vigentes. */
  private async figures(
    db: Db,
    org: string,
    employee: { id: string; baseSalary: Prisma.Decimal },
    month: string,
    precision: number,
  ) {
    const paid = await db.payslip.findFirst({
      where: { organizationId: org, employeeId: employee.id, month },
    });
    const adjustments = await db.payrollAdjustment.findMany({
      where: { organizationId: org, employeeId: employee.id, month },
      orderBy: { createdAt: 'asc' },
    });
    const attendance = await db.attendance.groupBy({
      by: ['status'],
      where: {
        organizationId: org,
        employeeId: employee.id,
        day: { startsWith: `${month}-` },
      },
      _count: { _all: true },
    });
    const late = await db.attendance.aggregate({
      where: {
        organizationId: org,
        employeeId: employee.id,
        day: { startsWith: `${month}-` },
        lateMinutes: { gt: 0 },
      },
      _count: { _all: true },
      _sum: { lateMinutes: true },
    });
    const lateDays = late._count._all;
    const lateMinutes = late._sum.lateMinutes ?? 0;
    const days = (status: string) =>
      attendance.find((a) => a.status === status)?._count._all ?? 0;
    const sum = (kind: string) =>
      adjustments
        .filter((a) => a.kind === kind)
        .reduce((total, a) => total.plus(a.amount), new Prisma.Decimal(0));

    if (paid)
      return {
        baseSalary: paid.baseSalary,
        absentDays: paid.absentDays,
        absenceDiscount: paid.absenceDiscount,
        bonuses: paid.bonuses,
        advances: paid.advances,
        deductions: paid.deductions,
        net: paid.net,
        paidAt: paid.paidAt,
        presentDays: days('PRESENT'),
        justifiedDays: days('JUSTIFIED'),
        lateDays,
        lateMinutes,
        adjustments,
      };
    const absentDays = days('ABSENT');
    const discount = Prisma.Decimal.min(
      employee.baseSalary,
      employee.baseSalary
        .div(DAYS_PER_MONTH)
        .mul(absentDays)
        .toDecimalPlaces(precision, Prisma.Decimal.ROUND_HALF_UP),
    );
    const bonuses = sum('BONUS');
    const advances = sum('ADVANCE');
    const deductions = sum('DEDUCTION');
    return {
      baseSalary: employee.baseSalary,
      absentDays,
      absenceDiscount: discount,
      bonuses,
      advances,
      deductions,
      net: employee.baseSalary
        .minus(discount)
        .plus(bonuses)
        .minus(advances)
        .minus(deductions),
      paidAt: null,
      presentDays: days('PRESENT'),
      justifiedDays: days('JUSTIFIED'),
      lateDays,
      lateMinutes,
      adjustments,
    };
  }

  async sheet(actor: Actor, query: MonthQuery) {
    await this.domain.authorize(this.domain.db, actor, 'manage');
    const org = actor.organizationId;
    const precision = await this.precision(this.domain.db, org);
    const scope = await this.domain.scope(actor);
    const monthStart = new Date(`${query.month}-01T00:00:00Z`);
    const employees = await this.domain.db.employee.findMany({
      where: {
        ...scope.where,
        // Quien se fue durante el mes (o ya cobró) sigue apareciendo para liquidarlo.
        OR: [
          { archivedAt: null },
          { archivedAt: { gte: monthStart } },
          { payslips: { some: { month: query.month } } },
        ],
      },
      orderBy: { name: 'asc' },
    });
    const items = [];
    for (const employee of employees)
      items.push({
        employeeId: employee.id,
        name: employee.name,
        position: employee.position,
        ...(await this.figures(
          this.domain.db,
          org,
          employee,
          query.month,
          precision,
        )),
      });
    const total = items.reduce(
      (sum, i) => sum.plus(i.net.gt(0) ? i.net : 0),
      new Prisma.Decimal(0),
    );
    return { month: query.month, totalNet: total, items };
  }

  private async assertUnpaid(
    tx: Db,
    org: string,
    employeeId: string,
    month: string,
  ) {
    if (
      await tx.payslip.findFirst({
        where: { organizationId: org, employeeId, month },
      })
    )
      throw new ConflictException('El sueldo de ese mes ya se pagó');
  }

  adjust(actor: Actor, body: AdjustmentInput) {
    return this.domain.run(
      actor,
      'manage',
      'payroll.adjust',
      body,
      async (tx) => {
        const org = actor.organizationId;
        const employee = await tx.employee.findFirst({
          where: { id: body.employeeId, organizationId: org },
        });
        if (!employee) throw new NotFoundException('Empleado no encontrado');
        await this.domain.authorize(tx, actor, 'manage', employee.branchId);
        await this.assertUnpaid(tx, org, body.employeeId, body.month);
        const amount = this.domain.money(
          body.amount,
          await this.precision(tx, org),
        );
        const created = await tx.payrollAdjustment.create({
          data: {
            organizationId: org,
            employeeId: body.employeeId,
            month: body.month,
            kind: body.kind,
            amount,
            note: body.note ?? null,
            actorId: actor.userId,
          },
        });
        await this.domain.audit(tx, actor, 'payroll.adjusted', created.id, {
          kind: body.kind,
          amount,
        });
        return created;
      },
    );
  }

  removeAdjustment(actor: Actor, id: string) {
    return this.domain.run(
      actor,
      'manage',
      'payroll.adjust-remove',
      { id },
      async (tx) => {
        const org = actor.organizationId;
        const found = await tx.payrollAdjustment.findFirst({
          where: { id, organizationId: org },
        });
        if (!found) throw new NotFoundException('Ajuste no encontrado');
        const owner = await tx.employee.findFirstOrThrow({
          where: { id: found.employeeId, organizationId: org },
        });
        await this.domain.authorize(tx, actor, 'manage', owner.branchId);
        await this.assertUnpaid(tx, org, found.employeeId, found.month);
        await tx.payrollAdjustment.delete({ where: { id } });
        await this.domain.audit(tx, actor, 'payroll.adjust-removed', id);
        return { id };
      },
    );
  }

  /** Paga el mes: congela las cifras y registra el gasto «Sueldos» por el neto. */
  pay(actor: Actor, body: PayInput) {
    return this.domain.run(actor, 'manage', 'payroll.pay', body, async (tx) => {
      const org = actor.organizationId;
      const employee = await tx.employee.findFirst({
        where: { id: body.employeeId, organizationId: org },
        include: { branch: { select: { timeZone: true } } },
      });
      if (!employee) throw new NotFoundException('Empleado no encontrado');
      await this.domain.authorize(tx, actor, 'manage', employee.branchId);
      // Al pagar se congelan faltas y ajustes: el mes tiene que haber terminado.
      if (
        body.month >= dayKey(new Date(), employee.branch.timeZone).slice(0, 7)
      )
        throw new BadRequestException(
          'El sueldo se paga cuando el mes termina',
        );
      // Evita pagar dos veces el mismo sueldo si llegan dos pedidos a la vez.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`payslip:${employee.id}:${body.month}`}, 0))`;
      await this.assertUnpaid(tx, org, employee.id, body.month);
      const precision = await this.precision(tx, org);
      const f = await this.figures(tx, org, employee, body.month, precision);
      if (f.net.lt(0))
        throw new ConflictException(
          'Los adelantos y descuentos superan el sueldo: corrige los ajustes antes de pagar',
        );
      let expenseId: string | null = null;
      if (f.net.gt(0)) {
        let category = await tx.expenseCategory.findFirst({
          where: { organizationId: org, name: EXPENSE_CATEGORY },
        });
        if (!category)
          category = await tx.expenseCategory.create({
            data: { organizationId: org, name: EXPENSE_CATEGORY },
          });
        else if (category.archivedAt)
          category = await tx.expenseCategory.update({
            where: { id: category.id },
            data: { archivedAt: null },
          });
        const expense = await this.cash.recordExpense(tx, actor, {
          branchId: employee.branchId,
          categoryId: category.id,
          amount: f.net.toFixed(),
          description: `Sueldo ${body.month} · ${employee.name}`,
          occurredAt: new Date().toISOString(),
        });
        expenseId = expense.id;
      }
      const payslip = await tx.payslip.create({
        data: {
          organizationId: org,
          employeeId: employee.id,
          month: body.month,
          baseSalary: f.baseSalary,
          absentDays: f.absentDays,
          absenceDiscount: f.absenceDiscount,
          bonuses: f.bonuses,
          advances: f.advances,
          deductions: f.deductions,
          net: f.net,
          expenseId,
          actorId: actor.userId,
        },
      });
      await this.domain.audit(tx, actor, 'payroll.paid', payslip.id, {
        month: body.month,
        net: f.net,
      });
      return payslip;
    });
  }
}
