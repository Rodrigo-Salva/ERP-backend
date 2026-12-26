import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Actor, DomainService } from '../../../common/domain/domain.service';
import { addDaysToKey, dayBounds, dayKey } from '../../../common/domain/time';
import { Prisma } from '../../../generated/prisma/client';
import { installmentStatus } from '../../customers/dto/payment-plan.input';
import { WhatsappClient } from './whatsapp.client';

/** Días que deben pasar antes de recordarle la misma deuda a un cliente. */
const REMINDER_EVERY_DAYS = 7;
/** Tope de recordatorios por pedido, para no saturar el número de la tienda. */
const REMINDER_BATCH = 50;
/** Citas que se recorren por pedido; sobra para un día y las ya avisadas no se reenvían. */
const APPOINTMENT_REMINDER_LIMIT = 500;

type Kind =
  | 'ORDER_DISPATCH'
  | 'DEBT_REMINDER'
  | 'SALE_RECEIPT'
  | 'OWNER_ALERT'
  | 'ORDER_STATUS'
  | 'INSTALLMENT'
  | 'BIRTHDAY'
  | 'SUPPLIER_ORDER'
  | 'AUTO_REPLY'
  | 'APPOINTMENT'
  | 'QUOTE';

interface Target {
  organizationId: string;
  customerId: string | null;
  phone: string;
  kind: Kind;
  reference: string;
  text: string;
}

/**
 * Avisos automáticos a clientes. Solo se envían si la tienda los encendió y el cliente los
 * aceptó. Un fallo nunca afecta la operación que los origina: se anota y listo.
 */
@Injectable()
export class WhatsappNotifierService {
  private readonly logger = new Logger(WhatsappNotifierService.name);

  constructor(
    private readonly domain: DomainService,
    private readonly client: WhatsappClient,
  ) {}

  async status(actor: Actor) {
    await this.domain.authorize(this.domain.db, actor, 'manage');
    const organization = await this.domain.db.organization.findUniqueOrThrow({
      where: { id: actor.organizationId },
      select: {
        whatsappOrderUpdates: true,
        whatsappDebtReminders: true,
        whatsappReceipts: true,
        whatsappOwnerAlerts: true,
        whatsappOwnerPhone: true,
      },
    });
    const service = await this.client.status();
    return {
      configured: this.client.configured,
      connected: service?.state === 'connected',
      state: service?.state ?? 'unreachable',
      phone: service?.phone ?? null,
      qr: service?.state === 'qr' ? service.qr : null,
      usage: service?.usage ?? null,
      orderUpdates: organization.whatsappOrderUpdates,
      debtReminders: organization.whatsappDebtReminders,
      receipts: organization.whatsappReceipts,
      ownerAlerts:
        organization.whatsappOwnerAlerts && !!organization.whatsappOwnerPhone,
    };
  }

  /** Inicia el vínculo desde la pantalla: el servicio genera el QR que se escanea. */
  async link(actor: Actor) {
    await this.domain.authorize(this.domain.db, actor, 'manage');
    await this.callService(() => this.client.connect());
    return this.status(actor);
  }

  /** Desvincula el teléfono. Para volver a enviar hay que escanear otro QR. */
  async unlink(actor: Actor) {
    await this.domain.authorize(this.domain.db, actor, 'manage');
    await this.callService(() => this.client.logout());
    return this.status(actor);
  }

  private async callService(action: () => Promise<unknown>) {
    if (!this.client.configured)
      throw new ConflictException(
        'El servicio de WhatsApp no está configurado',
      );
    try {
      await action();
    } catch (error) {
      this.logger.warn(`WhatsApp: ${String(error)}`);
      throw new ConflictException('El servicio de WhatsApp no responde');
    }
  }

