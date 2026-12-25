import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { config } from 'dotenv';
import ExcelJS from 'exceljs';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import request from 'supertest';
import { addDaysToKey, dayKey, zonedTime } from '../../src/common/domain/time';
import { weekdayOf } from '../../src/modules/payroll/domain/shifts';
import { Environment } from '../../src/config/environment';
import { configureApp } from '../../src/configure-app';
import { PrismaService } from '../../src/database/prisma.service';
import { AuthService } from '../../src/modules/auth/services/auth.service';
import { PasswordService } from '../../src/modules/auth/services/password.service';
import { cleanupTestData } from '../support/cleanup';

config({ path: resolve(__dirname, '../../.env'), quiet: true });
const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl || !new URL(databaseUrl).pathname.endsWith('_test'))
  throw new Error(
    'Configura TEST_DATABASE_URL con una base dedicada cuyo nombre termine en _test.',
  );

type Body = Record<string, any>;
type Who = { org: string; token: string };
const ZONE = 'America/Lima';

const binary = (
  res: import('superagent').Response,
  done: (err: Error | null, body: Buffer) => void,
) => {
  const chunks: Buffer[] = [];
  res.on('data', (chunk: Buffer) => chunks.push(chunk));
  res.on('end', () => done(null, Buffer.concat(chunks)));
};

/** Mes anterior (AAAA-MM): ya terminó, así que sus días se pueden anotar y pagar sin depender de la fecha. */
const today = dayKey(new Date(), ZONE);
const [year, mon] = today.split('-').map(Number) as [number, number];
const previous =
  mon === 1 ? `${year - 1}-12` : `${year}-${String(mon - 1).padStart(2, '0')}`;
const day = (n: number) => `${previous}-${String(n).padStart(2, '0')}`;
const nextMonth = `${mon === 12 ? year + 1 : year}-${String(mon === 12 ? 1 : mon + 1).padStart(2, '0')}`;

