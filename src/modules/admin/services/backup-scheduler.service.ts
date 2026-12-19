import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readdir, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const NAME = /^erp-[A-Za-z0-9_]+-\d{8}T\d{6}Z\.dump$/;
const HOUR = 3_600_000;
/** Cada cuánto se revisa si toca un respaldo (el intervalo real es BACKUP_AUTO_HOURS). */
const CHECK_EVERY = 10 * 60_000;

/**
 * Respaldos automáticos: con BACKUP_AUTO_HOURS > 0 el servidor crea una copia cuando la última
 * es más vieja que ese intervalo. Usa `scripts/db/db-tools.js` (pg_dump, rotación y copia externa).
 * Si el servidor estuvo apagado, el respaldo se hace al volver a encenderlo.
 */
@Injectable()
export class BackupSchedulerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(BackupSchedulerService.name);
  private timer?: NodeJS.Timeout;
  private running = false;

  onModuleInit(): void {
    if (this.hours() <= 0) return;
    this.logger.log(
      `Respaldos automáticos cada ${this.hours()} hora(s) en ${this.directory()}`,
    );
    const tick = () => void this.checkAndRun();
    setTimeout(tick, 30_000).unref(); // deja arrancar el servidor primero
    this.timer = setInterval(tick, CHECK_EVERY);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    clearInterval(this.timer);
  }

  private hours(): number {
    const value = Number(process.env.BACKUP_AUTO_HOURS ?? 0);
    return Number.isFinite(value) && value > 0 ? Math.min(value, 168) : 0;
  }

  private directory(): string {
    return resolve(process.env.BACKUP_DIR ?? join(process.cwd(), 'backups'));
  }

  /** Fecha del último respaldo, o null si no hay ninguno. */
  async lastBackupAt(): Promise<Date | null> {
    const dir = this.directory();
    if (!existsSync(dir)) return null;
    let latest: Date | null = null;
    for (const name of await readdir(dir)) {
      if (!NAME.test(name)) continue;
      const { mtime } = await stat(join(dir, name));
      if (!latest || mtime > latest) latest = mtime;
    }
    return latest;
  }

  async isDue(now = new Date()): Promise<boolean> {
    const hours = this.hours();
    if (hours <= 0) return false;
    const last = await this.lastBackupAt();
    return !last || now.getTime() - last.getTime() >= hours * HOUR;
  }

  /** Crea el respaldo si toca. Devuelve si lo intentó. Nunca lanza. */
  async checkAndRun(now = new Date()): Promise<boolean> {
    if (this.running || !(await this.isDue(now))) return false;
    this.running = true;
    try {
      await mkdir(this.directory(), { recursive: true });
      await this.backup();
      this.logger.log('Respaldo automático creado');
    } catch {
      this.logger.error(
        'El respaldo automático falló. Revisa backups/backup.log',
      );
    } finally {
      this.running = false;
    }
    return true;
  }

  /** Aparte para poder reemplazarlo en las pruebas. */
  protected async backup(): Promise<void> {
    await exec(
      process.execPath,
      [join(process.cwd(), 'scripts/db/db-tools.js'), 'backup'],
      { env: process.env, timeout: 10 * 60_000 },
    );
  }
}