  async history(actor: Actor) {
    await this.domain.authorize(this.domain.db, actor, 'manage');
    const items = await this.domain.db.whatsappNotification.findMany({
      where: { organizationId: actor.organizationId },
      orderBy: { createdAt: 'desc' },
      take: 50,
      include: { customer: { select: { name: true } } },
    });
    return {
      items: items.map(({ customer, ...n }) => ({
        ...n,
        customerName: customer?.name ?? 'Dueño',
      })),
    };
  }

  /** Avisa que el pedido salió. Nunca lanza: lo llama el flujo de despacho ya confirmado. */
  async orderOnTheWay(actor: Actor, layawayId: string): Promise<void> {
    try {
      const layaway = await this.domain.db.layaway.findFirst({
        where: { id: layawayId, organizationId: actor.organizationId },
        include: {
          customer: {
            select: { id: true, name: true, phone: true, whatsappOptIn: true },
          },
        },
      });
      if (!layaway || !this.client.configured) return;
      const organization = await this.domain.db.organization.findUniqueOrThrow({
        where: { id: actor.organizationId },
        select: { name: true, whatsappOrderUpdates: true },
      });
      const { customer } = layaway;
      if (
        !organization.whatsappOrderUpdates ||
        !customer.whatsappOptIn ||
        !customer.phone
      )
        return;
      await this.deliver({
        organizationId: actor.organizationId,
        customerId: customer.id,
        phone: customer.phone,
        kind: 'ORDER_DISPATCH',
        reference: `dispatch:${layawayId}`,
        text: `Hola ${firstName(customer.name)}, tu pedido de ${organization.name} ya va en camino.${layaway.address ? ` Lo llevamos a: ${layaway.address}.` : ''} ¡Gracias por tu compra!`,
      });
    } catch (error) {
      this.logger.error(`Aviso de pedido en camino: ${String(error)}`);
    }
  }

  /** Boleta resumida por WhatsApp al cliente de una venta confirmada. Nunca lanza. */
  async saleReceipt(actor: Actor, saleId: string): Promise<void> {
    try {
      if (!this.client.configured) return;
      const sale = await this.domain.db.sale.findFirst({
        where: { id: saleId, organizationId: actor.organizationId },
      });
      if (!sale?.customerId || sale.status === 'DRAFT') return;
      const [customer, organization] = await Promise.all([
        this.domain.db.customer.findFirst({
          where: { id: sale.customerId, organizationId: actor.organizationId },
          select: { id: true, name: true, phone: true, whatsappOptIn: true },
        }),
        this.domain.db.organization.findUniqueOrThrow({
          where: { id: actor.organizationId },
          select: { name: true, whatsappReceipts: true },
        }),
      ]);
      if (
        !customer?.whatsappOptIn ||
        !customer.phone ||
        !organization.whatsappReceipts
      )
        return;
      const rewards = await this.domain.customerRewards(
        this.domain.db,
        actor.organizationId,
        customer.id,
      );
      const points = rewards.balance.gt(0)
        ? ` Tienes ${sale.currency} ${rewards.balance.toFixed(sale.moneyPrecision)} de saldo a favor en puntos.`
        : '';
      const total = sale.total.toFixed(sale.moneyPrecision);
      await this.deliver({
        organizationId: actor.organizationId,
        customerId: customer.id,
        phone: customer.phone,
        kind: 'SALE_RECEIPT',
        reference: `receipt:${saleId}`,
        text: `Hola ${firstName(customer.name)}, gracias por tu compra en ${organization.name}. Recibo ${sale.folio ?? ''}: total ${sale.currency} ${total}${sale.credit.gt(0) ? ` (al fiado: ${sale.currency} ${sale.credit.toFixed(sale.moneyPrecision)})` : ''}. ${points} ¡Vuelve pronto!`,
      });
    } catch (error) {
      this.logger.error(`Boleta por WhatsApp: ${String(error)}`);
    }
  }

