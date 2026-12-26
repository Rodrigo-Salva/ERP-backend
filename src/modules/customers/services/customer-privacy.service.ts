import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Actor, DomainService } from '../../../common/domain/domain.service';

/**
 * Derechos sobre datos personales: entregar todo lo que la tienda guarda de un cliente y borrar
 * sus datos de identidad sin romper el historial contable (las ventas se conservan, sin nombre).
 */
@Injectable()
export class CustomerPrivacyService {
  constructor(private readonly domain: DomainService) {}

  private async find(actor: Actor, id: string) {
    const customer = await this.domain.db.customer.findFirst({
      where: { id, organizationId: actor.organizationId },
    });
    if (!customer) throw new NotFoundException('Cliente no encontrado');
    return customer;
  }

  /** Todo lo que el sistema guarda de la persona, listo para entregárselo. */
  async export(actor: Actor, id: string) {
    await this.domain.authorize(this.domain.db, actor, 'manage');
    const customer = await this.find(actor, id);
    const organizationId = actor.organizationId;
    const [sales, payments, quotes, layaways, appointments, messages] =
      await Promise.all([
        this.domain.db.sale.findMany({
          where: { organizationId, customerId: id, confirmedAt: { not: null } },
          orderBy: { confirmedAt: 'asc' },
          include: { lines: true, payments: true },
        }),
        this.domain.db.customerPayment.findMany({
          where: { organizationId, customerId: id },
          orderBy: { createdAt: 'asc' },
        }),
        this.domain.db.quote.findMany({
          where: { organizationId, customerId: id },
          orderBy: { createdAt: 'asc' },
        }),
        this.domain.db.layaway.findMany({
          where: { organizationId, customerId: id },
          orderBy: { createdAt: 'asc' },
        }),
        this.domain.db.appointment.findMany({
          where: { organizationId, customerId: id },
          orderBy: { createdAt: 'asc' },
        }),
        this.domain.db.whatsappNotification.findMany({
          where: { organizationId, customerId: id },
          orderBy: { createdAt: 'asc' },
          select: { kind: true, status: true, createdAt: true },
        }),
      ]);
    const [balance, rewards] = await Promise.all([
      this.domain.customerBalance(this.domain.db, organizationId, id),
      this.domain.customerRewards(this.domain.db, organizationId, id),
    ]);
    await this.domain.audit(this.domain.db, actor, 'customer.exported', id);
    return {
      exportedAt: new Date(),
      customer: {
        id: customer.id,
        name: customer.name,
        email: customer.email,
        phone: customer.phone,
        birthday: customer.birthday,
        whatsappOptIn: customer.whatsappOptIn,
        consentAt: customer.consentAt,
        createdAt: customer.createdAt,
        archivedAt: customer.archivedAt,
        anonymizedAt: customer.anonymizedAt,
        creditLimit: customer.creditLimit,
        discountRate: customer.discountRate,
        wholesale: customer.wholesale,
      },
      balance,
      rewards,
      sales: sales.map((s) => ({
        folio: s.folio,
        confirmedAt: s.confirmedAt,
        status: s.status,
        total: s.total,
        credit: s.credit,
        lines: s.lines.map((l) => ({
          sku: l.sku,
          name: l.name,
          quantity: l.quantity,
          price: l.price,
          total: l.total,
        })),
        payments: s.payments.map((p) => ({
          method: p.methodName,
          amount: p.amount,
        })),
      })),
      payments: payments.map((p) => ({
        createdAt: p.createdAt,
        amount: p.amount,
      })),
      quotes: quotes.map((q) => ({
        folio: q.folio,
        createdAt: q.createdAt,
        total: q.total,
        acceptedAt: q.acceptedAt,
      })),
      layaways: layaways.map((l) => ({
        createdAt: l.createdAt,
        status: l.status,
        total: l.total,
        address: l.address,
        note: l.note,
      })),
      appointments: appointments.map((a) => ({
        createdAt: a.createdAt,
        serviceName: a.serviceName,
        status: a.status,
        note: a.note,
      })),
      messages,
    };
  }

