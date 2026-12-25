import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { config } from 'dotenv';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import request from 'supertest';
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

describe('Reparto', () => {
  let app: INestApplication;
  let http: ReturnType<INestApplication['getHttpServer']>;
  const shop = { org: '', token: '', warehouse: '' };
  const rival = { org: '', token: '' };
  const userIds: string[] = [];
  const organizationIds: string[] = [];
  const prisma = new PrismaService(
    new ConfigService<Environment, true>({ DATABASE_URL: databaseUrl }),
  );
  const path = (resource: string, org = shop.org) =>
    `/api/v1/organizations/${org}/${resource}`;
  type Who = { org: string; token: string };
  const get = (resource: string, who: Who = shop) =>
    request(http).get(path(resource, who.org)).auth(who.token, {
      type: 'bearer',
    });
  const post = (resource: string, body: Body = {}, who: Who = shop) =>
    request(http)
      .post(path(resource, who.org))
      .auth(who.token, { type: 'bearer' })
      .set('Idempotency-Key', `key-${randomUUID()}`)
      .send(body);
  const patch = (resource: string, body: Body) =>
    request(http)
      .patch(path(resource))
      .auth(shop.token, { type: 'bearer' })
      .send(body);

  async function register(name: string) {
    const email = `reparto-${randomUUID()}@example.com`;
    const token = (
      await app.get(AuthService).register(
        {
          email,
          password: 'integration-reparto-only-2026',
          name: 'Propietario',
          organizationName: name,
          branchName: 'Principal',
          currency: 'PEN',
          locale: 'es-PE',
          timeZone: 'America/Lima',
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
    Object.assign(shop, await register('Bodega Reparto'));
    Object.assign(rival, await register('Bodega Vecina'));
    shop.warehouse = (
      await prisma.warehouse.findFirstOrThrow({
        where: { organizationId: shop.org },
      })
    ).id;
    await post('products/import', {
      warehouseId: shop.warehouse,
      rows: [
        {
          name: 'Pan',
          sku: 'PAN',
          cost: '1.00',
          price: '10.00',
          initialStock: '100',
        },
      ],
    }).expect(201);
  }, 90_000);

  afterAll(async () => {
    try {
      await cleanupTestData(prisma, organizationIds, userIds);
    } finally {
      if (app) await app.close();
      await prisma.$disconnect();
    }
  });

  async function till() {
    const open = await prisma.cashSession.findFirst({
      where: { organizationId: shop.org, closedAt: null },
    });
    if (open) return open.id;
    const register = await prisma.cashRegister.findFirstOrThrow({
      where: { organizationId: shop.org },
    });
    return (
      await post('cash-sessions', {
        cashRegisterId: register.id,
        opening: '0.00',
      }).expect(201)
    ).body.id as string;
  }

  const courier = async (name: string, phone?: string) =>
    (await post('couriers', { name, phone }).expect(201)).body as Body;

  /** Pedido a domicilio de un pan (10.00), con un adelanto opcional. */
  async function order(deposit?: string) {
    const variant = await prisma.productVariant.findFirstOrThrow({
      where: { organizationId: shop.org, sku: 'PAN' },
    });
    const customer = (
      await post('customers', { name: 'Cliente Casa', consent: true }).expect(
        201,
      )
    ).body as Body;
    const session = await till();
    const cash = await prisma.paymentMethod.findFirstOrThrow({
      where: { organizationId: shop.org, isCash: true },
    });
    const layaway = (
      await post('layaways', {
        warehouseId: shop.warehouse,
        cashSessionId: session,
        customerId: customer.id,
        delivery: { address: 'Av. Los Olivos 123, Lima' },
        lines: [{ variantId: variant.id, quantity: '1' }],
        ...(deposit ? { deposit: { methodId: cash.id, amount: deposit } } : {}),
      }).expect(201)
    ).body as Body;
    return { layaway, customer, session, cash, variant };
  }

  const stageOf = async (id: unknown) =>
    ((await get('deliveries').expect(200)).body.items as Body[]).find(
      (i) => i.id === id,
    );

  it('crea, edita y archiva repartidores, y rechaza datos inválidos', async () => {
    const pedro = await courier('Pedro Ríos', '999 111 222');
    expect(pedro).toMatchObject({ name: 'Pedro Ríos', archivedAt: null });
    await post('couriers', { name: '' }).expect(400);
    await post('couriers', { name: 'X', extra: 1 }).expect(400);
    await patch(`couriers/${pedro.id}`, {}).expect(400);
    expect(
      (await patch(`couriers/${pedro.id}`, { phone: null }).expect(200)).body,
    ).toMatchObject({ phone: null });
    await patch(`couriers/${randomUUID()}`, { name: 'Nadie' }).expect(404);

    let listed = (await get('couriers').expect(200)).body.items as Body[];
    expect(listed).toEqual([
      expect.objectContaining({ id: pedro.id, openOrders: 0 }),
    ]);
    await patch(`couriers/${pedro.id}`, { archived: true }).expect(200);
    expect((await get('couriers').expect(200)).body.items).toHaveLength(0);
    listed = (await get('couriers?status=archived').expect(200)).body
      .items as Body[];
    expect(listed).toHaveLength(1);
  });

  it('recorre el pedido: por asignar, asignado, en camino, no entregado y entregado', async () => {
    const ana = await courier('Ana Torres', '988 000 111');
    const luis = await courier('Luis Vega');
    const { layaway, customer, session, cash, variant } = await order('4.00');

    // Recién registrado: sin repartidor, y el repartidor cobra lo que falta.
    expect(await stageOf(layaway.id)).toMatchObject({
      stage: 'PENDING',
      customerName: 'Cliente Casa',
      address: 'Av. Los Olivos 123, Lima',
      deposited: '4',
      toCollect: '6',
      courierId: null,
      attempts: 0,
    });

    await post(`deliveries/${layaway.id}/assign`, { courierId: ana.id }).expect(
      201,
    );
    expect(await stageOf(layaway.id)).toMatchObject({
      stage: 'ASSIGNED',
      courierName: 'Ana Torres',
      courierPhone: '988 000 111',
    });
    // Reasignar al mismo no duplica el evento; a otro sí.
    await post(`deliveries/${layaway.id}/assign`, { courierId: ana.id }).expect(
      201,
    );
    await post(`deliveries/${layaway.id}/assign`, {
      courierId: luis.id,
    }).expect(201);
    expect(await stageOf(layaway.id)).toMatchObject({
      courierName: 'Luis Vega',
    });
    await post(`deliveries/${layaway.id}/assign`, {
      courierId: randomUUID(),
    }).expect(404);

    // No se puede dar por fallido lo que aún no salió.
    await post(`deliveries/${layaway.id}/fail`, {
      reason: 'Nadie abrió',
    }).expect(409);

    await post(`layaways/${layaway.id}/dispatch`, {}).expect(201);
    expect(await stageOf(layaway.id)).toMatchObject({ stage: 'ON_THE_WAY' });
    await post(`deliveries/${layaway.id}/assign`, { courierId: ana.id }).expect(
      409,
    ); // ya salió
    await post(`deliveries/${layaway.id}/fail`, { reason: 'x' }).expect(400); // motivo muy corto

    await post(`deliveries/${layaway.id}/fail`, {
      reason: 'Nadie abrió la puerta',
    }).expect(201);
    expect(await stageOf(layaway.id)).toMatchObject({
      stage: 'ASSIGNED',
      attempts: 1,
      courierName: 'Luis Vega',
      onTheWayAt: null,
    });

    // Segundo intento: sale otra vez y se entrega cobrando lo que falta.
    await post(`layaways/${layaway.id}/dispatch`, {}).expect(201);
    const draft = (
      await post('sales', {
        warehouseId: shop.warehouse,
        cashSessionId: session,
        customerId: customer.id,
        lines: [{ variantId: variant.id, quantity: '1' }],
      }).expect(201)
    ).body as Body;
    await post(`sales/${draft.id}/confirm`, {
      payments: [{ methodId: cash.id, amount: '6.00' }],
      layawayId: layaway.id,
    }).expect(201);
    expect(await stageOf(layaway.id)).toBeUndefined();

    const timeline = (await get(`deliveries/${layaway.id}/events`).expect(200))
      .body.items as Body[];
    expect(timeline.map((e) => e.kind)).toEqual([
      'DELIVERED',
      'ON_THE_WAY',
      'FAILED',
      'ON_THE_WAY',
      'ASSIGNED',
      'ASSIGNED',
    ]);
    expect(timeline[0]).toMatchObject({
      courierName: 'Luis Vega',
      actorName: 'Propietario',
    });
    expect(timeline[2]).toMatchObject({ note: 'Nadie abrió la puerta' });
    // Un pedido entregado ya no admite cambios.
    await post(`deliveries/${layaway.id}/assign`, { courierId: ana.id }).expect(
      409,
    );
  });

  it('filtra por etapa y repartidor, cuenta la carga y no deja archivar con pedidos abiertos', async () => {
    const rosa = await courier('Rosa Díaz');
    const mario = await courier('Mario Paz');
    const first = (await order()).layaway;
    const second = (await order()).layaway;
    const third = (await order()).layaway;
    await post(`deliveries/${first.id}/assign`, { courierId: rosa.id }).expect(
      201,
    );
    await post(`deliveries/${second.id}/assign`, { courierId: rosa.id }).expect(
      201,
    );
    await post(`deliveries/${third.id}/assign`, { courierId: mario.id }).expect(
      201,
    );
    await post(`layaways/${second.id}/dispatch`, {}).expect(201);

    const ids = async (query: string) =>
      ((await get(`deliveries?${query}`).expect(200)).body.items as Body[]).map(
        (i) => i.id,
      );
    expect(await ids(`courierId=${rosa.id}`)).toEqual(
      expect.arrayContaining([first.id, second.id]),
    );
    expect(await ids(`courierId=${rosa.id}&stage=ON_THE_WAY`)).toEqual([
      second.id,
    ]);
    expect(await ids(`courierId=${rosa.id}&stage=ASSIGNED`)).toEqual([
      first.id,
    ]);
    expect(await ids(`courierId=${mario.id}`)).toEqual([third.id]);
    expect(await ids('stage=PENDING')).not.toContain(first.id);
    await get('deliveries?stage=INVENTADA').expect(400);

    // El panel cuenta los pedidos de cada etapa igual que el tablero.
    const board = (await get('deliveries').expect(200)).body.items as Body[];
    const inStage = (stage: string) =>
      board.filter((i) => i.stage === stage).length;
    expect(
      (await get('dashboard').expect(200)).body.operations.deliveries,
    ).toEqual({
      pending: inStage('PENDING'),
      assigned: inStage('ASSIGNED'),
      onTheWay: inStage('ON_THE_WAY'),
    });
    expect(inStage('ON_THE_WAY')).toBeGreaterThanOrEqual(1);

    const loaded = (await get('couriers').expect(200)).body.items as Body[];
    expect(loaded.find((c) => c.id === rosa.id)).toMatchObject({
      openOrders: 2,
    });
    await patch(`couriers/${rosa.id}`, { archived: true }).expect(409);

    // Cancelados los pedidos, ya se puede archivar y no se le asigna más.
    await post(`layaways/${first.id}/cancel`, {}).expect(201);
    await post(`layaways/${second.id}/cancel`, {}).expect(201);
    await patch(`couriers/${rosa.id}`, { archived: true }).expect(200);
    await post(`deliveries/${third.id}/assign`, { courierId: rosa.id }).expect(
      404,
    );
    await post(`layaways/${third.id}/cancel`, {}).expect(201);
  });

  it('solo trata pedidos a domicilio abiertos', async () => {
    const tony = await courier('Tony Gil');
    const { layaway, customer, session, variant } = await order();
    const plain = (
      await post('layaways', {
        warehouseId: shop.warehouse,
        cashSessionId: session,
        customerId: customer.id,
        lines: [{ variantId: variant.id, quantity: '1' }],
      }).expect(201)
    ).body as Body;
    await post(`deliveries/${plain.id}/assign`, { courierId: tony.id }).expect(
      409,
    );
    expect(await stageOf(plain.id)).toBeUndefined();
    await post(`layaways/${layaway.id}/cancel`, {}).expect(201);
    // La cancelación queda en la línea de tiempo del pedido.
    const events = (await get(`deliveries/${layaway.id}/events`).expect(200))
      .body.items as Body[];
    expect(events.at(-1)).toMatchObject({ kind: 'CANCELLED' });
    await post(`deliveries/${layaway.id}/assign`, {
      courierId: tony.id,
    }).expect(409);
    await post(`layaways/${plain.id}/cancel`, {}).expect(201);
    await post(`deliveries/${randomUUID()}/assign`, {
      courierId: tony.id,
    }).expect(404);
    await get(`deliveries/${randomUUID()}/events`).expect(404);
  });

  it('exige sesión y no mezcla los repartidores ni los pedidos de otra tienda', async () => {
    await request(http).get(path('deliveries')).expect(401);
    await request(http).get(path('couriers')).expect(401);

    const mine = await courier('Repartidor Propio');
    const { layaway } = await order();
    // La otra tienda no ve nada y no puede tocar lo ajeno.
    expect((await get('couriers', rival).expect(200)).body.items).toHaveLength(
      0,
    );
    expect(
      (await get('deliveries', rival).expect(200)).body.items,
    ).toHaveLength(0);
    await request(http)
      .post(path(`deliveries/${layaway.id}/assign`, rival.org))
      .auth(rival.token, { type: 'bearer' })
      .send({ courierId: mine.id })
      .expect(404);
    await request(http)
      .get(path(`deliveries/${layaway.id}/events`, rival.org))
      .auth(rival.token, { type: 'bearer' })
      .expect(404);
    // Ni en su propia URL: el token de una tienda no sirve en la otra.
    await request(http)
      .get(path('deliveries', rival.org))
      .auth(shop.token, { type: 'bearer' })
      .expect(404);
    await post(`layaways/${layaway.id}/cancel`, {}).expect(201);
  });
});
