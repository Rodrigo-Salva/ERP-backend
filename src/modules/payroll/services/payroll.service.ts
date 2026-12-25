import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Actor, DomainService } from '../../../common/domain/domain.service';
import { dayBounds, dayKey } from '../../../common/domain/time';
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
  /**
   * Comisión del mes: % sobre lo cobrado por las citas que atendió su profesional vinculado
   * y por las ventas que registró su usuario vinculado (sin repetir las citas), neto de devoluciones.
   */
  private async commission(
    db: Db,
    org: string,
    employee: {
      commissionRate: Prisma.Decimal;
      professionalId: string | null;
      userId: string | null;
      branch: { timeZone: string };
    },
    month: string,
    precision: number,
  ) {
    const zero = new Prisma.Decimal(0);
    if (employee.commissionRate.lte(0)) return { base: zero, commission: zero };
    const [year, mon] = month.split('-').map(Number) as [number, number];
    const last = new Date(Date.UTC(year, mon, 0)).getUTCDate();
    const bounds = dayBounds(
      employee.branch.timeZone,
      `${month}-01`,
      `${month}-${String(last).padStart(2, '0')}`,
    );
    const range = { gte: new Date(bounds.from!), lte: new Date(bounds.to!) };
    const sales: Array<{ id: string; total: Prisma.Decimal }> = [];
    let base = zero;
    if (employee.professionalId) {
      const done = await db.appointment.findMany({
        where: {
          organizationId: org,
          professionalId: employee.professionalId,
          status: 'COMPLETED',
          paidAt: range,
        },
        select: {
          saleId: true,
          paidAmount: true,
          sale: { select: { id: true, total: true } },
        },
      });
      for (const a of done) {
        if (a.sale) sales.push(a.sale);
        // Citas cobradas antes de existir las ventas de servicios: cuenta lo cobrado.
        else base = base.plus(a.paidAmount ?? 0);
      }
    }
    if (employee.userId)
      sales.push(
        ...(await db.sale.findMany({
          where: {
            organizationId: org,
            actorId: employee.userId,
            // Con devoluciones la venta cambia de estado, pero sigue contando por su neto.
            status: { in: ['CONFIRMED', 'PARTIAL_RETURN', 'RETURNED'] },
            confirmedAt: range,
            appointments: { none: {} },
          },
          select: { id: true, total: true },
        })),
      );
    if (sales.length) {
      const returned = await db.saleReturn.groupBy({
        by: ['saleId'],
        where: { organizationId: org, saleId: { in: sales.map((s) => s.id) } },
        _sum: { total: true },
      });
      const back = new Map(
        returned.map((r) => [r.saleId, r._sum.total ?? zero]),
      );
      const seen = new Set<string>();
      for (const sale of sales) {
        if (seen.has(sale.id)) continue;
        seen.add(sale.id);
        base = base.plus(
          Prisma.Decimal.max(zero, sale.total.minus(back.get(sale.id) ?? zero)),
        );
      }
    }
    return {
      base,
      commission: base
        .mul(employee.commissionRate)
        .div(100)
        .toDecimalPlaces(precision, Prisma.Decimal.ROUND_HALF_UP),
    };
  }

  private async figures(
    db: Db,
    org: string,
    employee: {
      id: string;
      baseSalary: Prisma.Decimal;
      commissionRate: Prisma.Decimal;
      overtimeMultiplier: Prisma.Decimal;
      dailyHours: Prisma.Decimal;
      professionalId: string | null;
      userId: string | null;
      branch: { timeZone: string };
    },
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
    const worked = await db.attendance.aggregate({
      where: {
        organizationId: org,
        employeeId: employee.id,
        day: { startsWith: `${month}-` },
      },
      _sum: { overtimeMinutes: true },
    });
    const overtimeMinutes = worked._sum.overtimeMinutes ?? 0;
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
        commission: paid.commission,
        commissionBase: paid.commissionBase,
        overtime: paid.overtime,
        overtimeMinutes: paid.overtimeMinutes,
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
    const { base: commissionBase, commission } = await this.commission(
      db,
      org,
      employee,
      month,
      precision,
    );
    // Una hora de trabajo vale el sueldo entre los días del mes y las horas de la jornada.
    const overtime = employee.overtimeMultiplier.gt(0)
      ? employee.baseSalary
          .div(DAYS_PER_MONTH)
          .div(employee.dailyHours)
          .mul(overtimeMinutes)
          .div(60)
          .mul(employee.overtimeMultiplier)
          .toDecimalPlaces(precision, Prisma.Decimal.ROUND_HALF_UP)
      : new Prisma.Decimal(0);
    const advances = sum('ADVANCE');
    const deductions = sum('DEDUCTION');
    return {
      baseSalary: employee.baseSalary,
      absentDays,
      absenceDiscount: discount,
      bonuses,
      commission,
      commissionBase,
      overtime,
      overtimeMinutes,
      advances,
      deductions,
      net: employee.baseSalary
        .minus(discount)
        .plus(bonuses)
        .plus(commission)
        .plus(overtime)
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
      include: { branch: { select: { timeZone: true } } },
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
          commission: f.commission,
          commissionBase: f.commissionBase,
          overtime: f.overtime,
          overtimeMinutes: f.overtimeMinutes,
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
