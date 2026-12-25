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

describe('Panel: lo operativo del día', () => {
  let app: INestApplication;
  let http: ReturnType<INestApplication['getHttpServer']>;
  const shop = { org: '', token: '' };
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
  const operations = async (who: Who = shop) =>
    (await get('dashboard', who).expect(200)).body.operations as Body;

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
    const email = `panel-${randomUUID()}@example.com`;
    shop.token = (
      await app.get(AuthService).register(
        {
          email,
          password: 'integration-panel-only-2026',
          name: 'Propietario',
          organizationName: 'Salón Panel',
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
    ids.owner = user.id;
    shop.org = user.memberships[0]!.organizationId;
    organizationIds.push(shop.org);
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

  it('sin movimiento, todo está en cero y no hay próxima cita', async () => {
    const ops = await operations();
    expect(ops.appointments).toEqual({
      today: 0,
      pending: 0,
      completed: 0,
      unpaid: 0,
      next: null,
    });
    expect(ops.deliveries).toEqual({ pending: 0, assigned: 0, onTheWay: 0 });
    expect(ops.attendance).toMatchObject({ employees: 0, notMarked: 0 });
    expect(ops.production).toMatchObject({ runsToday: 0 });
  });

  it('cuenta las citas de hoy por estado, las sin cobrar y la próxima', async () => {
    const customer = (
      await post('customers', { name: 'Ana Cliente', consent: true }).expect(
        201,
      )
    ).body.id as string;
    const service = (
      await post('services', {
        name: 'Corte',
        durationMin: 30,
        price: '40',
      }).expect(201)
    ).body.id as string;
    const pro = (
      await post('professionals', {
        branchId: ids.branch,
        name: 'Lucía Pro',
      }).expect(201)
    ).body.id as string;
    const now = Date.now();
    const startOfDay = new Date(
      (await get('dashboard').expect(200)).body.period.from as string,
    ).getTime();
    const base = {
      organizationId: shop.org,
      branchId: ids.branch!,
      customerId: customer,
      professionalId: pro,
      serviceId: service,
      actorId: ids.owner!,
      serviceName: 'Corte',
      price: 40,
    };
    const at = (ms: number, status: string) => ({
      ...base,
      status,
      startsAt: new Date(ms),
      endsAt: new Date(ms + 30 * 60_000),
    });
    await prisma.appointment.createMany({
      data: [
        at(now + 60_000, 'SCHEDULED'), // la próxima
        at(now + 120_000, 'CONFIRMED'),
        at(startOfDay + 60_000, 'COMPLETED'), // atendida y sin cobrar
        at(startOfDay + 3_600_000, 'CANCELLED'), // no cuenta
        at(now + 3 * 86_400_000, 'SCHEDULED'), // otro día: no cuenta hoy
      ],
    });
    const ops = await operations();
    expect(ops.appointments).toMatchObject({
      today: 3,
      pending: 2,
      completed: 1,
      unpaid: 1,
      next: {
        customerName: 'Ana Cliente',
        serviceName: 'Corte',
        professionalName: 'Lucía Pro',
      },
    });
    expect(
      new Date((ops.appointments as Body).next.startsAt as string).getTime(),
    ).toBe(now + 60_000);
  });

  it('resume la asistencia de hoy: presentes, faltas, sin anotar y tardanzas', async () => {
    const make = async (name: string, extra: Body = {}) =>
      (
        await post('employees', {
          branchId: ids.branch,
          name,
          baseSalary: '1000',
          ...extra,
        }).expect(201)
      ).body.id as string;
    const puntual = await make('Puntual');
    const tarde = await make('Tardón', {
      shiftStart: '00:00',
      lateToleranceMin: 0,
    });
    const falto = await make('Faltón');
    await make('Sin Marcar');
    await post('attendance/check-in', { employeeId: puntual }).expect(201);
    await post('attendance/check-in', { employeeId: tarde }).expect(201);
    await post('attendance/mark', {
      employeeId: falto,
      day: dayKey(new Date(), ZONE),
      status: 'ABSENT',
    }).expect(201);
    expect((await operations()).attendance).toEqual({
      employees: 4,
      present: 2,
      absent: 1,
      justified: 0,
      notMarked: 1,
      late: 1,
    });
  });

  it('el cajero ve citas y reparto, pero no la asistencia ni la producción', async () => {
    const email = `cajero-panel-${randomUUID()}@example.com`;
    const user = await prisma.user.create({
      data: {
        email,
        name: 'Cajero',
        passwordHash: await app
          .get(PasswordService)
          .hash('cajero-solo-pruebas-2026'),
      },
    });
    userIds.push(user.id);
    await prisma.membership.create({
      data: {
        organizationId: shop.org,
        userId: user.id,
        role: 'CASHIER',
        allBranches: true,
      },
    });
    const cashier: Who = {
      org: shop.org,
      token: (
        await app
          .get(AuthService)
          .login({ email, password: 'cajero-solo-pruebas-2026' }, randomUUID())
      ).accessToken,
    };
    const ops = await operations(cashier);
    expect(ops.appointments).toMatchObject({ today: 3 });
    expect(ops.deliveries).toBeDefined();
    expect(ops.attendance).toBeNull();
    expect(ops.production).toBeNull();
  });
});
