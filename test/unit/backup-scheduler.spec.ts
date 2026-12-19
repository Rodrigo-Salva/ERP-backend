import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BackupSchedulerService } from '../../src/modules/admin/services/backup-scheduler.service';

class Spy extends BackupSchedulerService {
  calls = 0;
  fail = false;
  protected override backup(): Promise<void> {
    this.calls += 1;
    return this.fail ? Promise.reject(new Error('pg_dump')) : Promise.resolve();
  }
}

describe('Respaldos automáticos', () => {
  let dir: string;
  const saved = { ...process.env };
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'tendio-bk-'));
    process.env.BACKUP_DIR = dir;
  });
  afterEach(async () => {
    process.env = { ...saved };
    await rm(dir, { recursive: true, force: true });
  });
  const dump = async (name: string, at: Date) => {
    const path = join(dir, name);
    await writeFile(path, 'x');
    await utimes(path, at, at);
  };

  it('no hace nada si BACKUP_AUTO_HOURS está apagado', async () => {
    delete process.env.BACKUP_AUTO_HOURS;
    const s = new Spy();
    expect(await s.checkAndRun()).toBe(false);
    expect(s.calls).toBe(0);
  });

  it('respalda cuando no hay ninguno', async () => {
    process.env.BACKUP_AUTO_HOURS = '24';
    const s = new Spy();
    expect(await s.checkAndRun()).toBe(true);
    expect(s.calls).toBe(1);
  });

  it('respalda solo si el último pasó del intervalo', async () => {
    process.env.BACKUP_AUTO_HOURS = '24';
    const now = new Date('2026-12-20T12:00:00Z');
    await dump(
      'erp-erp_dev-20261220T060000Z.dump',
      new Date('2026-12-20T06:00:00Z'),
    );
    await dump('otro-archivo.txt', new Date('2020-01-01T00:00:00Z')); // se ignora
    const s = new Spy();
    expect(await s.checkAndRun(now)).toBe(false); // hace 6 h
    expect(await s.checkAndRun(new Date('2026-12-21T06:00:01Z'))).toBe(true); // pasó un día
    expect(s.calls).toBe(1);
  });

  it('un fallo no lanza y se reintenta en la siguiente revisión', async () => {
    process.env.BACKUP_AUTO_HOURS = '1';
    const s = new Spy();
    s.fail = true;
    await expect(s.checkAndRun()).resolves.toBe(true);
    s.fail = false;
    await expect(s.checkAndRun()).resolves.toBe(true);
    expect(s.calls).toBe(2);
  });
});