  /** Avisa al dueño si una caja cerró con diferencia. Nunca lanza. */
  async cashClosed(actor: Actor, sessionId: string): Promise<void> {
    try {
      const session = await this.domain.db.cashSession.findFirst({
        where: { id: sessionId, organizationId: actor.organizationId },
        include: { register: { select: { name: true } } },
      });
      if (!session?.difference || session.difference.isZero()) return;
      const org = await this.ownerTarget(actor.organizationId);
      if (!org) return;
      const p = org.moneyPrecision;
      await this.deliver({
        organizationId: actor.organizationId,
        customerId: null,
        phone: org.phone,
        kind: 'OWNER_ALERT',
        reference: `cash-close:${sessionId}`,
        text: `Alerta de ${org.name}: la caja ${session.register.name} cerró con una diferencia de ${org.currency} ${session.difference.toFixed(p)} (esperado ${session.expected?.toFixed(p)}, contado ${session.counted?.toFixed(p)}).`,
      });
    } catch (error) {
      this.logger.error(`Alerta de cierre de caja: ${String(error)}`);
    }
  }

  /** Avisa al dueño de los productos de una venta que quedaron en o bajo su mínimo (una vez al día). */
  async lowStockAfterSale(actor: Actor, saleId: string): Promise<void> {
    try {
      const org = await this.ownerTarget(actor.organizationId);
      if (!org) return;
      const lines = await this.domain.db.saleLine.findMany({
        where: { saleId, organizationId: actor.organizationId },
        select: { variantId: true },
      });
      const variantIds = [...new Set(lines.map((l) => l.variantId))];
      if (!variantIds.length) return;
      const variants = await this.domain.db.productVariant.findMany({
        where: {
          organizationId: actor.organizationId,
          id: { in: variantIds },
          product: { isService: false },
        },
        select: {
          id: true,
          sku: true,
          product: { select: { name: true, lowStockThreshold: true } },
        },
      });
      const balances = await this.domain.db.inventoryBalance.groupBy({
        by: ['variantId'],
        where: {
          organizationId: actor.organizationId,
          variantId: { in: variantIds },
        },
        _sum: { quantity: true },
      });
      const stock = new Map(
        balances.map((b) => [
          b.variantId,
          b._sum.quantity ?? new Prisma.Decimal(0),
        ]),
      );
      const day = new Date().toISOString().slice(0, 10);
      for (const v of variants) {
        const threshold = v.product.lowStockThreshold;
        const quantity = stock.get(v.id) ?? new Prisma.Decimal(0);
        if (threshold.lte(0) || quantity.gt(threshold)) continue;
        await this.deliver({
          organizationId: actor.organizationId,
          customerId: null,
          phone: org.phone,
          kind: 'OWNER_ALERT',
          reference: `low-stock:${v.id}:${day}`,
          text: `Stock bajo en ${org.name}: ${v.product.name} (${v.sku}) tiene ${quantity.toString()} y su mínimo es ${threshold.toString()}.`,
        });
      }
    } catch (error) {
      this.logger.error(`Alerta de stock bajo: ${String(error)}`);
    }
  }

  /** Avisa al dueño que llegó un pedido del catálogo. Nunca lanza. */
  async catalogOrderReceived(
    organizationId: string,
    order: { id: string; customerName: string; total: string; items: number },
  ): Promise<void> {
    try {
      const org = await this.ownerTarget(organizationId);
      if (!org) return;
      await this.deliver({
        organizationId,
        customerId: null,
        phone: org.phone,
        kind: 'OWNER_ALERT',
        reference: `catalog-order:${order.id}`,
        text: `Nuevo pedido del catálogo en ${org.name}: ${order.customerName}, ${order.items} producto(s), total ${org.currency} ${order.total}. Revísalo en Tendio para aceptarlo.`,
      });
    } catch (error) {
      this.logger.error(`Aviso de pedido del catálogo: ${String(error)}`);
    }
  }

