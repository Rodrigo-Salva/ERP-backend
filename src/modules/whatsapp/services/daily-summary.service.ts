import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { Prisma } from '../../../generated/prisma/client';
import { DomainService } from '../../../common/domain/domain.service';
import { dayBounds, localClock } from '../../../common/domain/time';
import { WhatsappNotifierService } from './whatsapp-notifier.service';

const MINUTE = 60_000;
/** El resumen sale a partir de esta hora local de la tienda (al cerrar). */
const FROM_MINUTES = 20 * 60;

/**
 * Manda al dueño por WhatsApp el resumen del día: ventas, devoluciones y gastos. Un solo
 * mensaje por día y por tienda (la referencia lleva la fecha) y solo si hubo movimiento.
 */
@Injectable()
export class DailySummaryService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DailySummaryService.name);
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly domain: DomainService,
    private readonly notifier: WhatsappNotifierService,
  ) {}

  onModuleInit(): void {
    if (process.env.NODE_ENV === 'test') return;
    this.timer = setInterval(() => void this.scan(), 30 * MINUTE);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    clearInterval(this.timer);
  }

  /** Revisa las tiendas con avisos al dueño. Devuelve cuántas recibieron resumen. Nunca lanza. */
  async scan(now = new Date()): Promise<number> {
    try {
      const organizations = await this.domain.db.organization.findMany({
        where: { whatsappOwnerAlerts: true, whatsappOwnerPhone: { not: null } },
        select: { id: true, timeZone: true },
      });
      let notified = 0;
      for (const { id, timeZone } of organizations) {
        const clock = localClock(now, timeZone);
        if (clock.minutes < FROM_MINUTES) continue;
        const bounds = dayBounds(timeZone, clock.day, clock.day);
        const range = {
          gte: new Date(bounds.from!),
          lte: new Date(bounds.to!),
        };
        const [sales, returns, expenses] = await Promise.all([
          this.domain.db.sale.aggregate({
            where: {
              organizationId: id,
              status: { in: ['CONFIRMED', 'PARTIAL_RETURN', 'RETURNED'] },
              confirmedAt: range,
            },
            _sum: { total: true },
            _count: true,
          }),
          this.domain.db.saleReturn.aggregate({
            where: { organizationId: id, createdAt: range },
            _sum: { total: true },
          }),
          this.domain.db.expense.aggregate({
            where: { organizationId: id, occurredAt: range },
            _sum: { amount: true },
          }),
        ]);
        const zero = new Prisma.Decimal(0);
        const sold = sales._sum.total ?? zero;
        const given = returns._sum.total ?? zero;
        const spent = expenses._sum.amount ?? zero;
        if (!sales._count && given.eq(0) && spent.eq(0)) continue;
        notified += 1;
        await this.notifier.ownerAlert(id, `daily:${clock.day}`, (org) => {
          const money = (v: Prisma.Decimal) =>
            `${org.currency} ${v.toFixed(2)}`;
          const parts = [`Resumen del día en ${org.name} (${clock.day}):`];
          parts.push(
            sales._count
              ? `• Ventas: ${sales._count} por ${money(sold)} (ticket promedio ${money(sold.div(sales._count))}).`
              : '• Ventas: ninguna.',
          );
          if (given.gt(0)) parts.push(`• Devoluciones: ${money(given)}.`);
          if (spent.gt(0)) parts.push(`• Gastos: ${money(spent)}.`);
          parts.push(`• Neto: ${money(sold.minus(given).minus(spent))}.`);
          return parts.join('\n');
        });
      }
      return notified;
    } catch (error) {
      this.logger.error(`Resumen diario: ${String(error)}`);
      return 0;
    }
  }
}