  /**
   * Borra los datos de identidad del cliente. Se conservan las ventas y los pagos (son
   * registros contables) pero ya no se sabe de quién eran. No se puede deshacer.
   */
  anonymize(actor: Actor, id: string, reason: string) {
    return this.domain.run(
      actor,
      'manage',
      'customer.anonymize',
      { id, reason },
      async (tx) => {
        const organizationId = actor.organizationId;
        const customer = await tx.customer.findFirst({
          where: { id, organizationId },
        });
        if (!customer) throw new NotFoundException('Cliente no encontrado');
        if (customer.anonymizedAt)
          throw new ConflictException(
            'Los datos de este cliente ya se borraron',
          );
        if ((await this.domain.customerBalance(tx, organizationId, id)).gt(0))
          throw new ConflictException(
            'El cliente tiene deuda pendiente: cóbrala o perdónala antes de borrar sus datos',
          );
        if (
          await tx.layaway.findFirst({
            where: { organizationId, customerId: id, status: 'OPEN' },
          })
        )
          throw new ConflictException(
            'El cliente tiene un separado abierto: entrégalo o cancélalo primero',
          );
        const now = new Date();
        await tx.customer.update({
          where: { organizationId_id: { organizationId, id } },
          data: {
            name: 'Cliente anónimo',
            email: null,
            phone: null,
            birthday: null,
            whatsappOptIn: false,
            creditLimit: null,
            groupId: null,
            archivedAt: customer.archivedAt ?? now,
            anonymizedAt: now,
          },
        });
        // Direcciones y notas libres pueden tener datos de la persona.
        await tx.layaway.updateMany({
          where: { organizationId, customerId: id },
          data: { address: null, note: null },
        });
        await tx.appointment.updateMany({
          where: { organizationId, customerId: id },
          data: { note: null },
        });
        // El motivo se guarda; los datos borrados, no.
        await this.domain.audit(tx, actor, 'customer.anonymized', id, {
          reason,
        });
        return { id, anonymizedAt: now };
      },
    );
  }

  /**
   * Une una ficha duplicada con la que se queda: todas sus ventas, abonos, cotizaciones,
   * separados, citas, planes y avisos pasan a la ficha destino (deuda y puntos se suman solos,
   * porque se calculan sobre esos registros). La ficha duplicada queda archivada.
   */
  merge(actor: Actor, id: string, intoId: string) {
    return this.domain.run(
      actor,
      'manage',
      'customer.merge',
      { id, intoId },
      async (tx) => {
        const organizationId = actor.organizationId;
        if (id === intoId)
          throw new BadRequestException('Elige otro cliente para unir');
        const [source, target] = await Promise.all([
          tx.customer.findFirst({ where: { id, organizationId } }),
          tx.customer.findFirst({ where: { id: intoId, organizationId } }),
        ]);
        if (!source || !target)
          throw new NotFoundException('Cliente no encontrado');
        if (source.anonymizedAt || target.anonymizedAt)
          throw new ConflictException(
            'No se puede unir un cliente cuyos datos ya se borraron',
          );
        if (source.archivedAt)
          throw new ConflictException('El cliente duplicado ya está archivado');
        const where = { organizationId, customerId: id };
        const data = { customerId: intoId };
        const [sales, payments, quotes, layaways, appointments, plans, notes] =
          await Promise.all([
            tx.sale.updateMany({ where, data }),
            tx.customerPayment.updateMany({ where, data }),
            tx.quote.updateMany({ where, data }),
            tx.layaway.updateMany({ where, data }),
            tx.appointment.updateMany({ where, data }),
            tx.paymentPlan.updateMany({ where, data }),
            tx.whatsappNotification.updateMany({ where, data }),
          ]);
        // Los datos de contacto que le faltaban a la ficha destino se completan con los del
        // duplicado. El permiso de WhatsApp es personal y no se hereda.
        await tx.customer.update({
          where: { organizationId_id: { organizationId, id: intoId } },
          data: {
            email: target.email ?? source.email,
            phone: target.phone ?? source.phone,
            birthday: target.birthday ?? source.birthday,
          },
        });
        await tx.customer.update({
          where: { organizationId_id: { organizationId, id } },
          data: { archivedAt: new Date(), whatsappOptIn: false },
        });
        await this.domain.audit(tx, actor, 'customer.merged', id, {
          intoId,
          moved: {
            sales: sales.count,
            payments: payments.count,
            quotes: quotes.count,
            layaways: layaways.count,
            appointments: appointments.count,
            plans: plans.count,
            messages: notes.count,
          },
        });
        return { id: intoId, mergedFrom: id };
      },
    );
  }
}