  /** Avisa a quien hizo el pedido del catálogo si fue aceptado o rechazado. Nunca lanza. */
  async catalogOrderDecided(
    organizationId: string,
    order: { id: string; customerName: string; phone: string },
    accepted: boolean,
  ): Promise<void> {
    try {
      if (!this.client.configured) return;
      const org = await this.domain.db.organization.findUniqueOrThrow({
        where: { id: organizationId },
        select: { name: true },
      });
      await this.deliver({
        organizationId,
        customerId: null,
        phone: order.phone,
        kind: 'ORDER_STATUS',
        reference: `catalog-order-status:${order.id}`,
        text: accepted
          ? `Hola ${firstName(order.customerName)}, ${org.name} aceptó tu pedido. Pronto nos pondremos en contacto para coordinar la entrega. ¡Gracias!`
          : `Hola ${firstName(order.customerName)}, lamentablemente ${org.name} no pudo atender tu pedido esta vez. Disculpa las molestias.`,
      });
    } catch (error) {
      this.logger.error(`Aviso de decisión de pedido: ${String(error)}`);
    }
  }

  /** Mensaje suelto al dueño (alertas de seguridad). Nunca lanza; no repite la misma referencia. */
  async ownerAlert(
    organizationId: string,
    reference: string,
    text: (org: { name: string; currency: string }) => string,
  ): Promise<void> {
    try {
      const org = await this.ownerTarget(organizationId);
      if (!org) return;
      await this.deliver({
        organizationId,
        customerId: null,
        phone: org.phone,
        kind: 'OWNER_ALERT',
        reference,
        text: text(org),
      });
    } catch (error) {
      this.logger.error(`Alerta al dueño: ${String(error)}`);
    }
  }

  /** Datos para avisar al dueño; null si no está configurado o no lo encendió. */
  private async ownerTarget(organizationId: string) {
    if (!this.client.configured) return null;
    const org = await this.domain.db.organization.findUniqueOrThrow({
      where: { id: organizationId },
      select: {
        name: true,
        currency: true,
        moneyPrecision: true,
        whatsappOwnerAlerts: true,
        whatsappOwnerPhone: true,
      },
    });
    if (!org.whatsappOwnerAlerts || !org.whatsappOwnerPhone) return null;
    return { ...org, phone: org.whatsappOwnerPhone };
  }

  /** Recuerda la deuda a clientes que lo aceptaron y no fueron avisados en la última semana. */
  async remindDebts(actor: Actor) {
    await this.domain.authorize(this.domain.db, actor, 'manage');
    if (!this.client.configured)
      throw new ConflictException(
        'El servicio de WhatsApp no está configurado',
      );
    const organization = await this.domain.db.organization.findUniqueOrThrow({
      where: { id: actor.organizationId },
      select: {
        name: true,
        currency: true,
        moneyPrecision: true,
        whatsappDebtReminders: true,
      },
    });
    if (!organization.whatsappDebtReminders)
      throw new ConflictException(
        'Enciende los recordatorios de deuda en Configuración',
      );
    if ((await this.client.status())?.state !== 'connected')
      throw new ConflictException('WhatsApp no está conectado');

    const org = actor.organizationId;
    const rows = await this.domain.db.$queryRaw<
      Array<{ id: string; name: string; phone: string; balance: string }>
    >`
      SELECT c.id, c.name, c.phone, b.balance::text AS balance
      FROM "Customer" c
      JOIN (
        SELECT id, SUM(amount) AS balance FROM (
          SELECT "customerId" AS id, credit AS amount FROM "Sale"
            WHERE "organizationId"=${org}::uuid AND "confirmedAt" IS NOT NULL
          UNION ALL
          SELECT s."customerId", -r."creditApplied" FROM "SaleReturn" r
            JOIN "Sale" s ON s.id=r."saleId" WHERE r."organizationId"=${org}::uuid
          UNION ALL
          SELECT "customerId", -amount FROM "CustomerPayment"
            WHERE "organizationId"=${org}::uuid
        ) t GROUP BY id HAVING SUM(amount) > 0
      ) b ON b.id = c.id
      WHERE c."organizationId"=${org}::uuid AND c."whatsappOptIn" AND c.phone IS NOT NULL
        AND c."archivedAt" IS NULL
        AND NOT EXISTS (
          SELECT 1 FROM "WhatsappNotification" n
          WHERE n."organizationId"=c."organizationId" AND n."customerId"=c.id
            AND n.kind='DEBT_REMINDER' AND n.status='SENT'
            AND n."createdAt" > now() - make_interval(days => ${REMINDER_EVERY_DAYS})
        )
      ORDER BY b.balance DESC
      LIMIT ${REMINDER_BATCH}`;

    const day = new Date().toISOString().slice(0, 10);
    let sent = 0;
    let failed = 0;
    for (const row of rows) {
      const amount = new Prisma.Decimal(row.balance).toFixed(
        organization.moneyPrecision,
      );
      const ok = await this.deliver({
        organizationId: org,
        customerId: row.id,
        phone: row.phone,
        kind: 'DEBT_REMINDER',
        reference: `debt:${row.id}:${day}`,
        text: `Hola ${firstName(row.name)}, te escribimos de ${organization.name}. Tienes un saldo pendiente de ${organization.currency} ${amount}. Cuando puedas, pasa a pagarlo. ¡Gracias!`,
      });
      if (ok) sent += 1;
      else failed += 1;
    }
    return { sent, failed, pending: rows.length === REMINDER_BATCH };
  }

