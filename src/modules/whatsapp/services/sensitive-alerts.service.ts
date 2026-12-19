import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { DomainService } from '../../../common/domain/domain.service';
import { WhatsappNotifierService } from './whatsapp-notifier.service';
import { WhatsappClient } from './whatsapp.client';

const MINUTE = 60_000;
/** Acciones que el dueño quiere saber al momento, con cómo se cuentan. */
const SENSITIVE: Record<string, string> = {
  'sale.cancelled': 'se anuló una venta',
  'inventory.adjusted': 'se ajustó el inventario a mano',
  'cash.adjusted': 'se hizo un ajuste de caja',
  'purchase.returned': 'se devolvió una compra al proveedor',
  'membership.updated': 'se cambiaron los permisos de un usuario',
};

/**
 * Avisa al dueño por WhatsApp de acciones sensibles del equipo. Cada pocos minutos revisa la
 * auditoría; el aviso de cada evento sale una sola vez porque su referencia es única.
 */
@Injectable()
export class SensitiveAlertsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SensitiveAlertsService.name);
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly domain: DomainService,
    private readonly notifier: WhatsappNotifierService,
    private readonly client: WhatsappClient,
  ) {}

  onModuleInit(): void {
    if (!this.client.configured) return;
    this.timer = setInterval(() => void this.scan(), 5 * MINUTE);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    clearInterval(this.timer);
  }

  /** Revisa los últimos 30 minutos de auditoría. Devuelve cuántos eventos revisó. Nunca lanza. */
  async scan(now = new Date()): Promise<number> {
    try {
      if (!this.client.configured) return 0;
      const organizations = await this.domain.db.organization.findMany({
        where: { whatsappOwnerAlerts: true, whatsappOwnerPhone: { not: null } },
        select: { id: true },
      });
      let seen = 0;
      for (const { id } of organizations) {
        const events = await this.domain.db.auditEvent.findMany({
          where: {
            organizationId: id,
            action: { in: Object.keys(SENSITIVE) },
            createdAt: { gte: new Date(now.getTime() - 30 * MINUTE) },
          },
          orderBy: { createdAt: 'asc' },
          take: 50,
          include: { actor: { select: { name: true } } },
        });
        for (const event of events) {
          seen += 1;
          await this.notifier.ownerAlert(
            id,
            `audit:${event.id}`,
            (org) =>
              `Aviso de seguridad en ${org.name}: ${SENSITIVE[event.action]} (${event.actor?.name ?? 'sistema'}, ${event.createdAt.toISOString().slice(11, 16)} UTC).`,
          );
        }
      }
      return seen;
    } catch (error) {
      this.logger.error(`Revisión de acciones sensibles: ${String(error)}`);
      return 0;
    }
  }
}
