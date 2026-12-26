import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { config } from 'dotenv';
import { randomUUID } from 'node:crypto';
import { createServer, IncomingMessage, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import request from 'supertest';
import {
  addDaysToKey,
  dayBounds,
  dayKey,
  zonedTime,
} from '../../src/common/domain/time';
import { Environment } from '../../src/config/environment';
import { configureApp } from '../../src/configure-app';
import { PrismaService } from '../../src/database/prisma.service';
import { AuthService } from '../../src/modules/auth/services/auth.service';
import { GoalAlertsService } from '../../src/modules/whatsapp/services/goal-alerts.service';
import { DailySummaryService } from '../../src/modules/whatsapp/services/daily-summary.service';
import { PayablesAlertsService } from '../../src/modules/purchases/services/payables-alerts.service';
import { SensitiveAlertsService } from '../../src/modules/whatsapp/services/sensitive-alerts.service';
import { cleanupTestData } from '../support/cleanup';

config({ path: resolve(__dirname, '../../.env'), quiet: true });
const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl || !new URL(databaseUrl).pathname.endsWith('_test'))
  throw new Error(
    'Configura TEST_DATABASE_URL con una base dedicada cuyo nombre termine en _test.',
  );

type Body = Record<string, any>;
const API_KEY = 'clave-whatsapp-de-pruebas-muy-larga-123';

/** Servicio de WhatsApp de mentira, por HTTP real: anota lo que le piden enviar. */
function fakeWhatsapp() {
  const received: Array<{ to: string; text: string; reference: string }> = [];
  const state = {
    connected: true,
    linking: false,
    failSends: false,
    badKeys: 0,
  };
  const server: Server = createServer((req: IncomingMessage, res) => {
    if (req.headers['x-api-key'] !== API_KEY) {
      state.badKeys += 1;
      res.writeHead(401).end('{}');
      return;
    }
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      res.setHeader('Content-Type', 'application/json');
      if (req.method === 'POST' && req.url === '/api/connect') {
        state.connected = false;
        state.linking = true;
      } else if (req.method === 'POST' && req.url === '/api/logout') {
        state.connected = false;
        state.linking = false;
      }
      if (
        req.url === '/api/status' ||
        req.url === '/api/connect' ||
        req.url === '/api/logout'
      ) {
        res.end(
          JSON.stringify({
            state: state.connected
              ? 'connected'
              : state.linking
                ? 'qr'
                : 'stopped',
            phone: state.connected ? '51999000111' : null,
            qr: state.linking ? 'data:image/png;base64,QR' : null,
            usage: { sentToday: received.length, dailyLimit: 200 },
          }),
        );
      } else if (req.url === '/api/messages' && req.method === 'POST') {
        if (state.failSends) {
          res.writeHead(409);
          res.end(JSON.stringify({ message: 'WhatsApp no está conectado' }));
          return;
        }
        received.push(JSON.parse(Buffer.concat(chunks).toString()) as never);
        res.writeHead(202);
        res.end(JSON.stringify({ id: randomUUID(), status: 'queued' }));
      } else {
        res.writeHead(404).end('{}');
      }
    });
  });
  return { server, received, state };
}