  /**
   * Recuerda las cuotas vencidas o que vencen en los próximos 2 días a clientes que aceptaron
   * avisos. A cada cuota se le recuerda como máximo una vez cada 3 días.
   */
  async remindInstallments(actor: Actor) {
    await this.domain.authorize(this.domain.db, actor, 'manage');
    if (!this.client.configured)
      throw new ConflictException(
        'El servicio de WhatsApp no está configurado',
      );
    const organization = await this.domain.db.organization.findUniqueOrThrow({
      where: { id: actor.organizationId },
      select: {
        name: true,
        currency: true,
        moneyPrecision: true,
        whatsappDebtReminders: true,
      },
    });
    if (!organization.whatsappDebtReminders)
      throw new ConflictException(
        'Enciende los recordatorios de deuda en Configuración',
      );
    if ((await this.client.status())?.state !== 'connected')
      throw new ConflictException('WhatsApp no está conectado');
    const plans = await this.domain.db.paymentPlan.findMany({
      where: {
        organizationId: actor.organizationId,
        archivedAt: null,
        customer: {
          whatsappOptIn: true,
          phone: { not: null },
          archivedAt: null,
        },
      },
      include: { customer: { select: { id: true, name: true, phone: true } } },
      take: REMINDER_BATCH,
    });
    const now = new Date();
    const today = now.toISOString().slice(0, 10);
    const soon = new Date(now.getTime() + 2 * 86_400_000)
      .toISOString()
      .slice(0, 10);
    const bucket = Math.floor(now.getTime() / (3 * 86_400_000));
    let sent = 0;
    let failed = 0;
    for (const plan of plans) {
      const paid = await this.domain.db.customerPayment.aggregate({
        where: {
          organizationId: actor.organizationId,
          customerId: plan.customerId,
          createdAt: { gte: plan.createdAt },
        },
        _sum: { amount: true },
      });
      const items = installmentStatus(
        plan.installments as Array<{ dueOn: string; amount: string }>,
        new Prisma.Decimal(paid._sum.amount ?? 0),
        today,
      );
      const index = items.findIndex((i) => i.status !== 'PAID');
      const next = items[index];
      if (!next || next.dueOn > soon) continue;
      const amount = new Prisma.Decimal(next.amount).toFixed(
        organization.moneyPrecision,
      );
      const reference = `installment:${plan.id}:${index}:${bucket}`;
      const already = await this.domain.db.whatsappNotification.findFirst({
        where: {
          organizationId: actor.organizationId,
          reference,
          status: 'SENT',
        },
      });
      if (already) continue;
      const ok = await this.deliver({
        organizationId: actor.organizationId,
        customerId: plan.customer.id,
        phone: plan.customer.phone!,
        kind: 'INSTALLMENT',
        reference,
        text:
          next.status === 'OVERDUE'
            ? `Hola ${firstName(plan.customer.name)}, tu cuota de ${organization.currency} ${amount} con ${organization.name} venció el ${next.dueOn}. Cuando puedas, pasa a pagarla. ¡Gracias!`
            : `Hola ${firstName(plan.customer.name)}, te recordamos que tu cuota de ${organization.currency} ${amount} con ${organization.name} vence el ${next.dueOn}. ¡Gracias!`,
      });
      if (ok) sent += 1;
      else failed += 1;
    }
    return { sent, failed };
  }

