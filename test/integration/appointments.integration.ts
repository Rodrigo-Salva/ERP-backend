import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { config } from 'dotenv';
import ExcelJS from 'exceljs';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import request from 'supertest';
import { addDaysToKey, dayKey, zonedTime } from '../../src/common/domain/time';
import { Environment } from '../../src/config/environment';
import { configureApp } from '../../src/configure-app';
import { PrismaService } from '../../src/database/prisma.service';
import { AuthService } from '../../src/modules/auth/services/auth.service';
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

/** Próximo día (AAAA-MM-DD) con ese día de la semana, al menos 2 días adelante. */
function nextDay(weekday: number): string {
  let day = addDaysToKey(dayKey(new Date(), ZONE), 2);
  while (new Date(`${day}T12:00:00Z`).getUTCDay() !== weekday)
    day = addDaysToKey(day, 1);
  return day;
}
const at = (day: string, time: string) =>
  zonedTime(ZONE, day, time).toISOString();

describe('Citas y reservas', () => {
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

  async function register(name: string) {
    const email = `citas-${randomUUID()}@example.com`;
    const token = (
      await app.get(AuthService).register(
        {
          email,
          password: 'integration-citas-only-2026',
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

  const slots = async (day: string, exceptId?: string) =>
    (
      (
        await get(
          `appointments/availability?professionalId=${ids.ana}&serviceId=${ids.corte}&day=${day}${exceptId ? `&exceptId=${exceptId}` : ''}`,
        ).expect(200)
      ).body.slots as Array<{ label: string }>
    ).map((s) => s.label);
  const book = (time: string, day: string, extra: Body = {}) =>
    post('appointments', {
      customerId: ids.cliente,
      professionalId: ids.ana,
      serviceId: ids.corte,
      startsAt: at(day, time),
      ...extra,
    });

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
    Object.assign(shop, await register('Salón Aurora'));
    Object.assign(rival, await register('Salón Vecino'));
    ids.branch = (
      await prisma.branch.findFirstOrThrow({
        where: { organizationId: shop.org },
      })
    ).id;
    ids.cliente = (
      await post('customers', { name: 'María Pérez', consent: true }).expect(
        201,
      )
    ).body.id as string;
  }, 90_000);

  afterAll(async () => {
    try {
      await cleanupTestData(prisma, organizationIds, userIds);
    } finally {
      if (app) await app.close();
      await prisma.$disconnect();
    }
  });

  it('crea servicios y profesionales con horario, y valida sus datos', async () => {
    await post('services', {
      name: 'Corte',
      durationMin: 3,
      price: '50.00',
    }).expect(400);
    await post('services', {
      name: 'Corte',
      durationMin: 30,
      price: '-1',
    }).expect(400);
    await post('services', { name: '', durationMin: 30, price: '10' }).expect(
      400,
    );
    const corte = (
      await post('services', {
        name: 'Corte',
        durationMin: 30,
        price: '50.00',
      }).expect(201)
    ).body;
    ids.corte = corte.id as string;
    expect(corte).toMatchObject({
      name: 'Corte',
      durationMin: 30,
      price: '50',
    });
    ids.largo = (
      await post('services', {
        name: 'Tinte',
        durationMin: 120,
        price: '180',
      }).expect(201)
    ).body.id as string;

    // Un precio con más decimales que los de la moneda se rechaza al guardar, no al cobrar.
    await post('services', {
      name: 'Raro',
      durationMin: 30,
      price: '10.5555',
    }).expect(400);
    await patch(`services/${ids.corte}`, {}).expect(400);
    await patch(`services/${randomUUID()}`, { name: 'X' }).expect(404);
    expect(
      (await patch(`services/${ids.corte}`, { price: '55' }).expect(200)).body,
    ).toMatchObject({ price: '55' });
    await patch(`services/${ids.corte}`, { price: '50.00' }).expect(200);

    const base = { branchId: ids.branch, name: 'Ana' };
    await post('professionals', {
      ...base,
      workStart: '12:00',
      workEnd: '09:00',
    }).expect(400);
    await post('professionals', { ...base, workStart: '9am' }).expect(400);
    await post('professionals', { ...base, workDays: [] }).expect(400);
    await post('professionals', { ...base, workDays: [1, 1] }).expect(400);
    await post('professionals', { ...base, branchId: randomUUID() }).expect(
      404,
    );
    const ana = (
      await post('professionals', {
        ...base,
        workStart: '09:00',
        workEnd: '12:00',
        workDays: [1, 2, 3, 4, 5],
      }).expect(201)
    ).body;
    ids.ana = ana.id as string;
    expect(ana).toMatchObject({ workStart: '09:00', workEnd: '12:00' });
    // Un horario editado debe seguir siendo coherente.
    await patch(`professionals/${ids.ana}`, { workStart: '13:00' }).expect(409);
    await patch(`professionals/${ids.ana}`, { phone: '999 888 777' }).expect(
      200,
    );

    const services = (await get('services').expect(200)).body.items as Body[];
    expect(services.map((s) => s.name)).toEqual(['Corte', 'Tinte']);
    expect((await get('professionals').expect(200)).body.items).toHaveLength(1);
  });

  it('ofrece solo los horarios libres dentro del horario de trabajo', async () => {
    const wednesday = nextDay(3);
    const free = await slots(wednesday);
    // 09:00 a 11:30 cada 15 minutos: el último turno de 30 min que cabe antes de las 12:00.
    expect(free[0]).toBe('09:00');
    expect(free.at(-1)).toBe('11:30');
    expect(free).toHaveLength(11);
    // Sábado: no atiende.
    expect(await slots(nextDay(6))).toEqual([]);
    // Un servicio largo deja menos horarios: el tinte (2 h) solo cabe a las 09:00 y 10:00 (+15 y +30...).
    const long = (
      await get(
        `appointments/availability?professionalId=${ids.ana}&serviceId=${ids.largo}&day=${wednesday}`,
      ).expect(200)
    ).body.slots as Array<{ label: string }>;
    expect(long.map((s) => s.label)).toEqual([
      '09:00',
      '09:15',
      '09:30',
      '09:45',
      '10:00',
    ]);
    await get(
      `appointments/availability?professionalId=${randomUUID()}&serviceId=${ids.corte}&day=${wednesday}`,
    ).expect(404);
    await get(
      `appointments/availability?professionalId=${ids.ana}&serviceId=${ids.corte}&day=ayer`,
    ).expect(400);
  });

  it('agenda una cita, bloquea su horario y rechaza cruces, fuera de horario y pasado', async () => {
    const wednesday = nextDay(3);
    const created = (
      await book('10:00', wednesday, { note: 'Primera vez' }).expect(201)
    ).body;
    ids.cita = created.id as string;
    expect(created).toMatchObject({
      status: 'SCHEDULED',
      serviceName: 'Corte',
      price: '50',
      note: 'Primera vez',
    });
    expect(
      new Date(created.endsAt).getTime() - new Date(created.startsAt).getTime(),
    ).toBe(30 * 60_000);

    const free = await slots(wednesday);
    for (const taken of ['09:45', '10:00', '10:15'])
      expect(free).not.toContain(taken);
    for (const open of ['09:30', '10:30']) expect(free).toContain(open);

    await book('10:00', wednesday).expect(409); // mismo horario
    await book('10:15', wednesday).expect(409); // se cruza
    await book('11:45', wednesday).expect(409); // termina 12:15, fuera del horario
    await book('08:30', wednesday).expect(409); // antes de abrir
    await book('10:00', nextDay(6)).expect(409); // sábado: no atiende
    await post('appointments', {
      customerId: ids.cliente,
      professionalId: ids.ana,
      serviceId: ids.corte,
      startsAt: new Date(Date.now() - 3_600_000).toISOString(),
    }).expect(400);
    await book('10:30', wednesday, { customerId: randomUUID() }).expect(404);
    await book('10:30', wednesday, { serviceId: randomUUID() }).expect(404);
    await book('10:30', wednesday, { professionalId: randomUUID() }).expect(
      404,
    );
    await post('appointments', { customerId: ids.cliente }).expect(400);
  });

  it('con dos pedidos a la vez por el mismo horario, solo uno se queda', async () => {
    const thursday = nextDay(4);
    const results = await Promise.all(
      [0, 1, 2].map(() => book('09:00', thursday)),
    );
    const statuses = results.map((r) => r.status).sort();
    expect(statuses).toEqual([201, 409, 409]);
    expect(
      await prisma.appointment.count({
        where: {
          organizationId: shop.org,
          professionalId: ids.ana,
          startsAt: new Date(at(thursday, '09:00')),
        },
      }),
    ).toBe(1);
  });

  it('confirma, cancela (liberando el horario), marca no asistió y completa', async () => {
    const wednesday = nextDay(3);
    expect(
      (await post(`appointments/${ids.cita}/confirm`).expect(201)).body.status,
    ).toBe('CONFIRMED');
    await post(`appointments/${ids.cita}/confirm`).expect(409);
    // Aún no llegó la hora: no se puede marcar que no asistió.
    await post(`appointments/${ids.cita}/no-show`).expect(409);

    const cancelled = (
      await post(`appointments/${ids.cita}/cancel`, {
        reason: 'El cliente avisó',
      }).expect(201)
    ).body;
    expect(cancelled).toMatchObject({
      status: 'CANCELLED',
      cancelReason: 'El cliente avisó',
    });
    await post(`appointments/${ids.cita}/cancel`).expect(409);
    await post(`appointments/${ids.cita}/complete`).expect(409);
    expect(await slots(wednesday)).toContain('10:00'); // el horario volvió a quedar libre

    // Una cita que ya pasó sin que llegara el cliente.
    const past = await prisma.appointment.create({
      data: {
        organizationId: shop.org,
        branchId: ids.branch!,
        customerId: ids.cliente!,
        professionalId: ids.ana!,
        serviceId: ids.corte!,
        actorId: userIds[0]!,
        startsAt: new Date(Date.now() - 7_200_000),
        endsAt: new Date(Date.now() - 5_400_000),
        serviceName: 'Corte',
        price: 50,
      },
    });
    expect(
      (await post(`appointments/${past.id}/no-show`).expect(201)).body.status,
    ).toBe('NO_SHOW');
    await post(`appointments/${past.id}/no-show`).expect(409);

    const next = (await book('11:00', wednesday).expect(201)).body;
    expect(
      (await post(`appointments/${next.id}/complete`).expect(201)).body.status,
    ).toBe('COMPLETED');
    await post(`appointments/${randomUUID()}/confirm`).expect(404);
  });

  it('reprograma una cita sin chocar con su propio horario, y vuelve a pedir confirmación', async () => {
    const friday = nextDay(5);
    const first = (await book('10:00', friday).expect(201)).body;
    const second = (await book('11:00', friday).expect(201)).body;
    await post(`appointments/${first.id}/confirm`).expect(201);

    await post(`appointments/${first.id}/reschedule`, {
      startsAt: at(friday, '11:00'),
    }).expect(409); // ocupado por la segunda
    // Correrla 15 min se cruza con su propio horario anterior, y eso está permitido.
    const moved = (
      await post(`appointments/${first.id}/reschedule`, {
        startsAt: at(friday, '10:15'),
      }).expect(201)
    ).body;
    expect(moved).toMatchObject({ status: 'SCHEDULED' });
    expect(new Date(moved.startsAt).toISOString()).toBe(at(friday, '10:15'));
    expect(await slots(friday, first.id)).toContain('10:00');
    await post(`appointments/${first.id}/reschedule`, {
      startsAt: at(friday, '12:00'),
    }).expect(409); // fuera de horario
    await post(`appointments/${first.id}/reschedule`, {
      startsAt: new Date(Date.now() - 3_600_000).toISOString(),
    }).expect(400);
    await post(`appointments/${second.id}/cancel`).expect(201);
    await post(`appointments/${second.id}/reschedule`, {
      startsAt: at(friday, '09:00'),
    }).expect(409); // ya cancelada
    await post(`appointments/${first.id}/cancel`).expect(201);
  });

  it('lista por día, profesional y estado, y no deja archivar a quien tiene citas pendientes', async () => {
    const monday = nextDay(1);
    const booked = (await book('09:30', monday).expect(201)).body;
    const day = (status = '') =>
      get(
        `appointments?fromDay=${monday}&toDay=${monday}${status}&professionalId=${ids.ana}`,
      ).expect(200);
    const listed = (await day()).body;
    expect(listed.timeZone).toBe(ZONE);
    expect(listed.items).toEqual([
      expect.objectContaining({
        id: booked.id,
        customerName: 'María Pérez',
        professionalName: 'Ana',
        serviceName: 'Corte',
      }),
    ]);
    expect((await day('&status=CANCELLED')).body.items).toHaveLength(0);
    await get(`appointments?fromDay=${monday}`).expect(400);
    await get(
      `appointments?fromDay=${addDaysToKey(monday, 1)}&toDay=${monday}`,
    ).expect(400);
    await get(
      `appointments?fromDay=${monday}&toDay=${monday}&status=RARO`,
    ).expect(400);

    await patch(`professionals/${ids.ana}`, { archived: true }).expect(409);
  });

  it('cobrar la cita genera una venta real: recibo, caja, sin existencias, y se puede anular', async () => {
    const tuesday = nextDay(2);
    const keyed = (resource: string, body: Body, key: string = randomUUID()) =>
      request(http)
        .post(path(resource))
        .auth(shop.token, { type: 'bearer' })
        .set('Idempotency-Key', key)
        .send(body);
    const cash = await prisma.paymentMethod.findFirstOrThrow({
      where: { organizationId: shop.org, isCash: true },
    });
    const yape = await prisma.paymentMethod.create({
      data: {
        organizationId: shop.org,
        code: 'YAPE_CITAS',
        name: 'Yape',
        requiresReference: true,
      },
    });
    const register = await prisma.cashRegister.findFirstOrThrow({
      where: { organizationId: shop.org },
    });
    const session = (
      await keyed('cash-sessions', {
        cashRegisterId: register.id,
        opening: '0.00',
      }).expect(201)
    ).body.id as string;
    const cashSales = (saleId: string) =>
      prisma.cashMovement.findMany({
        where: {
          organizationId: shop.org,
          referenceId: saleId,
          kind: 'SALE',
        },
      });

    const first = (await book('09:00', tuesday).expect(201)).body;
    // Validaciones antes de cobrar.
    await keyed(`appointments/${first.id}/charge`, {
      methodId: cash.id,
    }).expect(400); // falta la caja
    await keyed(`appointments/${first.id}/charge`, {
      methodId: yape.id,
      cashSessionId: session,
    }).expect(400); // falta el número de operación
    await keyed(`appointments/${first.id}/charge`, {
      methodId: randomUUID(),
      cashSessionId: session,
    }).expect(404);
    await keyed(`appointments/${first.id}/charge`, {
      methodId: cash.id,
      cashSessionId: session,
      amount: '0',
    }).expect(400); // recibió menos que el total
    await keyed(`appointments/${first.id}/charge`, {
      methodId: cash.id,
      cashSessionId: session,
      discountRate: '100.1',
    }).expect(400);
    await keyed(`appointments/${first.id}/charge`, {
      methodId: cash.id,
      cashSessionId: randomUUID(),
    }).expect(404);
    expect(
      await prisma.sale.count({ where: { organizationId: shop.org } }),
    ).toBe(0); // los intentos fallidos no dejan ventas a medias

    // Efectivo con vuelto: el recibo trae el servicio, la caja suma solo lo cobrado.
    const key = randomUUID();
    const paid = (
      await keyed(
        `appointments/${first.id}/charge`,
        { methodId: cash.id, cashSessionId: session, amount: '60.00' },
        key,
      ).expect(201)
    ).body;
    expect(paid).toMatchObject({
      status: 'COMPLETED',
      paidAmount: '50',
      paymentMethodName: cash.name,
    });
    expect(paid.saleId).toEqual(expect.any(String));
    expect(paid.folio).toMatch(/-\d{8}$/);
    const sale = (await get(`sales/${paid.saleId}`).expect(200)).body;
    expect(sale).toMatchObject({
      status: 'CONFIRMED',
      total: '50',
      change: '10',
      customerId: ids.cliente,
    });
    expect(sale.lines).toHaveLength(1);
    expect(sale.lines[0]).toMatchObject({
      name: 'Corte',
      quantity: '1',
      price: '50',
    });
    const cashMoves = await cashSales(paid.saleId);
    expect(cashMoves).toHaveLength(1);
    expect(cashMoves[0]!.amount.toString()).toBe('50'); // 60 recibidos − 10 de vuelto
    expect(cashMoves[0]!.cashSessionId).toBe(session);
    const receipt = await request(http)
      .get(path(`sales/${paid.saleId}/receipt`))
      .auth(shop.token, { type: 'bearer' })
      .expect(200);
    expect(JSON.stringify(receipt.body) + receipt.text).toContain('Corte');

    // Un servicio no tiene existencias: no mueve inventario ni aparece en el catálogo.
    const serviceRow = await prisma.service.findFirstOrThrow({
      where: { organizationId: shop.org, id: ids.corte },
      include: { variant: { include: { product: true } } },
    });
    expect(serviceRow.variant!.product.isService).toBe(true);
    expect(
      await prisma.inventoryMovement.count({
        where: { organizationId: shop.org, variantId: serviceRow.variantId! },
      }),
    ).toBe(0);
    expect(
      ((await get('products?limit=100').expect(200)).body.items as Body[]).map(
        (p) => p.id,
      ),
    ).not.toContain(serviceRow.variant!.productId);

    const warehouse = await prisma.warehouse.findFirstOrThrow({
      where: { organizationId: shop.org },
    });
    expect(
      (
        (
          await get(`inventory/low-stock?warehouseId=${warehouse.id}`).expect(
            200,
          )
        ).body as Body[]
      ).map((row) => row.variantId),
    ).not.toContain(serviceRow.variantId);

    // Reintentar con la misma clave devuelve lo mismo sin duplicar nada; con otra clave, ya está cobrada.
    const again = await keyed(
      `appointments/${first.id}/charge`,
      { methodId: cash.id, cashSessionId: session, amount: '60.00' },
      key,
    ).expect(201);
    expect(again.body.saleId).toBe(paid.saleId);
    await keyed(`appointments/${first.id}/charge`, {
      methodId: cash.id,
      cashSessionId: session,
    }).expect(409);
    expect(
      await prisma.sale.count({ where: { organizationId: shop.org } }),
    ).toBe(1);

    // Con descuento y sin efectivo: el total baja y no toca la caja; no se acepta un excedente.
    const second = (await book('10:00', tuesday).expect(201)).body;
    await post(`appointments/${second.id}/confirm`).expect(201);
    await keyed(`appointments/${second.id}/charge`, {
      methodId: yape.id,
      cashSessionId: session,
      discountRate: '10',
      amount: '50.00',
      reference: 'OP-123456',
    }).expect(400); // sin efectivo no hay vuelto
    const yapePaid = (
      await keyed(`appointments/${second.id}/charge`, {
        methodId: yape.id,
        cashSessionId: session,
        discountRate: '10',
        reference: 'OP-123456',
      }).expect(201)
    ).body;
    expect(yapePaid).toMatchObject({
      status: 'COMPLETED',
      paidAmount: '45',
      paymentMethodName: 'Yape',
      paymentReference: 'OP-123456',
    });
    expect(await cashSales(yapePaid.saleId)).toHaveLength(0);
    expect(
      (await get(`sales/${yapePaid.saleId}`).expect(200)).body,
    ).toMatchObject({ total: '45', discount: '5' });

    // Una cita cancelada no se cobra; una atendida sin cobrar sí.
    const third = (await book('11:00', tuesday).expect(201)).body;
    await post(`appointments/${third.id}/cancel`).expect(201);
    await keyed(`appointments/${third.id}/charge`, {
      methodId: cash.id,
      cashSessionId: session,
    }).expect(409);
    const fourth = (await book('11:30', tuesday).expect(201)).body;
    await post(`appointments/${fourth.id}/complete`).expect(201);
    await keyed(`appointments/${fourth.id}/charge`, {
      methodId: cash.id,
      cashSessionId: session,
    }).expect(201);

    // Con el precio cambiado después de agendar, la venta respeta lo acordado y el servicio queda al día.
    await patch(`services/${ids.corte}`, { price: '80.00' }).expect(200);
    const fifth = (await book('09:30', tuesday).expect(201)).body;
    expect(fifth.price).toBe('80');
    const sixth = (await book('10:30', tuesday).expect(201)).body;
    await patch(`services/${ids.corte}`, { price: '90.00' }).expect(200);
    const oldPrice = (
      await keyed(`appointments/${fifth.id}/charge`, {
        methodId: cash.id,
        cashSessionId: session,
      }).expect(201)
    ).body;
    expect(oldPrice.paidAmount).toBe('80');
    expect(
      (
        await prisma.productVariant.findUniqueOrThrow({
          where: { id: serviceRow.variantId! },
        })
      ).price.toString(),
    ).toBe('90');
    await patch(`services/${ids.corte}`, { name: 'Corte clásico' }).expect(200);
    expect(
      (
        await prisma.product.findUniqueOrThrow({
          where: { id: serviceRow.variant!.productId },
        })
      ).name,
    ).toBe('Corte clásico');
    await patch(`services/${ids.corte}`, {
      name: 'Corte',
      price: '50.00',
    }).expect(200);
    await post(`appointments/${sixth.id}/cancel`).expect(201);

    // Anular la venta devuelve el dinero y la agenda lo marca; el servicio no vuelve a ningún estante.
    await keyed(`sales/${paid.saleId}/cancel`, {
      reason: 'Cliente inconforme',
      methodId: cash.id,
      cashSessionId: session,
      restock: true,
    }).expect(201);
    expect(
      await prisma.inventoryMovement.count({
        where: { organizationId: shop.org, variantId: serviceRow.variantId! },
      }),
    ).toBe(0);
    const refunds = await prisma.cashMovement.findMany({
      where: { organizationId: shop.org, cashSessionId: session },
    });
    expect(
      refunds.filter((m) => m.amount.lt(0)).map((m) => m.amount.toString()),
    ).toEqual(['-50']);

    const listed = (
      await get(
        `appointments?fromDay=${tuesday}&toDay=${tuesday}&professionalId=${ids.ana}`,
      ).expect(200)
    ).body.items as Body[];
    expect(listed.find((a) => a.id === first.id)).toMatchObject({
      refunded: true,
      folio: paid.folio,
    });
    expect(listed.find((a) => a.id === second.id)).toMatchObject({
      refunded: false,
      paidAmount: '45',
    });

    // Otra tienda no puede cobrar esta cita.
    await request(http)
      .post(path(`appointments/${first.id}/charge`, rival.org))
      .auth(rival.token, { type: 'bearer' })
      .set('Idempotency-Key', randomUUID())
      .send({ methodId: cash.id, cashSessionId: session })
      .expect(404);
  });

  it('exporta las citas del rango en CSV y Excel, con lo cobrado por profesional', async () => {
    const from = addDaysToKey(dayKey(new Date(), ZONE), 0);
    const range = `fromDay=${from}&toDay=${addDaysToKey(from, 30)}`;
    const csv = (await get(`appointments-report/csv?${range}`).expect(200))
      .text;
    expect(csv).toContain('"Cliente"');
    expect(csv).toContain('Atendida');
    expect(csv).toContain('Yape');
    const xlsx = await get(`appointments-report/xlsx?${range}`)
      .buffer(true)
      .parse(binary)
      .expect(200);
    expect(xlsx.headers['content-disposition']).toContain('tendio-citas');
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(xlsx.body as ArrayBuffer);
    expect(book.getWorksheet('Citas')!.getCell('A5').value).toBe('Inicio');
    const byPro = book.getWorksheet('Por profesional')!;
    let charged = 0;
    byPro.eachRow((r, n) => {
      if (n > 5 && typeof r.getCell(5).value === 'number')
        charged += r.getCell(5).value as number;
    });
    const paid = await prisma.appointment.aggregate({
      where: { organizationId: shop.org },
      _sum: { paidAmount: true },
    });
    expect(charged).toBeCloseTo(Number(paid._sum.paidAmount), 2);
    expect(charged).toBeGreaterThan(0);

    // Filtros y validación.
    expect(
      (
        await get(`appointments-report/csv?${range}&status=CANCELLED`).expect(
          200,
        )
      ).text,
    ).not.toContain('Atendida');
    await get('appointments-report/csv').expect(400);
    await get(
      `appointments-report/csv?fromDay=2027-02-02&toDay=2027-02-01`,
    ).expect(400);
    await get(`appointments-report/pdf?${range}`).expect(400);
    await request(http)
      .get(path(`appointments-report/csv?${range}`))
      .expect(401);
    expect(
      (await get(`appointments-report/csv?${range}`, rival).expect(200)).text,
    ).not.toContain('Yape');
    await request(http)
      .get(path(`appointments-report/csv?${range}`, rival.org))
      .auth(shop.token, { type: 'bearer' })
      .expect(404);
  });

  it('exige sesión y no mezcla la agenda con la de otra tienda', async () => {
    await request(http)
      .get(path('appointments?fromDay=2027-01-04&toDay=2027-01-04'))
      .expect(401);
    const wednesday = nextDay(3);
    expect(
      (
        await get(
          `appointments?fromDay=${wednesday}&toDay=${wednesday}`,
          rival,
        ).expect(200)
      ).body.items,
    ).toHaveLength(0);
    expect((await get('services', rival).expect(200)).body.items).toHaveLength(
      0,
    );
    expect(
      (await get('professionals', rival).expect(200)).body.items,
    ).toHaveLength(0);
    await post(`appointments/${ids.cita}/confirm`, {}, rival).expect(404);
    await post(
      'appointments',
      {
        customerId: ids.cliente,
        professionalId: ids.ana,
        serviceId: ids.corte,
        startsAt: at(wednesday, '10:00'),
      },
      rival,
    ).expect(404);
    await request(http)
      .get(path('appointments?fromDay=2027-01-04&toDay=2027-01-04', rival.org))
      .auth(shop.token, { type: 'bearer' })
      .expect(404);
  });

  it('recuerda por WhatsApp solo si el servicio está disponible', async () => {
    // Sin servicio de WhatsApp conectado en las pruebas: se explica con un 409.
    await post('appointments/reminders').expect(409);
    await post('appointments/reminders', { day: 'mañana' }).expect(400);
  });
});
