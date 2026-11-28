import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { PrismaService } from '../../../database/prisma.service';

const DAY = 86_400_000;
/** Margen tras el vencimiento, por si hace falta investigar un acceso. */
export const EXPIRED_RETENTION_DAYS = 7;
/** Un reintento legítimo llega en minutos; 30 días es de sobra. */
export const IDEMPOTENCY_RETENTION_DAYS = 30;

/**
 * Borra datos que ya no sirven y crecerían sin límite: sesiones y enlaces de recuperación
 * vencidos, y claves de idempotencia antiguas. Corre al arrancar y una vez al día.
 */
@Injectable()
export class MaintenanceService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(MaintenanceService.name);
  private timer?: NodeJS.Timeout;

  constructor(private readonly prisma: PrismaService) {}

  onApplicationBootstrap(): void {
    const run = () =>
      void this.purge().catch(() =>
        this.logger.warn({ event: 'maintenance_failed' }),
      );
    run();
    this.timer = setInterval(run, DAY);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    clearInterval(this.timer);
  }

  async purge(now = new Date()): Promise<void> {
    const before = (days: number) => new Date(now.getTime() - days * DAY);
    const expired = { lt: before(EXPIRED_RETENTION_DAYS) };
    await this.prisma.session.deleteMany({ where: { expiresAt: expired } });
    await this.prisma.passwordReset.deleteMany({
      where: { expiresAt: expired },
    });
    await this.prisma.idempotencyRecord.deleteMany({
      where: { createdAt: { lt: before(IDEMPOTENCY_RETENTION_DAYS) } },
    });
  }
}