  /** Saluda por su cumpleaños (hoy) a clientes que aceptaron los avisos; una vez al año. */
  async greetBirthdays(actor: Actor) {
    await this.domain.authorize(this.domain.db, actor, 'manage');
    if (!this.client.configured)
      throw new ConflictException(
        'El servicio de WhatsApp no está configurado',
      );
    if ((await this.client.status())?.state !== 'connected')
      throw new ConflictException('WhatsApp no está conectado');
    const org = await this.domain.db.organization.findUniqueOrThrow({
      where: { id: actor.organizationId },
      select: { name: true },
    });
    const now = new Date();
    const rows = await this.domain.db.$queryRaw<
      Array<{ id: string; name: string; phone: string }>
    >`
      SELECT id, name, phone FROM "Customer"
      WHERE "organizationId" = ${actor.organizationId}::uuid
        AND "whatsappOptIn" AND phone IS NOT NULL AND "archivedAt" IS NULL
        AND birthday IS NOT NULL
        AND EXTRACT(MONTH FROM birthday) = ${now.getUTCMonth() + 1}
        AND EXTRACT(DAY FROM birthday) = ${now.getUTCDate()}
      LIMIT ${REMINDER_BATCH}`;
    let sent = 0;
    let failed = 0;
    for (const row of rows) {
      const reference = `birthday:${row.id}:${now.getUTCFullYear()}`;
      const already = await this.domain.db.whatsappNotification.findFirst({
        where: {
          organizationId: actor.organizationId,
          reference,
          status: 'SENT',
        },
      });
      if (already) continue;
      const ok = await this.deliver({
        organizationId: actor.organizationId,
        customerId: row.id,
        phone: row.phone,
        kind: 'BIRTHDAY',
        reference,
        text: `¡Feliz cumpleaños, ${firstName(row.name)}! Todo el equipo de ${org.name} te desea un día excelente.`,
      });
      if (ok) sent += 1;
      else failed += 1;
    }
    return { sent, failed };
  }