describe('Avisos por WhatsApp', () => {
  const whatsapp = fakeWhatsapp();
  let app: INestApplication;
  let http: ReturnType<INestApplication['getHttpServer']>;
  let org: string;
  let token: string;
  let warehouse: string;
  const userIds: string[] = [];
  const organizationIds: string[] = [];
  const prisma = new PrismaService(
    new ConfigService<Environment, true>({ DATABASE_URL: databaseUrl }),
  );
  const path = (resource: string) => `/api/v1/organizations/${org}/${resource}`;
  const get = (resource: string) =>
    request(http).get(path(resource)).auth(token, { type: 'bearer' });
  const post = (resource: string, body: Body = {}) =>
    request(http)
      .post(path(resource))
      .auth(token, { type: 'bearer' })
      .set('Idempotency-Key', `key-${randomUUID()}`)
      .send(body);
  const patch = (resource: string, body: Body) =>
    request(http)
      .patch(path(resource))
      .auth(token, { type: 'bearer' })
      .send(body);

  const customer = async (extra: Body = {}) =>
    (
      await post('customers', {
        name: 'María López',
        consent: true,
        phone: '999 111 222',
        ...extra,
      }).expect(201)
    ).body as Body;

  beforeAll(async () => {
    await new Promise<void>((done) =>
      whatsapp.server.listen(0, '127.0.0.1', done),
    );
    process.env.WHATSAPP_URL = `http://127.0.0.1:${(whatsapp.server.address() as AddressInfo).port}`;
    process.env.WHATSAPP_API_KEY = API_KEY;
    // Se importa después de definir las variables: la configuración se valida al cargar.
    const { AppModule } = await import('../../src/app.module');
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService)
      .useValue(prisma)
      .compile();
    app = module.createNestApplication({ logger: false });
    configureApp(app);
    await app.init();
    http = app.getHttpServer();
    const email = `whatsapp-${randomUUID()}@example.com`;
    token = (
      await app.get(AuthService).register(
        {
          email,
          password: 'integration-whatsapp-only-2026',
          name: 'Propietario',
          organizationName: 'Bodega Sol',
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
    org = user.memberships[0]!.organizationId;
    organizationIds.push(org);
    warehouse = (
      await prisma.warehouse.findFirstOrThrow({
        where: { organizationId: org },
      })
    ).id;
    await post('products/import', {
      warehouseId: warehouse,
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
      await new Promise((done) => whatsapp.server.close(done));
      await prisma.$disconnect();
    }
  });

  it('informa si el servicio está conectado y qué avisos están encendidos', async () => {
    expect((await get('whatsapp/status').expect(200)).body).toMatchObject({
      configured: true,
      connected: true,
      orderUpdates: false,
      debtReminders: false,
    });
    whatsapp.state.connected = false;
    expect((await get('whatsapp/status').expect(200)).body).toMatchObject({
      connected: false,
    });
    whatsapp.state.connected = true;
  });

  it('vincula y desvincula el teléfono desde la app, mostrando el QR solo mientras falta escanear', async () => {
    expect((await get('whatsapp/status').expect(200)).body.qr).toBeNull();

    const linked = (await post('whatsapp/unlink').expect(200)).body;
    expect(linked).toMatchObject({ state: 'stopped', qr: null, phone: null });

    const pending = (await post('whatsapp/link').expect(200)).body;
    expect(pending).toMatchObject({
      state: 'qr',
      connected: false,
      qr: 'data:image/png;base64,QR',
    });
    // El QR se sigue viendo al consultar el estado, y no se filtra la clave del servicio.
    const again = (await get('whatsapp/status').expect(200)).body;
    expect(again.qr).toBe(pending.qr);
    expect(JSON.stringify(again)).not.toContain(API_KEY);

    // Se escaneó: el servicio pasa a conectado y el QR desaparece.
    whatsapp.state.linking = false;
    whatsapp.state.connected = true;
    expect((await get('whatsapp/status').expect(200)).body).toMatchObject({
      state: 'connected',
      qr: null,
      phone: '51999000111',
    });
  });

  it('guarda el permiso del cliente y los interruptores de la tienda', async () => {
    const c = await customer({ whatsappOptIn: true });
    expect(c.whatsappOptIn).toBe(true);
    expect((await customer()).whatsappOptIn).toBe(false); // apagado por defecto
    await patch('settings', {
      whatsappOrderUpdates: true,
      whatsappDebtReminders: true,
    }).expect(200);
    expect((await get('whatsapp/status').expect(200)).body).toMatchObject({
      orderUpdates: true,
      debtReminders: true,
    });
  });

  it('avisa "en camino" una sola vez y solo a quien lo aceptó', async () => {
    const { session } = await till();
    const variant = await prisma.productVariant.findFirstOrThrow({
      where: { organizationId: org, sku: 'PAN' },
    });
    const order = async (customerId: string) =>
      (
        await post('layaways', {
          warehouseId: warehouse,
          cashSessionId: session,
          customerId,
          delivery: { address: 'Av. Sol 100' },
          lines: [{ variantId: variant.id, quantity: '1' }],
        }).expect(201)
      ).body as Body;

    const yes = await customer({ name: 'Rosa Aceptó', whatsappOptIn: true });
    const no = await customer({ name: 'Pedro Noacepto' });
    const first = await order(yes.id);
    const second = await order(no.id);

    await post(`layaways/${first.id}/dispatch`).expect(201);
    expect(whatsapp.received).toHaveLength(1);
    expect(whatsapp.received[0]).toMatchObject({
      to: '999 111 222',
      reference: `dispatch:${first.id}`,
    });
    expect(whatsapp.received[0]!.text).toContain('Rosa');
    expect(whatsapp.received[0]!.text).toContain('Bodega Sol');
    expect(whatsapp.received[0]!.text).toContain('Av. Sol 100');

    await post(`layaways/${first.id}/dispatch`).expect(201); // reintento
    await post(`layaways/${second.id}/dispatch`).expect(201); // no aceptó
    expect(whatsapp.received).toHaveLength(1);
    await post(`layaways/${first.id}/cancel`).expect(201);
    await post(`layaways/${second.id}/cancel`).expect(201);
  });

  it('no frena el despacho si WhatsApp falla, y deja constancia del fallo', async () => {
    const { session } = await till();
    const variant = await prisma.productVariant.findFirstOrThrow({
      where: { organizationId: org, sku: 'PAN' },
    });
    const c = await customer({ name: 'Lucía Falla', whatsappOptIn: true });
    const order = (
      await post('layaways', {
        warehouseId: warehouse,
        cashSessionId: session,
        customerId: c.id,
        delivery: { address: 'Jr. Luna 5' },
        lines: [{ variantId: variant.id, quantity: '1' }],
      }).expect(201)
    ).body as Body;
    whatsapp.state.failSends = true;
    await post(`layaways/${order.id}/dispatch`).expect(201);
    whatsapp.state.failSends = false;
    const failed = await prisma.whatsappNotification.findFirstOrThrow({
      where: { organizationId: org, reference: `dispatch:${order.id}` },
    });
    expect(failed).toMatchObject({
      status: 'FAILED',
      error: 'WhatsApp no está conectado',
    });
    await post(`layaways/${order.id}/cancel`).expect(201);
  });

  it('recuerda la deuda solo a quien la tiene y aceptó, y no repite en una semana', async () => {
    const { session } = await till();
    const variant = await prisma.productVariant.findFirstOrThrow({
      where: { organizationId: org, sku: 'PAN' },
    });
    const debtor = await customer({
      name: 'Carlos Deudor',
      whatsappOptIn: true,
    });
    const silent = await customer({ name: 'Ana Sinaviso' });
    for (const owner of [debtor, silent]) {
      const draft = (
        await post('sales', {
          warehouseId: warehouse,
          cashSessionId: session,
          customerId: owner.id,
          lines: [{ variantId: variant.id, quantity: '2' }],
        }).expect(201)
      ).body as Body;
      await post(`sales/${draft.id}/confirm`, {
        credit: true,
        payments: [],
      }).expect(201);
    }
    const before = whatsapp.received.length;
    const result = (await post('whatsapp/debt-reminders').expect(200)).body;
    expect(result).toMatchObject({ sent: 1, failed: 0, pending: false });
    const sent = whatsapp.received.slice(before);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.text).toContain('Carlos');
    expect(sent[0]!.text).toContain('PEN 20.00');

    // Una segunda vez no repite el aviso.
    expect(
      (await post('whatsapp/debt-reminders').expect(200)).body,
    ).toMatchObject({ sent: 0, failed: 0 });
    expect(whatsapp.received).toHaveLength(before + 1);

    const history = (await get('whatsapp/notifications').expect(200)).body
      .items as Body[];
    expect(history.map((n) => n.customerName)).toContain('Carlos Deudor');
  });

  it('envía la boleta al cliente y avisa al dueño de stock bajo y de la caja con diferencia', async () => {
    await patch('settings', {
      whatsappReceipts: true,
      whatsappOwnerAlerts: true,
      whatsappOwnerPhone: '988 777 666',
    }).expect(200);
    const { session } = await till();
    const variant = await prisma.productVariant.findFirstOrThrow({
      where: { organizationId: org, sku: 'PAN' },
    });
    await prisma.product.updateMany({
      where: { organizationId: org },
      data: { lowStockThreshold: '99' },
    });
    const cash = await prisma.paymentMethod.findFirstOrThrow({
      where: { organizationId: org, code: 'CASH' },
    });
    const buyer = await customer({ name: 'Elena Compra', whatsappOptIn: true });
    const draft = (
      await post('sales', {
        warehouseId: warehouse,
        cashSessionId: session,
        customerId: buyer.id,
        lines: [{ variantId: variant.id, quantity: '2' }],
      }).expect(201)
    ).body as Body;
    const before = whatsapp.received.length;
    await post(`sales/${draft.id}/confirm`, {
      payments: [{ methodId: cash.id, amount: '20.00' }],
    }).expect(201);
    const sent = whatsapp.received.slice(before);
    const receipt = sent.find((m) => m.reference === `receipt:${draft.id}`)!;
    expect(receipt.text).toContain('Elena');
    expect(receipt.text).toContain('PEN 20.00');
    const low = sent.find((m) => m.reference.startsWith('low-stock:'))!;
    expect(low.to).toBe('988 777 666');
    expect(low.text).toContain('Pan');

    // Otra venta el mismo día no repite el aviso de stock bajo.
    const second = (
      await post('sales', {
        warehouseId: warehouse,
        cashSessionId: session,
        lines: [{ variantId: variant.id, quantity: '1' }],
      }).expect(201)
    ).body as Body;
    const count = whatsapp.received.length;
    await post(`sales/${second.id}/confirm`, {
      payments: [{ methodId: cash.id, amount: '10.00' }],
    }).expect(201);
    expect(whatsapp.received).toHaveLength(count);

    // Cierre con diferencia de caja.
    await post(`cash-sessions/${session}/close`, { counted: '1.00' }).expect(
      201,
    );
    const alert = whatsapp.received.find((m) =>
      m.reference.startsWith('cash-close:'),
    )!;
    expect(alert.to).toBe('988 777 666');
    expect(alert.text).toMatch(/diferencia de PEN -\d+\.\d{2}/);
  });

  it('recibe pedidos del catálogo, avisa al dueño y avisa al comprador cuando se decide', async () => {
    const slug = `bodega-${randomUUID().slice(0, 8)}`;
    await patch('settings', { catalogSlug: slug }).expect(200);
    const product = await prisma.product.findFirstOrThrow({
      where: { organizationId: org, name: 'Pan' },
    });
    const url = `/api/v1/public/catalog/${slug}/orders`;
    const order = (body: Body) => request(http).post(url).send(body);
    const base = { customerName: 'Juan Visitante', phone: '955 444 333' };

    // Validaciones: sin precios del cliente, sin productos repetidos ni inexistentes, sin exceso.
    await order({
      ...base,
      items: [{ productId: product.id, quantity: 1, price: '0.01' }],
    }).expect(400);
    await order({ ...base, items: [] }).expect(400);
    await order({
      ...base,
      items: [{ productId: randomUUID(), quantity: 1 }],
    }).expect(409);
    await order({
      ...base,
      items: [{ productId: product.id, quantity: 99 }],
    }).expect(409); // quedan menos de 99
    await request(http)
      .post('/api/v1/public/catalog/no-existe/orders')
      .send({ ...base, items: [{ productId: product.id, quantity: 1 }] })
      .expect(404);

    const before = whatsapp.received.length;
    const created = (
      await order({
        ...base,
        note: 'Entregar por la tarde',
        items: [{ productId: product.id, quantity: 3 }],
      }).expect(201)
    ).body as Body;
    expect(created.total).toBe('30'); // precio del servidor: 3 × 10
    const alert = whatsapp.received
      .slice(before)
      .find((m) => m.reference === `catalog-order:${created.id}`)!;
    expect(alert.to).toBe('988 777 666');
    expect(alert.text).toContain('Juan');

    const pending = (await get('catalog-orders?status=PENDING').expect(200))
      .body.items as Body[];
    expect(pending.map((o) => o.id)).toContain(created.id);

    await post(`catalog-orders/${created.id}/accept`).expect(200);
    const decided = whatsapp.received.find(
      (m) => m.reference === `catalog-order-status:${created.id}`,
    )!;
    expect(decided.to).toBe('955 444 333');
    expect(decided.text).toContain('aceptó');
    await post(`catalog-orders/${created.id}/reject`).expect(409);
    await post(`catalog-orders/${randomUUID()}/accept`).expect(404);

    // Sin sesión no se ve la bandeja.
    await request(http).get(path('catalog-orders')).expect(401);
  });

  it('calcula la rentabilidad por cliente y categoría y proyecta la caja', async () => {
    const result = (await get('profitability?days=30').expect(200)).body;
    const elena = (result.customers as Body[]).find(
      (c) => c.name === 'Elena Compra',
    )!;
    // 2 × (10 − 1) = 18 de ganancia sobre 20 de venta.
    expect(elena).toMatchObject({ sales: 1, revenue: '20', profit: '18' });
    expect(
      (result.categories as Body[]).reduce((n, c) => n + c.sales, 0),
    ).toBeGreaterThan(0);
    expect(
      (result.customers as Body[]).some((c) => c.customerId === null),
    ).toBe(true); // ventas de mostrador

    const projection = (await get('cash-projection').expect(200)).body;
    expect(Number(projection.dailySalesAverage)).toBeGreaterThan(0);
    expect(projection.expectedSales30d).toBeDefined();
    expect(Number(projection.receivables)).toBeGreaterThanOrEqual(0);

    // Exportaciones: CSV legible y Excel válido.
    const csv = await get('profitability/csv?days=30').expect(200);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.text).toContain('Elena Compra');
    const xlsx = await get('profitability/xlsx?days=30')
      .buffer(true)
      .parse((res, done) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => done(null, Buffer.concat(chunks)));
      })
      .expect(200);
    expect((xlsx.body as Buffer).subarray(0, 2).toString()).toBe('PK');
    const projectionCsv = await get('cash-projection/csv').expect(200);
    expect(projectionCsv.text).toContain('Venta esperada en 30 días');
    await get('profitability/pdf').expect(400);
  });

  it('avisa al dueño de acciones sensibles del equipo, una sola vez por evento', async () => {
    await patch('settings', {
      whatsappOwnerAlerts: true,
      whatsappOwnerPhone: '988 777 666',
    }).expect(200);
    const user = await prisma.user.findFirstOrThrow({
      where: { id: userIds[0] },
    });
    const event = await prisma.auditEvent.create({
      data: {
        organizationId: org,
        actorId: user.id,
        action: 'inventory.adjusted',
        resourceType: 'inventory',
        resourceId: 'prueba',
        requestId: randomUUID(),
      },
    });
    const sensitive = app.get(SensitiveAlertsService);
    const before = whatsapp.received.length;
    expect(await sensitive.scan()).toBeGreaterThanOrEqual(1);
    const alert = whatsapp.received
      .slice(before)
      .find((m) => m.reference === `audit:${event.id}`)!;
    expect(alert.to).toBe('988 777 666');
    expect(alert.text).toContain('ajustó el inventario');
    expect(alert.text).toContain('Propietario');
    const count = whatsapp.received.length;
    await sensitive.scan(); // no repite
    expect(whatsapp.received).toHaveLength(count);
  });

  it('avisa al dueño de los pagos a proveedores vencidos o por vencer, una vez al día', async () => {
    await patch('settings', {
      whatsappOwnerAlerts: true,
      whatsappOwnerPhone: '988 777 666',
    }).expect(200);
    const alerts = app.get(PayablesAlertsService);
    const today = dayKey(new Date(), 'America/Lima');
    const afternoon = zonedTime('America/Lima', today, '15:00');
    const morning = zonedTime('America/Lima', today, '06:00');
    const sent = () =>
      whatsapp.received.filter((m) => m.reference === `payables:${today}`);
    expect(await alerts.scan(afternoon)).toBe(0); // nada que avisar
    const supplier = (
      await post('suppliers', { name: 'Lácteos del Sur' }).expect(201)
    ).body as { id: string };
    const actor = await prisma.user.findFirstOrThrow({
      where: { id: userIds[0] },
    });
    const branchId = (
      await prisma.warehouse.findFirstOrThrow({ where: { id: warehouse } })
    ).branchId;
    const order = await prisma.purchaseOrder.create({
      data: {
        organizationId: org,
        branchId,
        warehouseId: warehouse,
        supplierId: supplier.id,
        actorId: actor.id,
        status: 'RECEIVED',
      },
    });
    const debt = (credit: number, dueOn: string) =>
      prisma.goodsReceipt.create({
        data: {
          organizationId: org,
          branchId,
          purchaseOrderId: order.id,
          actorId: actor.id,
          lines: [],
          credit,
          dueOn: new Date(dueOn),
        },
      });
    await debt(80, addDaysToKey(today, 20)); // lejos: no avisa
    expect(await alerts.scan(afternoon)).toBe(0);
    await debt(50, addDaysToKey(today, -2)); // vencida
    expect(await alerts.scan(morning)).toBe(0); // antes de las 8: espera
    expect(await alerts.scan(afternoon)).toBe(1);
    const [alert] = sent();
    expect(alert!.to).toBe('988 777 666');
    expect(alert!.text).toContain('Vencido');
    expect(alert!.text).toContain('50.00');
    expect(alert!.text).toContain('Lácteos del Sur');
    expect(alert!.text).not.toContain('Vence en los próximos');
    await alerts.scan(afternoon); // el mismo día no se repite
    expect(sent()).toHaveLength(1);
  });

  it('manda al dueño el resumen del día al cerrar, una sola vez y solo si hubo movimiento', async () => {
    await patch('settings', {
      whatsappOwnerAlerts: true,
      whatsappOwnerPhone: '988 777 666',
    }).expect(200);
    const summary = app.get(DailySummaryService);
    const today = dayKey(new Date(), 'America/Lima');
    const evening = zonedTime('America/Lima', today, '21:00');
    const afternoon = zonedTime('America/Lima', today, '15:00');
    const bounds = dayBounds('America/Lima', today, today);
    const sales = await prisma.sale.aggregate({
      where: {
        organizationId: org,
        status: { in: ['CONFIRMED', 'PARTIAL_RETURN', 'RETURNED'] },
        confirmedAt: { gte: new Date(bounds.from!), lte: new Date(bounds.to!) },
      },
      _count: true,
      _sum: { total: true },
    });
    expect(sales._count).toBeGreaterThan(0); // las pruebas anteriores vendieron hoy
    const sent = () =>
      whatsapp.received.filter((m) => m.reference === `daily:${today}`);
    expect(await summary.scan(afternoon)).toBe(0); // antes de las 20:00 espera
    expect(await summary.scan(evening)).toBe(1);
    const [message] = sent();
    expect(message!.to).toBe('988 777 666');
    expect(message!.text).toContain('Resumen del día');
    expect(message!.text).toContain(`Ventas: ${sales._count} por`);
    expect(message!.text).toContain(sales._sum.total!.toFixed(2));
    expect(message!.text).toContain('Neto:');
    await summary.scan(evening); // el mismo día no se repite
    expect(sent()).toHaveLength(1);
  });

  it('avisa al dueño si un proveedor sube el precio de un artículo un 10 % o más', async () => {
    await patch('settings', {
      whatsappOwnerAlerts: true,
      whatsappOwnerPhone: '988 777 666',
    }).expect(200);
    const variant = await prisma.productVariant.findFirstOrThrow({
      where: { organizationId: org, sku: 'PAN' },
    });
    const supplier = (
      await post('suppliers', { name: 'Molinos Andinos' }).expect(201)
    ).body as { id: string };
    const buy = async (unitCost: string) => {
      const order = (
        await post('purchase-orders', {
          supplierId: supplier.id,
          warehouseId: warehouse,
          lines: [{ variantId: variant.id, quantity: '10', unitCost }],
        }).expect(201)
      ).body as { id: string; lines: Array<{ id: string }> };
      await post(`purchase-orders/${order.id}/send`).expect(201);
      return (
        await post(`purchase-orders/${order.id}/receipts`, {
          lines: [{ lineId: order.lines[0]!.id, quantity: '10', unitCost }],
        }).expect(201)
      ).body as { id: string };
    };
    const alerts = () =>
      whatsapp.received.filter((m) => m.reference.startsWith('cost:'));
    const before = alerts().length;

    await buy('2.00');
    await buy('2.10'); // +5 %: no avisa
    expect(alerts()).toHaveLength(before);
    const rise = await buy('2.40'); // +14,3 % sobre 2.10
    const [alert] = alerts().slice(before);
    expect(alert!.reference).toContain(rise.id);
    expect(alert!.to).toBe('988 777 666');
    expect(alert!.text).toContain('Molinos Andinos');
    expect(alert!.text).toContain('2.10');
    expect(alert!.text).toContain('2.40');
    expect(alert!.text).toContain('14.3');
  });

  it('avisa al dueño cuando se llega a la meta del día y a la del mes, una vez por período', async () => {
    await patch('settings', {
      whatsappOwnerAlerts: true,
      whatsappOwnerPhone: '988 777 666',
      dailyGoal: '1000000.00',
      monthlyGoal: '1000000.00',
    }).expect(200);
    const goals = app.get(GoalAlertsService);
    const today = dayKey(new Date(), 'America/Lima');
    const month = today.slice(0, 7);
    const sent = () =>
      whatsapp.received.filter((m) => m.reference.startsWith('goal:'));
    const before = sent().length;
    expect(await goals.scan()).toBe(0); // meta lejos: no avisa
    const panel = (await get('dashboard').expect(200)).body as {
      goals: { daily: Body; monthly: Body };
    };
    expect(panel.goals.daily).toMatchObject({ goal: '1000000' });
    expect(Number(panel.goals.daily.sold)).toBeGreaterThan(0); // las pruebas anteriores vendieron hoy
    expect(Number(panel.goals.monthly.sold)).toBeGreaterThanOrEqual(
      Number(panel.goals.daily.sold),
    );

    await patch('settings', { dailyGoal: '1.00', monthlyGoal: '1.00' }).expect(
      200,
    );
    expect(await goals.scan()).toBe(2);
    const fresh = sent().slice(before);
    expect(fresh.map((m) => m.reference).sort()).toEqual([
      `goal:day:${today}`,
      `goal:month:${month}`,
    ]);
    expect(fresh[0]!.to).toBe('988 777 666');
    expect(fresh.map((m) => m.text).join(' ')).toContain(
      'Meta del día lograda',
    );
    expect(fresh.map((m) => m.text).join(' ')).toContain(
      'Meta del mes lograda',
    );
    await goals.scan(); // el mismo período no se repite
    expect(sent().slice(before)).toHaveLength(2);

    // Sin meta, el panel no la muestra.
    await patch('settings', { dailyGoal: null, monthlyGoal: null }).expect(200);
    const clean = (await get('dashboard').expect(200)).body as {
      goals: { daily: unknown; monthly: unknown };
    };
    expect(clean.goals).toEqual({ daily: null, monthly: null });
    await patch('settings', { monthlyGoal: '0' }).expect(400);
  });

  it('envía la cotización al cliente solo si tiene teléfono y aceptó los avisos', async () => {
    const variant = await prisma.productVariant.findFirstOrThrow({
      where: { organizationId: org, sku: 'PAN' },
    });
    const quote = async (customerId?: string, validDays = 7) =>
      (
        await post('quotes', {
          warehouseId: warehouse,
          customerId,
          validDays,
          lines: [{ variantId: variant.id, quantity: '3' }],
        }).expect(201)
      ).body as Body;
    const send = (id: unknown) => post(`quotes/${String(id)}/whatsapp`, {});
    const open = await customer({ name: 'Rosa Cotiza', whatsappOptIn: true });
    const closed = await customer({ name: 'Nadie Acepta' });
    const noPhone = await customer({
      name: 'Sin Teléfono',
      phone: undefined,
      whatsappOptIn: true,
    });
    await send((await quote()).id).expect(409); // sin cliente
    await send((await quote(closed.id as string)).id).expect(409); // no aceptó
    await send((await quote(noPhone.id as string)).id).expect(409); // sin teléfono
    await send(randomUUID()).expect(404);
    const before = whatsapp.received.length;
    const good = await quote(open.id as string);
    await send(good.id).expect(200);
    const message = whatsapp.received
      .slice(before)
      .find((m) => m.reference.startsWith(`quote:${String(good.id)}`))!;
    expect(message.text).toContain(good.folio as string);
    expect(message.text).toContain('3 × Pan');
    expect(message.text).toContain('30.00');
    expect(message.to).toBe('999 111 222');
  });

  it('responde consultas de clientes que escriben por WhatsApp, sin repetirse', async () => {
    await patch('settings', { whatsappDebtReminders: true }).expect(200);
    await customer({
      name: 'Teo Consulta',
      phone: '977 000 111',
      whatsappOptIn: true,
    });
    await customer({ name: 'Ana Sin Permiso', phone: '977 000 222' });
    const inbound = (phone: string, text: string, key = API_KEY) =>
      request(http)
        .post('/api/v1/whatsapp/inbound')
        .set('X-API-Key', key)
        .send({ phone, text });
    const before = whatsapp.received.length;

    // Sin la clave o con otra, se rechaza.
    await inbound(
      '51977000111',
      'deuda',
      'otra-clave-que-no-es-la-correcta-1',
    ).expect(401);
    await request(http)
      .post('/api/v1/whatsapp/inbound')
      .send({ phone: '51977000111', text: 'deuda' })
      .expect(401);

    // Un texto que no es una consulta no recibe respuesta.
    expect(
      (await inbound('51977000111', 'hola, buen día').expect(200)).body,
    ).toEqual({ replied: 0 });
    expect(whatsapp.received).toHaveLength(before);

    // Consulta de deuda: responde con el nombre y el saldo (sin deuda).
    expect(
      (await inbound('51977000111', '¿Cuánto debo?').expect(200)).body,
    ).toEqual({ replied: 1 });
    const reply = whatsapp.received.at(-1)!;
    expect(reply.to).toBe('51977000111');
    expect(reply.text).toContain('Teo');
    expect(reply.text).toContain('no tienes deuda');

    // La misma consulta en la misma hora no vuelve a contestarse.
    await inbound('51977000111', 'deuda').expect(200);
    expect(whatsapp.received).toHaveLength(before + 1);

    // Puntos y ayuda.
    await inbound('51977000111', 'mis puntos').expect(200);
    expect(whatsapp.received.at(-1)!.text).toContain('puntos');
    await inbound('51977000111', 'ayuda').expect(200);
    expect(whatsapp.received.at(-1)!.text).toContain('"deuda"');

    // Quien no aceptó avisos, o un número que no es cliente, no recibe nada.
    const count = whatsapp.received.length;
    expect((await inbound('51977000222', 'deuda').expect(200)).body).toEqual({
      replied: 0,
    });
    expect((await inbound('51900000000', 'deuda').expect(200)).body).toEqual({
      replied: 0,
    });
    expect(whatsapp.received).toHaveLength(count);

    // Entrada inválida.
    await inbound('abc', 'deuda').expect(400);
  });

  it('aplica un cupón con vigencia y tope de usos', async () => {
    const { session } = await till();
    const variant = await prisma.productVariant.findFirstOrThrow({
      where: { organizationId: org, sku: 'PAN' },
    });
    const cash = await prisma.paymentMethod.findFirstOrThrow({
      where: { organizationId: org, code: 'CASH' },
    });
    await post('coupons', {
      code: 'promo10',
      percent: '10',
      maxUses: 1,
    }).expect(201);
    await post('coupons', { code: 'PROMO10', percent: '5' }).expect(409);
    await post('coupons', {
      code: 'VENCIDO',
      percent: '50',
      validFrom: '2020-01-01',
      validUntil: '2020-12-31',
    }).expect(201);
    const draft = (code?: string) =>
      post('sales', {
        warehouseId: warehouse,
        cashSessionId: session,
        couponCode: code,
        lines: [{ variantId: variant.id, quantity: '1' }],
      });

    await draft('NOEXISTE').expect(409);
    await draft('VENCIDO').expect(409);
    const first = (await draft('promo10').expect(201)).body as Body;
    expect(first.total).toBe('9'); // 10 − 10 %
    const second = (await draft('PROMO10').expect(201)).body as Body;
    await post(`sales/${first.id}/confirm`, {
      payments: [{ methodId: cash.id, amount: '9.00' }],
    }).expect(201);
    // Se acabó el único uso: la otra venta ya no puede confirmarse con el cupón.
    await post(`sales/${second.id}/confirm`, {
      payments: [{ methodId: cash.id, amount: '9.00' }],
    }).expect(409);
    const listed = (await get('coupons').expect(200)).body.items as Body[];
    expect(listed.find((c) => c.code === 'PROMO10')).toMatchObject({ uses: 1 });
    const coupon = listed.find((c) => c.code === 'PROMO10')!;
    await patch(`coupons/${coupon.id}`, { archived: true }).expect(200);
    await draft('PROMO10').expect(409);
  });

  it('exige el número de operación en métodos como Yape y lo guarda', async () => {
    const { session } = await till();
    const variant = await prisma.productVariant.findFirstOrThrow({
      where: { organizationId: org, sku: 'PAN' },
    });
    const yape = (
      await post('payment-methods', {
        name: 'Yape',
        code: 'YAPE',
        isCash: false,
        requiresReference: true,
      }).expect(201)
    ).body as Body;
    expect(yape.requiresReference).toBe(true);
    const draft = (
      await post('sales', {
        warehouseId: warehouse,
        cashSessionId: session,
        lines: [{ variantId: variant.id, quantity: '1' }],
      }).expect(201)
    ).body as Body;
    await post(`sales/${draft.id}/confirm`, {
      payments: [{ methodId: yape.id, amount: '10.00' }],
    }).expect(400);
    await post(`sales/${draft.id}/confirm`, {
      payments: [
        { methodId: yape.id, amount: '10.00', reference: 'OP-778899' },
      ],
    }).expect(201);
    const saved = await prisma.payment.findFirstOrThrow({
      where: { saleId: draft.id as string },
    });
    expect(saved.reference).toBe('OP-778899');
  });

  it('arma un calendario de cuotas, marca lo pagado y recuerda las vencidas', async () => {
    await patch('settings', { whatsappDebtReminders: true }).expect(200);
    const debtor = await prisma.customer.findFirstOrThrow({
      where: { organizationId: org, name: 'Carlos Deudor' },
    });
    const day = (offset: number) =>
      new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
    // No puede superar lo que debe (20) ni quedar fuera de orden.
    await post(`customers/${debtor.id}/payment-plan`, {
      installments: [{ dueOn: day(-2), amount: '30' }],
    }).expect(400);
    await post(`customers/${debtor.id}/payment-plan`, {
      installments: [
        { dueOn: day(5), amount: '10' },
        { dueOn: day(-2), amount: '10' },
      ],
    }).expect(400);
    await post(`customers/${debtor.id}/payment-plan`, {
      installments: [
        { dueOn: day(-2), amount: '10' },
        { dueOn: day(30), amount: '10' },
      ],
    }).expect(201);
    const shown = (await get(`customers/${debtor.id}/payment-plan`).expect(200))
      .body.plan as Body;
    expect((shown.installments as Body[]).map((i) => i.status)).toEqual([
      'OVERDUE',
      'PENDING',
    ]);

    const before = whatsapp.received.length;
    expect(
      (await post('whatsapp/installment-reminders').expect(200)).body,
    ).toMatchObject({ sent: 1, failed: 0 });
    const reminder = whatsapp.received[before]!;
    expect(reminder.text).toContain('venció');
    expect(reminder.text).toContain('PEN 10.00');
    // El mismo día no se repite.
    expect(
      (await post('whatsapp/installment-reminders').expect(200)).body,
    ).toMatchObject({ sent: 0 });

    // Al abonar 10, la primera cuota queda pagada y la siguiente aún no vence cerca.
    const { session } = await till();
    const cash = await prisma.paymentMethod.findFirstOrThrow({
      where: { organizationId: org, code: 'CASH' },
    });
    await post(`customers/${debtor.id}/payments`, {
      amount: '10.00',
      methodId: cash.id,
      cashSessionId: session,
    }).expect(201);
    const paid = (await get(`customers/${debtor.id}/payment-plan`).expect(200))
      .body.plan as Body;
    expect((paid.installments as Body[]).map((i) => i.status)).toEqual([
      'PAID',
      'PENDING',
    ]);
    expect(
      (await post('whatsapp/installment-reminders').expect(200)).body,
    ).toMatchObject({ sent: 0 });
  });

  it('saluda cumpleaños una vez al año, suma puntos a la boleta y manda pedidos al proveedor', async () => {
    const today = new Date().toISOString().slice(0, 10);
    const born = `1990-${today.slice(5)}`;
    const lucia = await customer({
      name: 'Lucía Cumple',
      whatsappOptIn: true,
      birthday: born,
    });
    await customer({
      name: 'Otro Cumple',
      whatsappOptIn: false,
      birthday: born,
    }); // sin permiso: no se le escribe
    const before = whatsapp.received.length;
    expect((await post('whatsapp/birthdays').expect(200)).body).toMatchObject({
      sent: 1,
      failed: 0,
    });
    const greeting = whatsapp.received.slice(before)[0]!;
    expect(greeting.reference).toBe(
      `birthday:${lucia.id}:${new Date().getUTCFullYear()}`,
    );
    expect(greeting.text).toContain('Lucía');
    expect((await post('whatsapp/birthdays').expect(200)).body).toMatchObject({
      sent: 0,
    });

    // Con puntos activos, la boleta cuenta el saldo a favor.
    await patch('settings', {
      loyaltyRate: '10',
      whatsappReceipts: true,
    }).expect(200);
    const { session } = await till();
    const variant = await prisma.productVariant.findFirstOrThrow({
      where: { organizationId: org, sku: 'PAN' },
    });
    const cash = await prisma.paymentMethod.findFirstOrThrow({
      where: { organizationId: org, code: 'CASH' },
    });
    const draft = (
      await post('sales', {
        warehouseId: warehouse,
        cashSessionId: session,
        customerId: lucia.id,
        lines: [{ variantId: variant.id, quantity: '2' }],
      }).expect(201)
    ).body as Body;
    const mark = whatsapp.received.length;
    await post(`sales/${draft.id}/confirm`, {
      payments: [{ methodId: cash.id, amount: '20.00' }],
    }).expect(201);
    const receipt = whatsapp.received
      .slice(mark)
      .find((m) => m.reference === `receipt:${draft.id}`)!;
    expect(receipt.text).toContain('PEN 2.00 de saldo a favor en puntos');

    // Pedido de compra al proveedor.
    const supplier = (
      await post('suppliers', {
        name: 'Distribuidora Sur',
        phone: '944 555 666',
      }).expect(201)
    ).body as Body;
    const noPhone = (
      await post('suppliers', { name: 'Sin teléfono' }).expect(201)
    ).body as Body;
    const po = async (supplierId: string) =>
      (
        await post('purchase-orders', {
          supplierId,
          warehouseId: warehouse,
          notes: 'Entrega el lunes',
          lines: [{ variantId: variant.id, quantity: '5', unitCost: '1.00' }],
        }).expect(201)
      ).body as Body;
    const order = await po(supplier.id as string);
    const sentBefore = whatsapp.received.length;
    await post(`purchase-orders/${order.id}/whatsapp`).expect(200);
    const message = whatsapp.received[sentBefore]!;
    expect(message.to).toBe('944 555 666');
    expect(message.text).toContain('5 × Pan');
    expect(message.text).toContain('Entrega el lunes');
    const orphan = await po(noPhone.id as string);
    await post(`purchase-orders/${orphan.id}/whatsapp`).expect(409);
    await post(`purchase-orders/${randomUUID()}/whatsapp`).expect(404);
  });

  it('recuerda las citas de mañana solo a quien aceptó, sin repetir y avisando si se reprograma', async () => {
    const tomorrow = addDaysToKey(dayKey(new Date(), 'America/Lima'), 1);
    const at = (time: string) =>
      zonedTime('America/Lima', tomorrow, time).toISOString();
    const branch = await prisma.branch.findFirstOrThrow({
      where: { organizationId: org },
    });
    const service = (
      await post('services', {
        name: 'Limpieza facial',
        durationMin: 30,
        price: '80.00',
      }).expect(201)
    ).body as Body;
    const pro = (
      await post('professionals', {
        branchId: branch.id,
        name: 'Dra. Rojas',
        workStart: '08:00',
        workEnd: '20:00',
        workDays: [0, 1, 2, 3, 4, 5, 6],
      }).expect(201)
    ).body as Body;
    const accepts = await customer({
      name: 'Lucía Díaz',
      whatsappOptIn: true,
      phone: '955 000 111',
    });
    const refuses = await customer({
      name: 'Pedro Sin Aviso',
      whatsappOptIn: false,
      phone: '955 000 222',
    });
    const book = (who: Body, time: string) =>
      post('appointments', {
        customerId: who.id,
        professionalId: pro.id,
        serviceId: service.id,
        startsAt: at(time),
      }).expect(201);
    const first = (await book(accepts, '10:00')).body as Body;
    await book(refuses, '11:00');
    const before = whatsapp.received.length;

    const result = (await post('appointments/reminders').expect(201)).body;
    expect(result).toMatchObject({ sent: 1, failed: 0, day: tomorrow });
    const sent = whatsapp.received.slice(before);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toBe('955 000 111');
    expect(sent[0]!.text).toContain('Lucía');
    expect(sent[0]!.text).toContain('Limpieza facial');
    expect(sent[0]!.text).toContain('Dra. Rojas');
    expect(sent[0]!.text).toContain('10:00');

    // Repetir el aviso no manda otro mensaje.
    await post('appointments/reminders').expect(201);
    expect(whatsapp.received.length).toBe(before + 1);

    // Cambiada de hora, la cita se vuelve a avisar.
    await post(`appointments/${first.id}/reschedule`, {
      startsAt: at('15:30'),
    }).expect(201);
    await post('appointments/reminders').expect(201);
    expect(whatsapp.received.length).toBe(before + 2);
    expect(whatsapp.received.at(-1)!.text).toContain('15:30');

    // Cancelada, ya no se recuerda.
    await post(`appointments/${first.id}/cancel`).expect(201);
    const none = (await post('appointments/reminders').expect(201)).body;
    expect(none).toMatchObject({ sent: 0, failed: 0 });
    whatsapp.state.connected = false;
    await post('appointments/reminders').expect(409);
    whatsapp.state.connected = true;
  });

  it('recuerda todas las citas del día aunque pasen de 50, sin repetir las ya avisadas', async () => {
    const tomorrow = addDaysToKey(dayKey(new Date(), 'America/Lima'), 1);
    const branch = await prisma.branch.findFirstOrThrow({
      where: { organizationId: org },
    });
    const service = (
      await post('services', {
        name: 'Masaje',
        durationMin: 5,
        price: '30.00',
      }).expect(201)
    ).body as Body;
    const pro = (
      await post('professionals', {
        branchId: branch.id,
        name: 'Equipo masajes',
      }).expect(201)
    ).body as Body;
    const client = await customer({
      name: 'Cliente Frecuente',
      whatsappOptIn: true,
      phone: '955 111 000',
    });
    const start = zonedTime('America/Lima', tomorrow, '08:00').getTime();
    const user = await prisma.user.findFirstOrThrow({
      where: { memberships: { some: { organizationId: org } } },
    });
    // 60 citas del mismo día, de 5 minutos cada una (se insertan directo: la agenda real no cruza turnos).
    await prisma.appointment.createMany({
      data: Array.from({ length: 60 }, (_, i) => ({
        organizationId: org,
        branchId: branch.id,
        customerId: client.id as string,
        professionalId: pro.id as string,
        serviceId: service.id as string,
        actorId: user.id,
        startsAt: new Date(start + i * 5 * 60_000),
        endsAt: new Date(start + (i + 1) * 5 * 60_000),
        serviceName: 'Masaje',
        price: 30,
      })),
    });
    const before = whatsapp.received.length;
    const first = (await post('appointments/reminders').expect(201)).body;
    expect(first).toMatchObject({ sent: 60, failed: 0, pending: false });
    expect(whatsapp.received.length).toBe(before + 60);
    // Repetir no manda nada de nuevo.
    await post('appointments/reminders').expect(201);
    expect(whatsapp.received.length).toBe(before + 60);
  });

  it('exige que la tienda encienda el aviso y que WhatsApp esté conectado', async () => {
    whatsapp.state.connected = false;
    await post('whatsapp/debt-reminders').expect(409);
    whatsapp.state.connected = true;
    await patch('settings', { whatsappDebtReminders: false }).expect(200);
    await post('whatsapp/debt-reminders').expect(409);
  });

  it('exige sesión y nunca filtra la clave del servicio', async () => {
    await request(http).get(path('whatsapp/status')).expect(401);
    const status = JSON.stringify(
      (await get('whatsapp/status').expect(200)).body,
    );
    expect(status).not.toContain(API_KEY);
    expect(whatsapp.state.badKeys).toBe(0);
  });

  /** Caja abierta de la prueba. */
  async function till() {
    const open = await prisma.cashSession.findFirst({
      where: { organizationId: org, closedAt: null },
    });
    if (open) return { session: open.id };
    const register = await prisma.cashRegister.findFirstOrThrow({
      where: { organizationId: org },
    });
    const session = (
      await post('cash-sessions', {
        cashRegisterId: register.id,
        opening: '0.00',
      }).expect(201)
    ).body as Body;
    return { session: session.id as string };
  }
});
