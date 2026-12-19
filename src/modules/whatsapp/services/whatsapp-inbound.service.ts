import { Injectable, Logger } from '@nestjs/common';
import { DomainService } from '../../../common/domain/domain.service';
import { Prisma } from '../../../generated/prisma/client';
import { WhatsappClient } from './whatsapp.client';

export type Intent = 'DEBT' | 'POINTS' | 'HELP';

/** Máximo de tiendas que responden a un mismo número (un teléfono puede ser cliente de varias). */
const MAX_STORES = 3;

const normalize = (text: string) =>
  text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * Qué pide el cliente. Solo se contestan consultas claras: ante cualquier otro texto no se
 * responde nada (así dos bots no se enredan en un bucle y la tienda atiende lo demás).
 */
export function detectIntent(text: string): Intent | null {
  const t = normalize(text);
  if (/\b(ayuda|menu|opciones|comandos)\b/.test(t) && t.split(' ').length <= 3)
    return 'HELP';
  if (/\bpuntos?\b/.test(t)) return 'POINTS';
  if (
    /\b(deuda|debo|saldo|fiado|pendiente|cuenta)\b/.test(t) ||
    /cuanto.*(pag|falta|adeud)/.test(t)
  )
    return 'DEBT';
  return null;
}

/** Responde por WhatsApp consultas de clientes (deuda y puntos), solo si aceptaron avisos. */
@Injectable()
export class WhatsappInboundService {
  private readonly logger = new Logger(WhatsappInboundService.name);

  constructor(
    private readonly domain: DomainService,
    private readonly client: WhatsappClient,
  ) {}

  async handle(phone: string, text: string): Promise<{ replied: number }> {
    if (!this.client.configured) return { replied: 0 };
    const intent = detectIntent(text);
    if (!intent) return { replied: 0 };
    const db = this.domain.db;
    // Coincidencia por los últimos 9 dígitos: los clientes guardan el teléfono con espacios o prefijo.
    const tail = phone.slice(-9);
    const customers = await db.$queryRaw<
      Array<{
        id: string;
        name: string;
        organizationId: string;
        organization: string;
        currency: string;
        moneyPrecision: number;
        phone: string;
      }>
    >`
      SELECT c.id, c.name, c."organizationId", o.name AS organization,
             o.currency, o."moneyPrecision", c.phone
      FROM "Customer" c
      JOIN "Organization" o ON o.id = c."organizationId"
      WHERE c."whatsappOptIn" AND c."archivedAt" IS NULL AND o."whatsappDebtReminders"
        AND c.phone IS NOT NULL
        AND right(regexp_replace(c.phone, '[^0-9]', '', 'g'), 9) = ${tail}
      LIMIT ${MAX_STORES}`;
    const hour = new Date().toISOString().slice(0, 13);
    let replied = 0;
    for (const customer of customers) {
      const body = await this.answer(intent, customer);
      const reference = `reply:${customer.id}:${intent}:${hour}`;
      const done = await db.whatsappNotification.findUnique({
        where: {
          organizationId_reference: {
            organizationId: customer.organizationId,
            reference,
          },
        },
      });
      if (done?.status === 'SENT') continue; // una respuesta por consulta y hora
      let error: string | null = null;
      try {
        await this.client.send({ to: phone, text: body, reference });
      } catch (caught) {
        error = (
          caught instanceof Error ? caught.message : 'No se pudo enviar'
        ).slice(0, 200);
        this.logger.warn(`No se pudo responder una consulta: ${error}`);
      }
      const data = { status: error ? 'FAILED' : 'SENT', error };
      await db.whatsappNotification.upsert({
        where: {
          organizationId_reference: {
            organizationId: customer.organizationId,
            reference,
          },
        },
        update: data,
        create: {
          organizationId: customer.organizationId,
          customerId: customer.id,
          kind: 'AUTO_REPLY',
          reference,
          ...data,
        },
      });
      if (!error) replied += 1;
    }
    return { replied };
  }

  private async answer(
    intent: Intent,
    c: {
      id: string;
      name: string;
      organizationId: string;
      organization: string;
      currency: string;
      moneyPrecision: number;
    },
  ): Promise<string> {
    const first = c.name.trim().split(/\s+/)[0] ?? c.name;
    if (intent === 'HELP')
      return `Hola ${first}, en ${c.organization} puedes escribirnos: "deuda" para saber cuánto debes, o "puntos" para ver tu saldo a favor.`;
    if (intent === 'POINTS') {
      const rewards = await this.domain.customerRewards(
        this.domain.db,
        c.organizationId,
        c.id,
      );
      return rewards.balance.gt(0)
        ? `Hola ${first}, tienes ${c.currency} ${rewards.balance.toFixed(c.moneyPrecision)} de saldo a favor en puntos en ${c.organization}.`
        : `Hola ${first}, por ahora no tienes puntos acumulados en ${c.organization}.`;
    }
    const org = c.organizationId;
    const [row] = await this.domain.db.$queryRaw<
      Array<{ balance: string | null }>
    >`
      SELECT SUM(amount)::text AS balance FROM (
        SELECT credit AS amount FROM "Sale"
          WHERE "organizationId"=${org}::uuid AND "customerId"=${c.id}::uuid AND "confirmedAt" IS NOT NULL
        UNION ALL
        SELECT -r."creditApplied" FROM "SaleReturn" r JOIN "Sale" s ON s.id=r."saleId"
          WHERE r."organizationId"=${org}::uuid AND s."customerId"=${c.id}::uuid
        UNION ALL
        SELECT -amount FROM "CustomerPayment"
          WHERE "organizationId"=${org}::uuid AND "customerId"=${c.id}::uuid
      ) t`;
    const owed = new Prisma.Decimal(row?.balance ?? 0);
    return owed.gt(0)
      ? `Hola ${first}, tu saldo pendiente en ${c.organization} es ${c.currency} ${owed.toFixed(c.moneyPrecision)}. ¡Gracias!`
      : `Hola ${first}, no tienes deuda pendiente en ${c.organization}. ¡Gracias!`;
  }
}
