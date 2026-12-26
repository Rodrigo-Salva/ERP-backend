import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { DomainService } from '../../../common/domain/domain.service';
import { monthStartKey, netSold } from '../../../common/domain/sales-totals';
import { localClock } from '../../../common/domain/time';
import { WhatsappNotifierService } from './whatsapp-notifier.service';

const MINUTE = 60_000;

/**
 * Avisa al dueño por WhatsApp cuando las ventas netas del día o del mes llegan a la meta. Un
 * solo aviso por meta y por período (la referencia lleva el día o el mes).
 */
@Injectable()
export class GoalAlertsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(GoalAlertsService.name);
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly domain: DomainService,
    private readonly notifier: WhatsappNotifierService,
  ) {}

  onModuleInit(): void {
    if (process.env.NODE_ENV === 'test') return;
    this.timer = setInterval(() => void this.scan(), 10 * MINUTE);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    clearInterval(this.timer);
  }

  /** Devuelve cuántos avisos de meta intentó mandar. Nunca lanza. */
  async scan(now = new Date()): Promise<number> {
    try {
      const organizations = await this.domain.db.organization.findMany({
        where: {
          whatsappOwnerAlerts: true,
          whatsappOwnerPhone: { not: null },
          OR: [{ dailyGoal: { not: null } }, { monthlyGoal: { not: null } }],
        },
        select: {
          id: true,
          timeZone: true,
          dailyGoal: true,
          monthlyGoal: true,
        },
      });
      let sent = 0;
      for (const org of organizations) {
        const { day } = localClock(now, org.timeZone);
        const checks = [
          {
            goal: org.dailyGoal,
            from: day,
            reference: `goal:day:${day}`,
            label: 'del día',
          },
          {
            goal: org.monthlyGoal,
            from: monthStartKey(day),
            reference: `goal:month:${day.slice(0, 7)}`,
            label: 'del mes',
          },
        ];
        for (const check of checks) {
          if (!check.goal) continue;
          const sold = await netSold(
            this.domain.db,
            org.id,
            org.timeZone,
            check.from,
            day,
          );
          if (sold.lt(check.goal)) continue;
          sent += 1;
          await this.notifier.ownerAlert(
            org.id,
            check.reference,
            (o) =>
              `¡Meta ${check.label} lograda en ${o.name}! Vendiste ${o.currency} ${sold.toFixed(2)} de ${o.currency} ${check.goal!.toFixed(2)}.`,
          );
        }
      }
      return sent;
    } catch (error) {
      this.logger.error(`Aviso de metas: ${String(error)}`);
      return 0;
    }
  }
}