describe('Asistencia y sueldos', () => {
  let app: INestApplication;
  let http: ReturnType<INestApplication['getHttpServer']>;
  const shop = { org: '', token: '' };
  const rival: Who = { org: '', token: '' };
  const userIds: string[] = [];
  const organizationIds: string[] = [];
  const ids: Record<string, string> = {};
  const prisma = new PrismaService(
    new ConfigService<Environment, true>({ DATABASE_URL: databaseUrl }),
  );
  const path = (resource: string, org = shop.org) =>
    `/api/v1/organizations/${org}/${resource}`;
  const get = (resource: string, who: Who = shop) =>
    request(http)
      .get(path(resource, who.org))
      .auth(who.token, { type: 'bearer' });
  const post = (resource: string, body: Body = {}, who: Who = shop) =>
    request(http)
      .post(path(resource, who.org))
      .auth(who.token, { type: 'bearer' })
      .send(body);
  const patch = (resource: string, body: Body, who: Who = shop) =>
    request(http)
      .patch(path(resource, who.org))
      .auth(who.token, { type: 'bearer' })
      .send(body);
  const mark = (
    employeeId: string,
    d: string,
    status: string,
    extra: Body = {},
  ) => post('attendance/mark', { employeeId, day: d, status, ...extra });
  const row = async (employeeId: string, month = previous) =>
    (
      (await get(`payroll?month=${month}`).expect(200)).body.items as Body[]
    ).find((i) => i.employeeId === employeeId)!;

  async function register(name: string) {
    const email = `sueldos-${randomUUID()}@example.com`;
    const token = (
      await app.get(AuthService).register(
        {
          email,
          password: 'integration-sueldos-only-2026',
          name: 'Propietario',
          organizationName: name,
          branchName: 'Principal',
          currency: 'PEN',
          locale: 'es-PE',
          timeZone: ZONE,
        },
        randomUUID(),
      )
    ).accessToken;
    const user = await prisma.user.findUniqueOrThrow({
      where: { email },
      include: { memberships: true },
    });
    userIds.push(user.id);
    const org = user.memberships[0]!.organizationId;
    organizationIds.push(org);
    return { org, token };
  }

  beforeAll(async () => {
    const { AppModule } = await import('../../src/app.module');
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService)
      .useValue(prisma)
      .compile();
    app = module.createNestApplication({ logger: false });
    configureApp(app);
    await app.init();
    http = app.getHttpServer();
    Object.assign(shop, await register('Panadería Sueldos'));
    Object.assign(rival, await register('Panadería Vecina'));
    ids.branch = (
      await prisma.branch.findFirstOrThrow({
        where: { organizationId: shop.org },
      })
    ).id;
  }, 90_000);

  afterAll(async () => {
    try {
      await cleanupTestData(prisma, organizationIds, userIds);
    } finally {
      if (app) await app.close();
      await prisma.$disconnect();
    }
  });

  it('registra personal con su sueldo y valida los datos', async () => {
    const base = { branchId: ids.branch, name: 'Rosa Quispe' };
    await post('employees', { ...base, baseSalary: '-5' }).expect(400);
    await post('employees', { ...base, baseSalary: '10.00001' }).expect(400);
    await post('employees', { ...base, baseSalary: '1000', extra: 1 }).expect(
      400,
    );
    await post('employees', {
      ...base,
      baseSalary: '1000',
      branchId: randomUUID(),
    }).expect(404);
    const rosa = (
      await post('employees', {
        ...base,
        position: 'Panadera',
        baseSalary: '3000.00',
      }).expect(201)
    ).body;
    ids.rosa = rosa.id as string;
    expect(rosa).toMatchObject({ name: 'Rosa Quispe', baseSalary: '3000' });
    ids.juan = (
      await post('employees', {
        branchId: ids.branch,
        name: 'Juan Pérez',
        baseSalary: '1000',
      }).expect(201)
    ).body.id as string;
    ids.gratis = (
      await post('employees', {
        branchId: ids.branch,
        name: 'Practicante',
        baseSalary: '0',
      }).expect(201)
    ).body.id as string;

    await patch(`employees/${ids.rosa}`, {}).expect(400);
    await patch(`employees/${randomUUID()}`, { name: 'X' }).expect(404);
    await patch(`employees/${ids.rosa}`, { phone: '999 111 222' }).expect(200);
    const names = (
      (await get('employees').expect(200)).body.items as Body[]
    ).map((e) => e.name);
    expect(names).toEqual(['Juan Pérez', 'Practicante', 'Rosa Quispe']);
  });

  it('marca entrada y salida de hoy una sola vez cada una', async () => {
    await post('attendance/check-out', { employeeId: ids.juan }).expect(409); // sin entrada
    const record = (
      await post('attendance/check-in', { employeeId: ids.juan }).expect(201)
    ).body;
    expect(record).toMatchObject({
      status: 'PRESENT',
      day: today,
      checkOut: null,
    });
    await post('attendance/check-in', { employeeId: ids.juan }).expect(409);
    const out = (
      await post('attendance/check-out', { employeeId: ids.juan }).expect(201)
    ).body;
    expect(out.checkOut).not.toBeNull();
    await post('attendance/check-out', { employeeId: ids.juan }).expect(409);
    await post('attendance/check-in', { employeeId: randomUUID() }).expect(404);

    const board = (await get('attendance').expect(200)).body;
    expect(board.day).toBe(today);
    const juan = (board.items as Body[]).find(
      (i) => i.employeeId === ids.juan,
    )!;
    expect(juan.record).toMatchObject({ status: 'PRESENT' });
    const rosa = (board.items as Body[]).find(
      (i) => i.employeeId === ids.rosa,
    )!;
    expect(rosa.record).toBeNull();
    // Una falta anotada hoy impide marcar entrada.
    await mark(ids.rosa!, today, 'ABSENT').expect(201);
    await post('attendance/check-in', { employeeId: ids.rosa }).expect(409);
    await mark(ids.rosa!, today, 'PRESENT', { checkIn: '08:00' }).expect(201); // se corrige
  });

  it('anota días pasados, rechaza futuros y datos incoherentes', async () => {
    await mark(ids.rosa!, nextMonth + '-15', 'ABSENT').expect(400); // futuro
    await mark(ids.rosa!, day(3), 'ABSENT', { checkIn: '08:00' }).expect(400);
    await mark(ids.rosa!, day(3), 'PRESENT', {
      checkIn: '18:00',
      checkOut: '08:00',
    }).expect(400);
    await mark(ids.rosa!, day(3), 'PRESENT', { checkOut: '18:00' }).expect(400);
    await mark(randomUUID(), day(3), 'ABSENT').expect(404);
    const present = (
      await mark(ids.rosa!, day(2), 'PRESENT', {
        checkIn: '08:00',
        checkOut: '17:30',
      }).expect(201)
    ).body;
    expect(
      new Date(present.checkOut).getTime() -
        new Date(present.checkIn).getTime(),
    ).toBe(9.5 * 3_600_000);
    await mark(ids.rosa!, day(3), 'ABSENT', { note: 'Sin aviso' }).expect(201);
    await mark(ids.rosa!, day(4), 'ABSENT').expect(201);
    await mark(ids.rosa!, day(5), 'JUSTIFIED', { note: 'Cita médica' }).expect(
      201,
    );
    // Corregir un día no duplica el registro.
    await mark(ids.rosa!, day(4), 'ABSENT', { note: 'Corregido' }).expect(201);
    expect(
      await prisma.attendance.count({
        where: { organizationId: shop.org, employeeId: ids.rosa, day: day(4) },
      }),
    ).toBe(1);
  });

  it('mide las tardanzas contra el turno, con tolerancia, y las suma en el mes', async () => {
    const base = {
      branchId: ids.branch,
      name: 'Turno Mañana',
      baseSalary: '1500',
    };
    await post('employees', { ...base, shiftStart: '8am' }).expect(400);
    await post('employees', {
      ...base,
      shiftStart: '08:00',
      lateToleranceMin: 500,
    }).expect(400);
    const turno = (
      await post('employees', {
        ...base,
        shiftStart: '08:00',
        lateToleranceMin: 10,
      }).expect(201)
    ).body;
    expect(turno).toMatchObject({ shiftStart: '08:00', lateToleranceMin: 10 });
    ids.turno = turno.id as string;

    const late = async (d: number, time: string) =>
      (await mark(ids.turno!, day(d), 'PRESENT', { checkIn: time }).expect(201))
        .body.lateMinutes as number;
    expect(await late(10, '07:55')).toBe(0); // antes de la hora
    expect(await late(11, '08:10')).toBe(0); // justo en la tolerancia
    expect(await late(12, '08:11')).toBe(11); // pasó la tolerancia: cuenta todo el retraso
    expect(await late(13, '09:30')).toBe(90);
    // Corregir la hora recalcula la tardanza.
    expect(await late(13, '08:00')).toBe(0);
    expect(await late(13, '09:30')).toBe(90);
    // Una falta no tiene tardanza.
    expect(
      (await mark(ids.turno, day(14), 'ABSENT').expect(201)).body.lateMinutes,
    ).toBe(0);
    // Sin turno nunca hay tardanza.
    expect(
      (
        await mark(ids.rosa!, day(20), 'PRESENT', { checkIn: '15:00' }).expect(
          201,
        )
      ).body.lateMinutes,
    ).toBe(0);

    expect(await row(ids.turno)).toMatchObject({
      lateDays: 2,
      lateMinutes: 101,
    });
    // Cambiar el turno afecta a lo que se marque desde entonces.
    await patch(`employees/${ids.turno}`, { shiftStart: null }).expect(200);
    expect(await late(15, '12:00')).toBe(0);
  });

  it('calcula el sueldo del mes: faltas, bonos, adelantos y descuentos', async () => {
    await post('payroll/adjustments', {
      employeeId: ids.rosa,
      month: previous,
      kind: 'BONUS',
      amount: '100',
    }).expect(201);
    const advance = (
      await post('payroll/adjustments', {
        employeeId: ids.rosa,
        month: previous,
        kind: 'ADVANCE',
        amount: '300',
        note: 'Adelanto quincena',
      }).expect(201)
    ).body;
    await post('payroll/adjustments', {
      employeeId: ids.rosa,
      month: previous,
      kind: 'DEDUCTION',
      amount: '50',
    }).expect(201);
    await post('payroll/adjustments', {
      employeeId: ids.rosa,
      month: previous,
      kind: 'BONUS',
      amount: '0',
    }).expect(400);
    await post('payroll/adjustments', {
      employeeId: ids.rosa,
      month: '2026-13',
      kind: 'BONUS',
      amount: '5',
    }).expect(400);
    await post('payroll/adjustments', {
      employeeId: ids.rosa,
      month: previous,
      kind: 'REGALO',
      amount: '5',
    }).expect(400);
    await post('payroll/adjustments', {
      employeeId: randomUUID(),
      month: previous,
      kind: 'BONUS',
      amount: '5',
    }).expect(404);

    const rosa = await row(ids.rosa!);
    // 3000 / 30 × 2 faltas = 200; la justificada no descuenta.
    expect(rosa).toMatchObject({
      baseSalary: '3000',
      absentDays: 2,
      justifiedDays: 1,
      presentDays: 2,
      absenceDiscount: '200',
      bonuses: '100',
      advances: '300',
      deductions: '50',
      net: '2550',
      paidAt: null,
    });
    expect(rosa.adjustments).toHaveLength(3);

    // Un ajuste anotado por error se quita mientras no se pague.
    await post(`payroll/adjustments/${advance.id}/remove`).expect(201);
    expect((await row(ids.rosa!)).net).toBe('2850');
    await post(`payroll/adjustments/${advance.id}/remove`).expect(404);
    await post('payroll/adjustments', {
      employeeId: ids.rosa,
      month: previous,
      kind: 'ADVANCE',
      amount: '300',
    }).expect(201);
    await get('payroll?month=ayer').expect(400);
  });

  it('paga el mes una sola vez, congela las cifras y genera el gasto «Sueldos»', async () => {
    await post('payroll/pay', {
      employeeId: ids.rosa,
      month: nextMonth,
    }).expect(400); // aún no empieza
    await post('payroll/pay', {
      employeeId: ids.rosa,
      month: today.slice(0, 7),
    }).expect(400); // el mes en curso todavía no termina
    await post('payroll/pay', {
      employeeId: randomUUID(),
      month: previous,
    }).expect(404);
    const results = await Promise.all(
      [1, 2, 3].map(() =>
        post('payroll/pay', { employeeId: ids.rosa, month: previous }),
      ),
    );
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409]);
    const payslip = results.find((r) => r.status === 201)!.body;
    expect(payslip).toMatchObject({
      net: '2550',
      absentDays: 2,
      absenceDiscount: '200',
    });

    const expenses = await prisma.expense.findMany({
      where: { organizationId: shop.org },
      include: { category: true },
    });
    expect(expenses).toHaveLength(1);
    expect(expenses[0]).toMatchObject({
      description: `Sueldo ${previous} · Rosa Quispe`,
      category: expect.objectContaining({ name: 'Sueldos' }),
    });
    expect(expenses[0]!.amount.toString()).toBe('2550');
    expect(expenses[0]!.id).toBe(payslip.expenseId);

    // Después de pagar nada del mes cambia.
    await post('payroll/adjustments', {
      employeeId: ids.rosa,
      month: previous,
      kind: 'BONUS',
      amount: '10',
    }).expect(409);
    await mark(ids.rosa!, day(9), 'ABSENT').expect(409);
    await patch(`employees/${ids.rosa}`, { baseSalary: '5000' }).expect(200);
    const frozen = await row(ids.rosa!);
    expect(frozen).toMatchObject({ baseSalary: '3000', net: '2550' });
    expect(frozen.paidAt).not.toBeNull();
  });

  it('exporta la planilla del mes en CSV y Excel, con lo ya pagado', async () => {
    const csv = (await get(`payroll-report/csv?month=${previous}`).expect(200))
      .text;
    expect(csv).toContain('"Persona"');
    expect(csv).toContain('Rosa Quispe');
    expect(csv).toContain('Juan Pérez');
    const xlsx = await get(`payroll-report/xlsx?month=${previous}`)
      .buffer(true)
      .parse(binary)
      .expect(200);
    expect(xlsx.type).toContain('spreadsheetml');
    expect(xlsx.headers['content-disposition']).toContain(
      `tendio-sueldos-${previous}`,
    );
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(xlsx.body as ArrayBuffer);
    const sheet = book.getWorksheet('Planilla')!;
    expect(sheet.getCell('A5').value).toBe('Persona');
    const names: unknown[] = [];
    sheet.eachRow((r) => names.push(r.getCell(1).value));
    expect(names).toEqual(
      expect.arrayContaining(['Rosa Quispe', 'Juan Pérez']),
    );
    // Rosa ya cobró: la hoja trae sus cifras congeladas (2550 netos).
    let rosaNet: unknown;
    sheet.eachRow((r) => {
      if (r.getCell(1).value === 'Rosa Quispe') rosaNet = r.getCell(16).value;
    });
    expect(rosaNet).toBe(2550);

    await get('payroll-report/csv?month=2026-13').expect(400);
    await get('payroll-report/csv').expect(400);
    await get('payroll-report/pdf?month=' + previous).expect(400);
    await request(http)
      .get(path(`payroll-report/csv?month=${previous}`))
      .expect(401);
    expect(
      (await get(`payroll-report/csv?month=${previous}`, rival).expect(200))
        .text,
    ).not.toContain('Rosa Quispe');
    await request(http)
      .get(path(`payroll-report/csv?month=${previous}`, rival.org))
      .auth(shop.token, { type: 'bearer' })
      .expect(404);
  });

  it('no paga si los adelantos superan el sueldo, y paga cero sin generar gasto', async () => {
    await post('payroll/adjustments', {
      employeeId: ids.juan,
      month: previous,
      kind: 'ADVANCE',
      amount: '1500',
    }).expect(201);
    expect((await row(ids.juan!)).net).toBe('-500');
    await post('payroll/pay', { employeeId: ids.juan, month: previous }).expect(
      409,
    );
    // Las faltas nunca descuentan más que el sueldo.
    for (const n of [1, 2, 3, 4])
      await mark(ids.gratis!, day(n), 'ABSENT').expect(201);
    expect(await row(ids.gratis!)).toMatchObject({
      absenceDiscount: '0',
      net: '0',
    });
    const before = await prisma.expense.count({
      where: { organizationId: shop.org },
    });
    const slip = (
      await post('payroll/pay', {
        employeeId: ids.gratis,
        month: previous,
      }).expect(201)
    ).body;
    expect(slip.expenseId).toBeNull();
    expect(
      await prisma.expense.count({ where: { organizationId: shop.org } }),
    ).toBe(before);
  });

  it('un empleado archivado deja de aparecer, salvo si ya cobró ese mes', async () => {
    await patch(`employees/${ids.juan}`, { archived: true }).expect(200);
    await patch(`employees/${ids.gratis}`, { archived: true }).expect(200);
    const listed = (
      (await get(`payroll?month=${previous}`).expect(200)).body.items as Body[]
    ).map((i) => i.name);
    // Se archivaron después de ese mes: siguen en él para poder liquidarlos.
    expect(listed).toContain('Practicante');
    expect(listed).toContain('Juan Pérez');
    // En los meses posteriores a su salida ya no aparecen.
    const later = (
      (await get(`payroll?month=${nextMonth}`).expect(200)).body.items as Body[]
    ).map((i) => i.name);
    expect(later).not.toContain('Juan Pérez');
    expect(later).not.toContain('Practicante');
    await post('attendance/check-in', { employeeId: ids.juan }).expect(404);
    // A quien se fue todavía se le puede anotar un descuento.
    await post('payroll/adjustments', {
      employeeId: ids.juan,
      month: previous,
      kind: 'DEDUCTION',
      amount: '10',
    }).expect(201);
  });

  it('un gerente de una sola sucursal no ve ni toca al personal de otra', async () => {
    const north = await prisma.branch.create({
      data: {
        organizationId: shop.org,
        name: 'Sucursal Norte',
        code: 'NORTE',
        timeZone: ZONE,
      },
    });
    const ernesto = (
      await post('employees', {
        branchId: north.id,
        name: 'Ernesto Norte',
        baseSalary: '1000',
      }).expect(201)
    ).body.id as string;
    const norteProfessional = (
      await post('professionals', {
        branchId: north.id,
        name: 'Pro Norte',
      }).expect(201)
    ).body.id as string;

    const email = `gerente-${randomUUID()}@example.com`;
    const user = await prisma.user.create({
      data: {
        email,
        name: 'Gerente Sur',
        passwordHash: await app
          .get(PasswordService)
          .hash('gerente-solo-pruebas-2026'),
      },
    });
    userIds.push(user.id);
    const membership = await prisma.membership.create({
      data: {
        organizationId: shop.org,
        userId: user.id,
        role: 'MANAGER',
        allBranches: false,
      },
    });
    await prisma.membershipBranch.create({
      data: {
        organizationId: shop.org,
        membershipId: membership.id,
        branchId: ids.branch!,
      },
    });
    const manager: Who = {
      org: shop.org,
      token: (
        await app
          .get(AuthService)
          .login({ email, password: 'gerente-solo-pruebas-2026' }, randomUUID())
      ).accessToken,
    };

    // No ve a los de la otra sucursal en ninguna lista.
    const names = async (resource: string) =>
      ((await get(resource, manager).expect(200)).body.items as Body[]).map(
        (i) => i.name,
      );
    expect(await names('employees')).not.toContain('Ernesto Norte');
    expect(await names('employees')).toContain('Rosa Quispe');
    expect(await names(`payroll?month=${previous}`)).not.toContain(
      'Ernesto Norte',
    );
    expect(await names('attendance')).not.toContain('Ernesto Norte');
    // Tampoco puede registrar, marcar, ajustar, pagar ni editar a uno de la otra sucursal.
    await post('attendance/check-in', { employeeId: ernesto }, manager).expect(
      404,
    );
    await post(
      'attendance/mark',
      { employeeId: ernesto, day: day(5), status: 'ABSENT' },
      manager,
    ).expect(404);
    await post(
      'payroll/adjustments',
      { employeeId: ernesto, month: previous, kind: 'BONUS', amount: '5' },
      manager,
    ).expect(404);
    await post(
      'payroll/pay',
      { employeeId: ernesto, month: previous },
      manager,
    ).expect(404);
    await patch(`employees/${ernesto}`, { name: 'Robo' }, manager).expect(404);
    await post(
      'employees',
      { branchId: north.id, name: 'Intruso', baseSalary: '1' },
      manager,
    ).expect(404);
    // Ni a los profesionales de esa sucursal.
    await post(
      'professionals',
      { branchId: north.id, name: 'Intruso' },
      manager,
    ).expect(404);
    await patch(
      `professionals/${norteProfessional}`,
      { name: 'Robo' },
      manager,
    ).expect(404);
    // Lo suyo sí.
    await post(
      'employees',
      { branchId: ids.branch, name: 'Del Sur', baseSalary: '800' },
      manager,
    ).expect(201);
    // Y el dueño sigue viendo todo.
    const ownerSees = async (resource: string) =>
      ((await get(resource).expect(200)).body.items as Body[]).map(
        (i) => i.name,
      );
    expect(await ownerSees('employees')).toContain('Ernesto Norte');
    expect(await ownerSees(`payroll?month=${previous}`)).toContain(
      'Ernesto Norte',
    );
  });

  it('suma la comisión al sueldo: lo que atiende su profesional y lo que vende su usuario, neto de anulaciones', async () => {
    const owner = await prisma.membership.findFirstOrThrow({
      where: { organizationId: shop.org },
    });
    const keyed = (resource: string, body: Body) =>
      request(http)
        .post(path(resource))
        .auth(shop.token, { type: 'bearer' })
        .set('Idempotency-Key', randomUUID())
        .send(body);

    // Un profesional con servicio, dos citas cobradas y una de ellas anulada.
    const stylist = (
      await post('professionals', {
        branchId: ids.branch,
        name: 'Lucía Torres',
        workDays: [0, 1, 2, 3, 4, 5, 6],
      }).expect(201)
    ).body.id as string;
    const service = (
      await post('services', {
        name: 'Corte',
        durationMin: 30,
        price: '100.00',
      }).expect(201)
    ).body.id as string;
    const customer = (
      await post('customers', { name: 'Clienta', consent: true }).expect(201)
    ).body.id as string;
    const register = await prisma.cashRegister.findFirstOrThrow({
      where: { organizationId: shop.org },
    });
    const session = (
      await keyed('cash-sessions', {
        cashRegisterId: register.id,
        opening: '0.00',
      }).expect(201)
    ).body.id as string;
    const cash = await prisma.paymentMethod.findFirstOrThrow({
      where: { organizationId: shop.org, isCash: true },
    });
    const future = addDaysToKey(today, 3);
    const charged: Body[] = [];
    for (const time of ['10:00', '11:00']) {
      const booked = (
        await post('appointments', {
          customerId: customer,
          professionalId: stylist,
          serviceId: service,
          startsAt: zonedTime(ZONE, future, time).toISOString(),
        }).expect(201)
      ).body;
      charged.push(
        (
          await keyed(`appointments/${booked.id}/charge`, {
            methodId: cash.id,
            cashSessionId: session,
          }).expect(201)
        ).body,
      );
    }
    await keyed(`sales/${charged[1]!.saleId}/cancel`, {
      reason: 'Se arrepintió',
      methodId: cash.id,
      cashSessionId: session,
      restock: false,
    }).expect(201);
    // Una venta suelta del usuario vendedor, de 200.
    const loose = await prisma.sale.create({
      data: {
        organizationId: shop.org,
        branchId: ids.branch!,
        warehouseId: (
          await prisma.warehouse.findFirstOrThrow({
            where: { organizationId: shop.org },
          })
        ).id,
        cashSessionId: session,
        actorId: owner.userId,
        status: 'CONFIRMED',
        folio: 'SUELTA-00000001',
        currency: 'PEN',
        moneyPrecision: 2,
        taxRate: 0,
        taxIncluded: false,
        total: '200',
        gross: '200',
        storeSnapshot: {},
        confirmedAt: new Date(),
      },
    });
    // Todo ocurrió "el mes pasado" para poder pagarlo.
    const lastMonth = new Date(`${day(10)}T17:00:00Z`);
    await prisma.appointment.updateMany({
      where: { organizationId: shop.org, professionalId: stylist },
      data: { paidAt: lastMonth },
    });
    await prisma.sale.updateMany({
      where: {
        organizationId: shop.org,
        id: {
          in: [loose.id, ...charged.map((c) => c.saleId as string)],
        },
      },
      data: { confirmedAt: lastMonth },
    });

    // Validaciones de la ficha.
    const base = { branchId: ids.branch, baseSalary: '1500.00' };
    await post('employees', {
      ...base,
      name: 'X',
      commissionRate: '100.5',
    }).expect(400);
    await post('employees', {
      ...base,
      name: 'X',
      professionalId: randomUUID(),
    }).expect(404);
    await post('employees', {
      ...base,
      name: 'X',
      userId: randomUUID(),
    }).expect(404);
    const lucia = (
      await post('employees', {
        ...base,
        name: 'Lucía Estilista',
        commissionRate: '15',
        professionalId: stylist,
      }).expect(201)
    ).body;
    expect(lucia).toMatchObject({
      commissionRate: '15',
      professionalId: stylist,
    });
    await post('employees', {
      ...base,
      name: 'Otra',
      professionalId: stylist,
    }).expect(409); // ya está vinculado
    const seller = (
      await post('employees', {
        ...base,
        name: 'Vendedor',
        commissionRate: '10',
        userId: owner.userId,
      }).expect(201)
    ).body;
    await post('employees', {
      ...base,
      name: 'Otro vendedor',
      userId: owner.userId,
    }).expect(409);
    await patch(`employees/${seller.id}`, { professionalId: stylist }).expect(
      409,
    );

    // 100 de la cita buena = 15 de comisión; la anulada no cuenta.
    const luciaRow = await row(lucia.id as string);
    expect(luciaRow).toMatchObject({
      commissionBase: '100',
      commission: '15',
      net: '1515',
    });
    // El vendedor: 10 % de su venta suelta (200); las citas no se le repiten.
    expect(await row(seller.id as string)).toMatchObject({
      commissionBase: '200',
      commission: '20',
      net: '1520',
    });

    // Al pagar, la comisión queda congelada en la boleta y en el gasto.
    const payslip = (
      await post('payroll/pay', {
        employeeId: lucia.id,
        month: previous,
      }).expect(201)
    ).body;
    expect(payslip).toMatchObject({
      commission: '15',
      commissionBase: '100',
      net: '1515',
    });
    const expense = await prisma.expense.findFirstOrThrow({
      where: {
        organizationId: shop.org,
        description: `Sueldo ${previous} · Lucía Estilista`,
      },
    });
    expect(expense.amount.toString()).toBe('1515');
    // Una venta posterior al pago no cambia lo congelado.
    await prisma.appointment.updateMany({
      where: { organizationId: shop.org, professionalId: stylist },
      data: { paidAmount: '9999' },
    });
    expect(await row(lucia.id as string)).toMatchObject({
      commission: '15',
      net: '1515',
    });

    // Sin comisión configurada no se calcula nada.
    await patch(`employees/${seller.id}`, { commissionRate: '0' }).expect(200);
    expect(await row(seller.id as string)).toMatchObject({
      commissionBase: '0',
      commission: '0',
    });
  });

  it('mide tardanzas y horas extra contra el turno de cada día, y paga la hora extra con su multiplicador', async () => {
    const dayOf = (weekday: number) =>
      Array.from({ length: 28 }, (_, i) => day(i + 1)).find(
        (d) => weekdayOf(d) === weekday,
      )!;
    const base = {
      branchId: ids.branch,
      name: 'Turnos',
      baseSalary: '3000.00',
    };
    // Datos inválidos.
    await post('employees', {
      ...base,
      shifts: { '1': { start: '17:00', end: '08:00' } },
    }).expect(400);
    await post('employees', {
      ...base,
      shifts: { '7': { start: '08:00' } },
    }).expect(400);
    await post('employees', { ...base, shifts: {} }).expect(400);
    await post('employees', { ...base, overtimeMultiplier: '11' }).expect(400);
    await post('employees', { ...base, dailyHours: '0' }).expect(400);

    const worker = (
      await post('employees', {
        ...base,
        lateToleranceMin: 10,
        overtimeMultiplier: '1.5',
        dailyHours: '8',
        shifts: {
          '1': { start: '08:00', end: '17:00' },
          '6': { start: '09:00', end: '13:00' },
        },
      }).expect(201)
    ).body;
    expect(worker.shifts).toEqual({
      '1': { start: '08:00', end: '17:00' },
      '6': { start: '09:00', end: '13:00' },
    });
    // Lunes: llegó 30 min tarde y salió 1 h después. Sábado: dentro de la tolerancia.
    // Miércoles descansa: lo trabajado es todo extra.
    const monday = (
      await mark(worker.id, dayOf(1), 'PRESENT', {
        checkIn: '08:30',
        checkOut: '18:00',
      }).expect(201)
    ).body;
    expect(monday).toMatchObject({ lateMinutes: 30, overtimeMinutes: 60 });
    expect(
      (
        await mark(worker.id, dayOf(6), 'PRESENT', {
          checkIn: '09:05',
          checkOut: '13:05',
        }).expect(201)
      ).body,
    ).toMatchObject({ lateMinutes: 0, overtimeMinutes: 0 });
    expect(
      (
        await mark(worker.id, dayOf(3), 'PRESENT', {
          checkIn: '10:00',
          checkOut: '12:00',
        }).expect(201)
      ).body,
    ).toMatchObject({ lateMinutes: 0, overtimeMinutes: 120 });

    // 3 horas extra × (3000 / 30 / 8 = 12.50 por hora) × 1.5 = 56.25.
    const figures = await row(worker.id as string);
    expect(figures).toMatchObject({
      lateDays: 1,
      lateMinutes: 30,
      overtimeMinutes: 180,
      overtime: '56.25',
      net: '3056.25',
    });

    // Sin multiplicador las horas extra se anotan, pero no se pagan.
    await patch(`employees/${worker.id}`, { overtimeMultiplier: '0' }).expect(
      200,
    );
    expect(await row(worker.id as string)).toMatchObject({
      overtimeMinutes: 180,
      overtime: '0',
      net: '3000',
    });
    await patch(`employees/${worker.id}`, { overtimeMultiplier: '1.5' }).expect(
      200,
    );

    // Quitar los turnos deja la ficha sin horario.
    const legacy = (
      await post('employees', {
        ...base,
        name: 'Entrada única',
        shiftStart: '08:00',
        overtimeMultiplier: '2',
      }).expect(201)
    ).body;
    expect(
      (
        await mark(legacy.id, dayOf(1), 'PRESENT', {
          checkIn: '08:30',
          checkOut: '21:00',
        }).expect(201)
      ).body,
    ).toMatchObject({ lateMinutes: 30, overtimeMinutes: 0 }); // sin salida de turno no hay extra
    await patch(`employees/${worker.id}`, { shifts: null }).expect(200);
    expect((await row(worker.id as string)).overtimeMinutes).toBe(180); // lo ya anotado no cambia

    // Al pagar, las horas extra quedan congeladas.
    await patch(`employees/${worker.id}`, {
      shifts: {
        '1': { start: '08:00', end: '17:00' },
      },
    }).expect(200);
    const payslip = (
      await post('payroll/pay', {
        employeeId: worker.id,
        month: previous,
      }).expect(201)
    ).body;
    expect(payslip).toMatchObject({
      overtimeMinutes: 180,
      overtime: '56.25',
      net: '3056.25',
    });
    await patch(`employees/${worker.id}`, { overtimeMultiplier: '3' }).expect(
      200,
    );
    expect(await row(worker.id as string)).toMatchObject({
      overtime: '56.25',
      net: '3056.25',
    });
  });

  it('exige sesión y no mezcla datos de otra tienda', async () => {
    await request(http).get(path('employees')).expect(401);
    expect((await get('employees', rival).expect(200)).body.items).toHaveLength(
      0,
    );
    expect(
      (await get(`payroll?month=${previous}`, rival).expect(200)).body.items,
    ).toHaveLength(0);
    await patch(`employees/${ids.rosa}`, { name: 'Robo' }, rival).expect(404);
    await post('attendance/check-in', { employeeId: ids.rosa }, rival).expect(
      404,
    );
    await post(
      'payroll/pay',
      { employeeId: ids.rosa, month: previous },
      rival,
    ).expect(404);
    await request(http)
      .get(path('employees', rival.org))
      .auth(shop.token, { type: 'bearer' })
      .expect(404);
  });
});
