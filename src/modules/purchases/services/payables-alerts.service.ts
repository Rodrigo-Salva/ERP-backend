import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { Prisma } from '../../../generated/prisma/client';
import { DomainService } from '../../../common/domain/domain.service';
import { addDaysToKey, localClock } from '../../../common/domain/time';
import { WhatsappNotifierService } from '../../whatsapp/services/whatsapp-notifier.service';
import { SupplierAccountService } from './supplier-account.service';

const MINUTE = 60_000;
/** Los avisos salen a partir de esta hora local de la tienda. */
const FROM_MINUTES = 8 * 60;
/** Días de anticipación para avisar un pago próximo. */
const SOON_DAYS = 2;
/** Proveedores que se nombran en el mensaje; el resto se resume. */
const NAMED = 5;

/**
 * Avisa al dueño por WhatsApp de lo que debe a proveedores y ya venció o vence pronto: un solo
 * mensaje por día y por tienda (la referencia lleva la fecha, así que no se repite).
 */
@Injectable()
export class PayablesAlertsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PayablesAlertsService.name);
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly domain: DomainService,
    private readonly accounts: SupplierAccountService,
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

  /** Revisa las tiendas con avisos al dueño encendidos. Devuelve cuántas tenían algo que avisar. */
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
        const payables = await this.accounts.payablesOf(id, now);
        const soonLimit = addDaysToKey(clock.day, SOON_DAYS);
        const late = payables.items.filter((s) => s.overdue.gt(0));
        const soon = payables.items.filter(
          (s) =>
            s.overdue.lte(0) &&
            s.nextDueOn !== null &&
            s.nextDueOn <= soonLimit,
        );
        if (!late.length && !soon.length) continue;
        notified += 1;
        await this.notifier.ownerAlert(id, `payables:${clock.day}`, (org) => {
          const money = (v: { toString(): string }) =>
            `${org.currency} ${Number(v.toString()).toFixed(2)}`;
          const names = (list: typeof late) =>
            list
              .slice(0, NAMED)
              .map((s) => s.name)
              .join(', ') +
            (list.length > NAMED ? ` y ${list.length - NAMED} más` : '');
          const parts = [`Pagos a proveedores en ${org.name}:`];
          if (late.length)
            parts.push(
              `• Vencido: ${money(payables.overdue)} (${names(late)}).`,
            );
          if (soon.length)
            parts.push(
              `• Vence en los próximos ${SOON_DAYS} días: ${money(
                soon.reduce(
                  (sum, s) => sum.plus(s.balance),
                  new Prisma.Decimal(0),
                ),
              )} (${names(soon)}).`,
            );
          return parts.join('\n');
        });
      }
      return notified;
    } catch (error) {
      this.logger.error(`Aviso de pagos a proveedores: ${String(error)}`);
      return 0;
    }
  }
}
