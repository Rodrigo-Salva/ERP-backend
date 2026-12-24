import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { config } from 'dotenv';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import request from 'supertest';
import { dayKey } from '../../src/common/domain/time';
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
