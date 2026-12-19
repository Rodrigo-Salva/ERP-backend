import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { execFile } from 'node:child_process';
import { createReadStream, existsSync } from 'node:fs';
import { mkdir, readdir, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { Actor, DomainService } from '../../../common/domain/domain.service';

const run = promisify(execFile);
const NAME = /^erp-[A-Za-z0-9_]+-\d{8}T\d{6}Z\.dump$/;

/**
 * Respaldos desde la pantalla. Reusa `scripts/db/db-tools.js` (pg_dump). Solo se habilita con
 * BACKUP_UI_ENABLED=true y cuando la base tiene una única tienda, porque el archivo contiene
 * toda la base de datos. Restaurar sigue siendo un paso manual (`npm run db:restore`).
 */
@Injectable()
export class BackupsService {
  constructor(private readonly domain: DomainService) {}
  private running = false;

  private directory() {
    return resolve(process.env.BACKUP_DIR ?? join(process.cwd(), 'backups'));
  }
  private async guard(actor: Actor) {
    await this.domain.authorize(this.domain.db, actor, 'admin');
    if (process.env.BACKUP_UI_ENABLED !== 'true')
      throw new ForbiddenException(
        'Los respaldos desde la pantalla están desactivados (BACKUP_UI_ENABLED).',
      );
    if ((await this.domain.db.organization.count()) !== 1)
      throw new ForbiddenException(
        'Hay más de una tienda en esta base: el respaldo completo no se ofrece desde la pantalla.',
      );
  }

  async status(actor: Actor) {
    await this.domain.authorize(this.domain.db, actor, 'admin');
    const enabled =
      process.env.BACKUP_UI_ENABLED === 'true' &&
      (await this.domain.db.organization.count()) === 1;
    return { enabled, items: enabled ? await this.list() : [] };
  }
  private async list() {
    const dir = this.directory();
    if (!existsSync(dir)) return [];
    const items = await Promise.all(
      (await readdir(dir))
        .filter((name) => NAME.test(name))
        .map(async (name) => {
          const info = await stat(join(dir, name));
          return { name, size: info.size, createdAt: info.mtime.toISOString() };
        }),
    );
    return items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  async create(actor: Actor) {
    await this.guard(actor);
    if (this.running)
      throw new ConflictException('Ya hay un respaldo en curso.');
    this.running = true;
    try {
      await mkdir(this.directory(), { recursive: true });
      await run(
        process.execPath,
        [join(process.cwd(), 'scripts/db/db-tools.js'), 'backup'],
        { env: process.env, timeout: 5 * 60_000 },
      );
    } catch {
      throw new ConflictException(
        'No se pudo crear el respaldo. Revisa backups/backup.log.',
      );
    } finally {
      this.running = false;
    }
    return { items: await this.list() };
  }
  async file(actor: Actor, name: string) {
    await this.guard(actor);
    if (!NAME.test(name)) throw new NotFoundException();
    const path = join(this.directory(), name);
    if (!existsSync(path)) throw new NotFoundException();
    return { stream: createReadStream(path), size: (await stat(path)).size };
  }
}