  /**
   * Envía una cotización al WhatsApp del cliente (acción explícita del personal). Exige que el
   * cliente tenga teléfono y haya aceptado los avisos.
   */
  async quoteToCustomer(actor: Actor, quoteId: string) {
    await this.domain.authorize(this.domain.db, actor, 'sell');
    if (!this.client.configured)
      throw new ConflictException(
        'El servicio de WhatsApp no está configurado',
      );
    if ((await this.client.status())?.state !== 'connected')
      throw new ConflictException('WhatsApp no está conectado');
    const scope = await this.domain.scope(actor);
    const quote = await this.domain.db.quote.findFirst({
      where: { ...scope.where, id: quoteId },
    });
    if (!quote) throw new NotFoundException('Cotización no encontrada');
    if (quote.acceptedAt)
      throw new ConflictException('La cotización ya fue aceptada');
    if (quote.validUntil.getTime() < Date.now())
      throw new ConflictException('La cotización ya venció');
    const customer = quote.customerId
      ? await this.domain.db.customer.findFirst({
          where: { id: quote.customerId, organizationId: actor.organizationId },
          select: { id: true, name: true, phone: true, whatsappOptIn: true },
        })
      : null;
    if (!customer)
      throw new ConflictException('La cotización no tiene cliente');
    if (!customer.phone)
      throw new ConflictException('El cliente no tiene teléfono registrado');
    if (!customer.whatsappOptIn)
      throw new ConflictException('El cliente no aceptó avisos por WhatsApp');
    const org = await this.domain.db.organization.findUniqueOrThrow({
      where: { id: actor.organizationId },
      select: {
        name: true,
        currency: true,
        moneyPrecision: true,
        timeZone: true,
      },
    });
    const lines = (
      quote.lines as Array<{ name?: string; quantity?: string; total?: string }>
    )
      .map(
        (l) =>
          `• ${l.quantity ?? ''} × ${l.name ?? 'Artículo'}: ${org.currency} ${Number(l.total ?? 0).toFixed(org.moneyPrecision)}`,
      )
      .join('\n');
    const ok = await this.deliver({
      organizationId: actor.organizationId,
      customerId: customer.id,
      phone: customer.phone,
      kind: 'QUOTE',
      // Reenviarla es una decisión consciente: la referencia lleva la hora.
      reference: `quote:${quote.id}:${Date.now()}`,
      text: `Hola ${firstName(customer.name)}, te enviamos la cotización ${quote.folio} de ${org.name}:\n${lines}\nTotal: ${org.currency} ${quote.total.toFixed(org.moneyPrecision)}. Válida hasta el ${dayKey(quote.validUntil, org.timeZone).split('-').reverse().join('/')}. ¿La confirmamos?`,
    });
    if (!ok)
      throw new ConflictException('No se pudo enviar el mensaje al cliente');
    return { sent: true };
  }

  /** Envía el pedido de compra al WhatsApp del proveedor (acción explícita del personal). */
  async purchaseOrderToSupplier(actor: Actor, orderId: string) {
    await this.domain.authorize(this.domain.db, actor, 'manage');
    if (!this.client.configured)
      throw new ConflictException(
        'El servicio de WhatsApp no está configurado',
      );
    if ((await this.client.status())?.state !== 'connected')
      throw new ConflictException('WhatsApp no está conectado');
    const order = await this.domain.db.purchaseOrder.findFirst({
      where: { id: orderId, organizationId: actor.organizationId },
      include: { lines: true },
    });
    if (!order) throw new NotFoundException('Orden de compra no encontrada');
    if (order.status === 'CANCELLED')
      throw new ConflictException('La orden está cancelada');
    const supplier = await this.domain.db.supplier.findFirst({
      where: { id: order.supplierId, organizationId: actor.organizationId },
      select: { id: true, name: true, phone: true },
    });
    if (!supplier?.phone)
      throw new ConflictException('El proveedor no tiene teléfono registrado');
    const org = await this.domain.db.organization.findUniqueOrThrow({
      where: { id: actor.organizationId },
      select: { name: true },
    });
    const labels = await this.domain.variantLabels(
      this.domain.db,
      actor.organizationId,
      order.lines.map((l) => l.variantId),
    );
    const items = order.lines
      .map(
        (l) =>
          `• ${l.quantity.toString()} × ${labels.get(l.variantId)?.name ?? 'Artículo'}`,
      )
      .join('\n');
    const ok = await this.deliver({
      organizationId: actor.organizationId,
      customerId: null,
      phone: supplier.phone,
      kind: 'SUPPLIER_ORDER',
      // Reenviar la misma orden es una decisión consciente: la referencia lleva la hora.
      reference: `po:${order.id}:${Date.now()}`,
      text: `Hola ${supplier.name}, te escribimos de ${org.name} para pedirte:\n${items}\n${order.notes ? `Nota: ${order.notes}\n` : ''}¿Nos confirmas disponibilidad y fecha de entrega? Gracias.`,
    });
    if (!ok)
      throw new ConflictException('No se pudo enviar el mensaje al proveedor');
    return { sent: true };
  }

