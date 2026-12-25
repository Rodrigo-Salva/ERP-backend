import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Actor, DomainService } from '../../../common/domain/domain.service';
import { dayBounds, localClock, zonedTime } from '../../../common/domain/time';
import { Prisma } from '../../../generated/prisma/client';
import { CashService } from '../../cash/services/cash.service';
import { SalesService } from '../../sales/services/sales.service';
import { WhatsappNotifierService } from '../../whatsapp/services/whatsapp-notifier.service';
import {
  AppointmentInput,
  AppointmentQuery,
  AvailabilityQuery,
  CancelInput,
  ChargeInput,
  RescheduleInput,
} from '../dto/appointments.input';

const ACTIVE = ['SCHEDULED', 'CONFIRMED'];
/** Cada cuántos minutos se ofrece un horario libre. */
const STEP_MIN = 15;
const toMinutes = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number) as [number, number];
  return h * 60 + m;
};
const label = (minutes: number) =>
  `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

interface Hours {
  workStart: string;
  workEnd: string;
  workDays: number[];
}

/** Agenda: horarios libres, citas y sus estados. */
@Injectable()
export class AppointmentsService {
  constructor(
    private readonly domain: DomainService,
    private readonly cash: CashService,
    private readonly sales: SalesService,
    private readonly whatsapp: WhatsappNotifierService,
  ) {}

  private async zone(
    db: Prisma.TransactionClient,
    org: string,
    branchId: string,
  ) {
    const branch = await db.branch.findFirstOrThrow({
      where: { id: branchId, organizationId: org },
      select: { timeZone: true },
    });
    return branch.timeZone;
  }

  /** ¿Cabe la cita en el horario de trabajo (mismo día, día laborable)? */
  private fitsWorkingHours(
    hours: Hours,
    timeZone: string,
    startsAt: Date,
    endsAt: Date,
  ): boolean {
    const start = localClock(startsAt, timeZone);
    const end = localClock(new Date(endsAt.getTime() - 1), timeZone);
    return (
      start.day === end.day &&
      hours.workDays.includes(start.weekday) &&
      start.minutes >= toMinutes(hours.workStart) &&
      end.minutes < toMinutes(hours.workEnd)
    );
  }

  async availability(actor: Actor, q: AvailabilityQuery) {
    await this.domain.authorize(this.domain.db, actor, 'sell');
    const [professional, service] = await Promise.all([
      this.domain.db.professional.findFirst({
        where: {
          id: q.professionalId,
          organizationId: actor.organizationId,
          archivedAt: null,
        },
      }),
      this.domain.db.service.findFirst({
        where: {
          id: q.serviceId,
          organizationId: actor.organizationId,
          archivedAt: null,
        },
      }),
    ]);
    if (!professional) throw new NotFoundException('Profesional no encontrado');
    if (!service) throw new NotFoundException('Servicio no encontrado');
    await this.domain.scope(actor, professional.branchId);
    const timeZone = await this.zone(
      this.domain.db,
      actor.organizationId,
      professional.branchId,
    );

    const open = zonedTime(timeZone, q.day, professional.workStart);
    const close = zonedTime(timeZone, q.day, professional.workEnd);
    const weekday = localClock(open, timeZone).weekday;
    if (!professional.workDays.includes(weekday))
      return { timeZone, slots: [] };

    const busy = await this.domain.db.appointment.findMany({
      where: {
        organizationId: actor.organizationId,
        professionalId: professional.id,
        status: { in: ACTIVE },
        startsAt: { lt: close },
        endsAt: { gt: open },
        ...(q.exceptId ? { id: { not: q.exceptId } } : {}),
      },
      select: { startsAt: true, endsAt: true },
    });
    const length = service.durationMin * 60_000;
    const now = Date.now();
    const slots: Array<{ startsAt: string; label: string }> = [];
    for (
      let at = open.getTime();
      at + length <= close.getTime();
      at += STEP_MIN * 60_000
    ) {
      if (at < now) continue;
      const end = at + length;
      if (
        busy.some((b) => b.startsAt.getTime() < end && b.endsAt.getTime() > at)
      )
        continue;
      slots.push({
        startsAt: new Date(at).toISOString(),
        label: label(localClock(new Date(at), timeZone).minutes),
      });
    }
    return { timeZone, slots };
  }

  async list(actor: Actor, q: AppointmentQuery) {
    await this.domain.authorize(this.domain.db, actor, 'sell');
    const scope = await this.domain.scope(actor, q.branchId);
    const org = await this.domain.db.organization.findUniqueOrThrow({
      where: { id: actor.organizationId },
      select: { timeZone: true },
    });
    const timeZone = q.branchId
      ? await this.zone(this.domain.db, actor.organizationId, q.branchId)
      : org.timeZone;
    const bounds = dayBounds(timeZone, q.fromDay, q.toDay);
    const items = await this.domain.db.appointment.findMany({
      where: {
        ...scope.where,
        startsAt: { gte: new Date(bounds.from!), lte: new Date(bounds.to!) },
        ...(q.professionalId ? { professionalId: q.professionalId } : {}),
        ...(q.status ? { status: q.status } : {}),
      },
      include: {
        customer: { select: { name: true, phone: true } },
        professional: { select: { name: true } },
      },
      orderBy: { startsAt: 'asc' },
      take: 500,
    });
    // Recibo de la venta y si ya se devolvió o anuló (el dinero volvió al cliente).
    const sales = new Map(
      (
        await this.domain.db.sale.findMany({
          where: {
            organizationId: actor.organizationId,
            id: { in: items.flatMap((i) => (i.saleId ? [i.saleId] : [])) },
          },
          select: {
            id: true,
            folio: true,
            status: true,
            lines: { select: { quantity: true, returned: true } },
          },
        })
      ).map((sale) => [sale.id, sale]),
    );
    return {
      timeZone,
      items: items.map(({ customer, professional, ...a }) => {
        const sale = a.saleId ? sales.get(a.saleId) : undefined;
        return {
          ...a,
          customerName: customer.name,
          customerPhone: customer.phone,
          professionalName: professional.name,
          folio: sale?.folio ?? null,
          refunded: sale
            ? sale.status === 'CANCELLED' ||
              (sale.lines.length > 0 &&
                sale.lines.every((l) => l.returned.gte(l.quantity)))
            : false,
        };
      }),
    };
  }

  /** Valida que haya lugar y reserva el turno del profesional mientras dura la transacción. */
  private async reserve(
    tx: Prisma.TransactionClient,
    org: string,
    professional: Hours & { id: string; branchId: string },
    startsAt: Date,
    endsAt: Date,
    exceptId?: string,
  ) {
    if (startsAt.getTime() < Date.now() - 60_000)
      throw new BadRequestException(
        'La cita debe ser a una hora que aún no pasó',
      );
    const timeZone = await this.zone(tx, org, professional.branchId);
    if (!this.fitsWorkingHours(professional, timeZone, startsAt, endsAt))
      throw new ConflictException(
        'Esa hora está fuera del horario de trabajo del profesional',
      );
    // Evita que dos citas simultáneas del mismo profesional pasen la comprobación a la vez.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${professional.id}, 0))`;
    const clash = await tx.appointment.count({
      where: {
        organizationId: org,
        professionalId: professional.id,
        status: { in: ACTIVE },
        startsAt: { lt: endsAt },
        endsAt: { gt: startsAt },
        ...(exceptId ? { id: { not: exceptId } } : {}),
      },
    });
    if (clash > 0) throw new ConflictException('Ese horario ya está ocupado');
  }

  async create(actor: Actor, body: AppointmentInput) {
    const professional = await this.domain.db.professional.findFirst({
      where: {
        id: body.professionalId,
        organizationId: actor.organizationId,
        archivedAt: null,
      },
    });
    if (!professional) throw new NotFoundException('Profesional no encontrado');
    return this.domain.run(
      actor,
      'sell',
      'appointment.create',
      body,
      async (tx) => {
        const [service, customer] = await Promise.all([
          tx.service.findFirst({
            where: {
              id: body.serviceId,
              organizationId: actor.organizationId,
              archivedAt: null,
            },
          }),
          tx.customer.findFirst({
            where: {
              id: body.customerId,
              organizationId: actor.organizationId,
              archivedAt: null,
            },
          }),
        ]);
        if (!service) throw new NotFoundException('Servicio no encontrado');
        if (!customer) throw new NotFoundException('Cliente no encontrado');
        const startsAt = new Date(body.startsAt);
        const endsAt = new Date(
          startsAt.getTime() + service.durationMin * 60_000,
        );
        await this.reserve(
          tx,
          actor.organizationId,
          professional,
          startsAt,
          endsAt,
        );
        const appointment = await tx.appointment.create({
          data: {
            organizationId: actor.organizationId,
            branchId: professional.branchId,
            customerId: customer.id,
            professionalId: professional.id,
            serviceId: service.id,
            actorId: actor.userId,
            startsAt,
            endsAt,
            serviceName: service.name,
            price: service.price,
            note: body.note ?? null,
          },
        });
        await this.domain.audit(
          tx,
          actor,
          'appointment.created',
          appointment.id,
        );
        return appointment;
      },
      { branchId: professional.branchId },
    );
  }

  private async existing(actor: Actor, id: string) {
    const found = await this.domain.db.appointment.findFirst({
      where: { id, organizationId: actor.organizationId },
    });
    if (!found) throw new NotFoundException('Cita no encontrada');
    return found;
  }

  private async change(
    actor: Actor,
    id: string,
    operation: string,
    from: string[],
    data: Prisma.AppointmentUncheckedUpdateInput,
    event: string,
    check?: (a: { startsAt: Date }) => void,
  ) {
    const found = await this.existing(actor, id);
    return this.domain.run(
      actor,
      'sell',
      `appointment.${operation}:${id}`,
      data,
      async (tx) => {
        const current = await tx.appointment.findFirstOrThrow({
          where: { id, organizationId: actor.organizationId },
        });
        if (!from.includes(current.status))
          throw new ConflictException(
            'La cita ya no admite este cambio por su estado',
          );
        check?.(current);
        const updated = await tx.appointment.update({ where: { id }, data });
        await this.domain.audit(tx, actor, event, id);
        return updated;
      },
      { branchId: found.branchId },
    );
  }

  confirm(actor: Actor, id: string) {
    return this.change(
      actor,
      id,
      'confirm',
      ['SCHEDULED'],
      { status: 'CONFIRMED' },
      'appointment.confirmed',
    );
  }

  complete(actor: Actor, id: string) {
    return this.change(
      actor,
      id,
      'complete',
      ACTIVE,
      { status: 'COMPLETED' },
      'appointment.completed',
    );
  }

  cancel(actor: Actor, id: string, body: CancelInput) {
    return this.change(
      actor,
      id,
      'cancel',
      ACTIVE,
      { status: 'CANCELLED', cancelReason: body.reason ?? null },
      'appointment.cancelled',
    );
  }

  /**
   * Cobra la cita: el efectivo entra a la caja abierta y cualquier otro medio queda anotado.
   * Cobrar también la da por atendida. No genera una venta del punto de venta.
   */
  /** Artículo "de servicio" con el que se factura; se crea al cobrar la primera cita del servicio. */
  private async serviceVariant(
    tx: Prisma.TransactionClient,
    actor: Actor,
    serviceId: string,
  ) {
    // Se bloquea el servicio para que dos cobros a la vez no creen dos artículos.
    await tx.$queryRaw`SELECT id FROM "Service" WHERE id=${serviceId}::uuid AND "organizationId"=${actor.organizationId}::uuid FOR UPDATE`;
    const service = await tx.service.findFirstOrThrow({
      where: { id: serviceId, organizationId: actor.organizationId },
    });
    if (service.variantId) return { service, variantId: service.variantId };
    const unit = await tx.unitOfMeasure.upsert({
      where: {
        organizationId_code: {
          organizationId: actor.organizationId,
          code: 'SERVICIO',
        },
      },
      create: {
        organizationId: actor.organizationId,
        code: 'SERVICIO',
        name: 'Servicio',
        precision: 0,
      },
      update: {},
    });
    const product = await tx.product.create({
      data: {
        organizationId: actor.organizationId,
        name: service.name,
        unitId: unit.id,
        isService: true,
      },
    });
    const variant = await tx.productVariant.create({
      data: {
        organizationId: actor.organizationId,
        productId: product.id,
        sku: `SERV-${service.id.slice(0, 8).toUpperCase()}`,
        cost: new Prisma.Decimal(0),
        price: service.price,
      },
    });
    await tx.service.update({
      where: { id: service.id },
      data: { variantId: variant.id },
    });
    return { service, variantId: variant.id };
  }

  /** Cobra la cita como una venta real: recibo, caja, reportes y anulación como cualquier venta. */
  async charge(actor: Actor, id: string, body: ChargeInput, key?: string) {
    const found = await this.existing(actor, id);
    const charged = await this.domain.run(
      actor,
      'sell',
      `appointment.charge:${id}`,
      body,
      async (tx, member) => {
        const current = await tx.appointment.findFirstOrThrow({
          where: { id, organizationId: actor.organizationId },
        });
        if (current.paidAt)
          throw new ConflictException('Esta cita ya se cobró');
        if (!['SCHEDULED', 'CONFIRMED', 'COMPLETED'].includes(current.status))
          throw new ConflictException(
            'No se puede cobrar una cita cancelada o a la que no asistieron',
          );
        if (body.amount && new Prisma.Decimal(body.amount).lte(0))
          throw new BadRequestException(
            'El monto recibido debe ser mayor que cero',
          );
        const session = await this.cash.session(tx, actor, body.cashSessionId);
        if (session.branchId !== current.branchId)
          throw new BadRequestException(
            'La caja pertenece a otra sucursal que la cita',
          );
        const warehouse = await tx.warehouse.findFirst({
          where: {
            organizationId: actor.organizationId,
            branchId: current.branchId,
            archivedAt: null,
          },
          orderBy: { createdAt: 'asc' },
        });
        if (!warehouse)
          throw new ConflictException('La sucursal no tiene un almacén activo');
        const { service, variantId } = await this.serviceVariant(
          tx,
          actor,
          current.serviceId,
        );
        // La venta usa el precio acordado al agendar, aunque el servicio haya cambiado de precio.
        await tx.productVariant.update({
          where: { id: variantId },
          data: { price: current.price },
        });
        const draft = await this.sales.createIn(tx, actor, member, {
          warehouseId: warehouse.id,
          cashSessionId: session.id,
          customerId: current.customerId,
          lines: [
            {
              variantId,
              quantity: '1',
              discountRate: body.discountRate,
            },
          ],
        });
        if (new Prisma.Decimal(draft.total).lte(0))
          throw new BadRequestException('El cobro debe ser mayor que cero');
        const sale = await this.sales.confirmIn(tx, actor, member, draft.id, {
          payments: [
            {
              methodId: body.methodId,
              amount: body.amount ?? draft.total.toString(),
              reference: body.reference,
            },
          ],
        });
        // La próxima cita del servicio parte otra vez de su precio actual.
        await tx.productVariant.update({
          where: { id: variantId },
          data: { price: service.price },
        });
        const payment = sale.payments[0]!;
        const updated = await tx.appointment.update({
          where: { id },
          data: {
            status: 'COMPLETED',
            paidAt: new Date(),
            paidAmount: sale.total,
            paymentMethodId: payment.methodId,
            paymentMethodName: payment.methodName,
            paymentReference: body.reference ?? null,
            saleId: sale.id,
          },
        });
        await this.domain.audit(tx, actor, 'appointment.charged', id, {
          saleId: sale.id,
          total: sale.total,
          method: payment.methodName,
        });
        return { ...updated, folio: sale.folio };
      },
      { branchId: found.branchId, idempotent: true, key },
    );
    if (charged.saleId) await this.whatsapp.saleReceipt(actor, charged.saleId);
    return charged;
  }

  noShow(actor: Actor, id: string) {
    return this.change(
      actor,
      id,
      'no-show',
      ACTIVE,
      { status: 'NO_SHOW' },
      'appointment.no_show',
      (a) => {
        if (a.startsAt.getTime() > Date.now())
          throw new ConflictException('Aún no llegó la hora de la cita');
      },
    );
  }

  async reschedule(actor: Actor, id: string, body: RescheduleInput) {
    const found = await this.existing(actor, id);
    return this.domain.run(
      actor,
      'sell',
      `appointment.reschedule:${id}`,
      body,
      async (tx) => {
        const current = await tx.appointment.findFirstOrThrow({
          where: { id, organizationId: actor.organizationId },
        });
        if (!ACTIVE.includes(current.status))
          throw new ConflictException(
            'La cita ya no admite este cambio por su estado',
          );
        const professional = await tx.professional.findFirst({
          where: {
            id: body.professionalId ?? current.professionalId,
            organizationId: actor.organizationId,
            archivedAt: null,
          },
        });
        if (!professional)
          throw new NotFoundException('Profesional no encontrado');
        if (professional.branchId !== current.branchId)
          throw new ConflictException('El profesional es de otra sucursal');
        const startsAt = new Date(body.startsAt);
        const endsAt = new Date(
          startsAt.getTime() +
            (current.endsAt.getTime() - current.startsAt.getTime()),
        );
        await this.reserve(
          tx,
          actor.organizationId,
          professional,
          startsAt,
          endsAt,
          id,
        );
        const updated = await tx.appointment.update({
          where: { id },
          data: {
            startsAt,
            endsAt,
            professionalId: professional.id,
            // Al mover la cita hay que volver a confirmarla con el cliente.
            status: 'SCHEDULED',
          },
        });
        await this.domain.audit(tx, actor, 'appointment.rescheduled', id, {
          from: current.startsAt,
          to: startsAt,
        });
        return updated;
      },
      { branchId: found.branchId },
    );
  }
}
