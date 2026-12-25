import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Actor, DomainService } from '../../../common/domain/domain.service';
import { dayKey, localClock, zonedTime } from '../../../common/domain/time';
import { Prisma } from '../../../generated/prisma/client';
import { ClockInput, DayQuery, MarkInput } from '../dto/payroll.input';
import {
  lateMinutes,
  overtimeMinutes,
  weekdayOf,
  type ShiftPlan,
} from '../domain/shifts';

/** Asistencia diaria: marcar entrada y salida, o anotar una falta (justificada o no). */
@Injectable()
export class AttendanceService {
  constructor(private readonly domain: DomainService) {}

  /** Empleado activo de una sucursal a la que el usuario tiene acceso, con la zona horaria de su sede. */
  private async employee(
    tx: Prisma.TransactionClient,
    actor: Actor,
    id: string,
  ) {
    const found = await tx.employee.findFirst({
      where: { id, organizationId: actor.organizationId, archivedAt: null },
      include: { branch: { select: { timeZone: true } } },
    });
    if (!found) throw new NotFoundException('Empleado no encontrado');
    await this.domain.authorize(tx, actor, 'manage', found.branchId);
    return found;
  }

  /** Tardanza y horas extra de un día, medidas contra el turno que le tocaba ese día de la semana. */
  private measure(
    employee: ShiftPlan,
    day: string,
    checkIn: Date | null,
    checkOut: Date | null,
    timeZone: string,
  ) {
    // Una salida después de medianoche cuenta como minutos de más sobre el mismo día.
    const minutes = (date: Date | null) => {
      if (!date) return null;
      const clock = localClock(date, timeZone);
      return clock.minutes + (clock.day > day ? 1440 : 0);
    };
    const weekday = weekdayOf(day);
    const inMinutes = minutes(checkIn);
    return {
      lateMinutes: lateMinutes(employee, weekday, inMinutes),
      overtimeMinutes: overtimeMinutes(
        employee,
        weekday,
        inMinutes,
        minutes(checkOut),
      ),
    };
  }

  /** Un mes ya pagado no se toca: sus cifras quedaron congeladas. */
  private async assertOpen(
    tx: Prisma.TransactionClient,
    org: string,
    employeeId: string,
    day: string,
  ) {
    if (
      await tx.payslip.findFirst({
        where: {
          organizationId: org,
          employeeId,
          month: day.slice(0, 7),
        },
      })
    )
      throw new ConflictException(
        'El sueldo de ese mes ya se pagó: la asistencia no se puede cambiar',
      );
  }

  /** Todos los empleados activos con lo que se anotó ese día (hoy, por defecto). */
  async day(actor: Actor, query: DayQuery) {
    await this.domain.authorize(this.domain.db, actor, 'manage');
    const scope = await this.domain.scope(actor);
    const employees = await this.domain.db.employee.findMany({
      where: { ...scope.where, archivedAt: null },
      orderBy: { name: 'asc' },
    });
    const org = await this.domain.db.organization.findUniqueOrThrow({
      where: { id: actor.organizationId },
      select: { timeZone: true },
    });
    const day = query.day ?? dayKey(new Date(), org.timeZone);
    const records = await this.domain.db.attendance.findMany({
      where: {
        organizationId: actor.organizationId,
        day,
        employeeId: { in: employees.map((e) => e.id) },
      },
    });
    const byEmployee = new Map(records.map((r) => [r.employeeId, r]));
    return {
      day,
      items: employees.map((e) => ({
        employeeId: e.id,
        name: e.name,
        position: e.position,
        record: byEmployee.get(e.id) ?? null,
      })),
    };
  }

  checkIn(actor: Actor, body: ClockInput) {
    return this.domain.run(
      actor,
      'manage',
      'attendance.check-in',
      body,
      async (tx) => {
        const employee = await this.employee(tx, actor, body.employeeId);
        const day = dayKey(new Date(), employee.branch.timeZone);
        await this.assertOpen(tx, actor.organizationId, employee.id, day);
        const existing = await tx.attendance.findFirst({
          where: {
            organizationId: actor.organizationId,
            employeeId: employee.id,
            day,
          },
        });
        if (existing)
          throw new ConflictException(
            existing.status === 'PRESENT'
              ? 'Ya marcó su entrada hoy'
              : 'Hoy ya está anotado como falta',
          );
        const now = new Date();
        const created = await tx.attendance.create({
          data: {
            organizationId: actor.organizationId,
            employeeId: employee.id,
            day,
            status: 'PRESENT',
            checkIn: now,
            ...this.measure(employee, day, now, null, employee.branch.timeZone),
          },
        });
        await this.domain.audit(tx, actor, 'attendance.check-in', created.id);
        return created;
      },
    );
  }

  checkOut(actor: Actor, body: ClockInput) {
    return this.domain.run(
      actor,
      'manage',
      'attendance.check-out',
      body,
      async (tx) => {
        const employee = await this.employee(tx, actor, body.employeeId);
        const day = dayKey(new Date(), employee.branch.timeZone);
        const record = await tx.attendance.findFirst({
          where: {
            organizationId: actor.organizationId,
            employeeId: employee.id,
            day,
            status: 'PRESENT',
          },
        });
        if (!record?.checkIn)
          throw new ConflictException('Hoy no marcó su entrada');
        if (record.checkOut) throw new ConflictException('Ya marcó su salida');
        const out = new Date();
        const updated = await tx.attendance.update({
          where: { id: record.id },
          data: {
            checkOut: out,
            ...this.measure(
              employee,
              day,
              record.checkIn,
              out,
              employee.branch.timeZone,
            ),
          },
        });
        await this.domain.audit(tx, actor, 'attendance.check-out', record.id);
        return updated;
      },
    );
  }

  /** Anota o corrige un día (también pasado): presente con horas, falta o falta justificada. */
  mark(actor: Actor, body: MarkInput) {
    return this.domain.run(
      actor,
      'manage',
      'attendance.mark',
      body,
      async (tx) => {
        const employee = await this.employee(tx, actor, body.employeeId);
        const today = dayKey(new Date(), employee.branch.timeZone);
        if (body.day > today)
          throw new BadRequestException('No se puede anotar un día futuro');
        await this.assertOpen(tx, actor.organizationId, employee.id, body.day);
        const zone = employee.branch.timeZone;
        const checkIn = body.checkIn
          ? zonedTime(zone, body.day, body.checkIn)
          : null;
        const checkOut = body.checkOut
          ? zonedTime(zone, body.day, body.checkOut)
          : null;
        const data = {
          status: body.status,
          checkIn,
          checkOut,
          ...this.measure(employee, body.day, checkIn, checkOut, zone),
          note: body.note ?? null,
        };
        const result = await tx.attendance.upsert({
          where: {
            organizationId_employeeId_day: {
              organizationId: actor.organizationId,
              employeeId: employee.id,
              day: body.day,
            },
          },
          create: {
            ...data,
            organizationId: actor.organizationId,
            employeeId: employee.id,
            day: body.day,
          },
          update: data,
        });
        await this.domain.audit(tx, actor, 'attendance.marked', result.id, {
          status: body.status,
          day: body.day,
        });
        return result;
      },
    );
  }
}