  /**
   * Recuerda las citas de un día (por defecto, mañana) a quienes aceptaron los avisos. Una
   * cita reprogramada se vuelve a avisar; la misma cita no se repite.
   */
  async remindAppointments(actor: Actor, day?: string) {
    await this.domain.authorize(this.domain.db, actor, 'sell');
    if (!this.client.configured)
      throw new ConflictException(
        'El servicio de WhatsApp no está configurado',
      );
    if ((await this.client.status())?.state !== 'connected')
      throw new ConflictException('WhatsApp no está conectado');
    const org = await this.domain.db.organization.findUniqueOrThrow({
      where: { id: actor.organizationId },
      select: { name: true, timeZone: true },
    });
    const target = day ?? addDaysToKey(dayKey(new Date(), org.timeZone), 1);
    // Solo las sucursales del usuario, y el día se mide en la zona horaria de cada una.
    const scope = await this.domain.scope(actor);
    const branches = await this.domain.db.branch.findMany({
      where: {
        organizationId: actor.organizationId,
        id: { in: scope.where.branchId.in },
      },
      select: { id: true, timeZone: true },
    });
    const appointments = await this.domain.db.appointment.findMany({
      where: {
        organizationId: actor.organizationId,
        status: { in: ['SCHEDULED', 'CONFIRMED'] },
        OR: branches.map((b) => {
          const bounds = dayBounds(b.timeZone, target, target);
          return {
            branchId: b.id,
            startsAt: {
              gte: new Date(bounds.from!),
              lte: new Date(bounds.to!),
            },
          };
        }),
        customer: { whatsappOptIn: true, phone: { not: null } },
      },
      include: {
        customer: { select: { name: true, phone: true } },
        professional: { select: { name: true } },
        branch: { select: { timeZone: true } },
      },
      orderBy: { startsAt: 'asc' },
      // Una jornada completa; las ya avisadas se saltan sin volver a enviar.
      take: APPOINTMENT_REMINDER_LIMIT,
    });
    let sent = 0;
    let failed = 0;
    for (const a of appointments) {
      const time = new Intl.DateTimeFormat('es-PE', {
        timeZone: a.branch.timeZone,
        weekday: 'long',
        day: 'numeric',
        month: 'long',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      }).format(a.startsAt);
      const ok = await this.deliver({
        organizationId: actor.organizationId,
        customerId: a.customerId,
        phone: a.customer.phone!,
        kind: 'APPOINTMENT',
        reference: `appt:${a.id}:${a.startsAt.toISOString()}`,
        text: `Hola ${firstName(a.customer.name)}, te recordamos tu cita de ${a.serviceName} con ${a.professional.name}: ${time}, en ${org.name}. Si no puedes venir, avísanos para darte otro horario.`,
      });
      if (ok) sent += 1;
      else failed += 1;
    }
    return {
      sent,
      failed,
      day: target,
      pending: appointments.length === APPOINTMENT_REMINDER_LIMIT,
    };
  }

  /** Pide el envío y deja constancia. Devuelve si el servicio lo aceptó. */
  private async deliver(target: Target): Promise<boolean> {
    const db = this.domain.db;
    const where = {
      organizationId_reference: {
        organizationId: target.organizationId,
        reference: target.reference,
      },
    };
    const previous = await db.whatsappNotification.findUnique({ where });
    if (previous?.status === 'SENT') return true;
    let error: string | null = null;
    try {
      await this.client.send({
        to: target.phone,
        text: target.text,
        reference: target.reference,
      });
    } catch (caught) {
      error = (
        caught instanceof Error ? caught.message : 'No se pudo enviar'
      ).slice(0, 200);
    }
    const data = { status: error ? 'FAILED' : 'SENT', error };
    await db.whatsappNotification.upsert({
      where,
      update: data,
      create: {
        organizationId: target.organizationId,
        customerId: target.customerId,
        kind: target.kind,
        reference: target.reference,
        ...data,
      },
    });
    return !error;
  }
}

const firstName = (name: string) => name.trim().split(/\s+/)[0] ?? name;
