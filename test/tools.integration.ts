import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { config } from 'dotenv';
import { randomUUID } from 'node:crypto';
import { Server } from 'node:http';
import { resolve } from 'node:path';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { Environment } from '../src/config/environment';
import { configureApp } from '../src/configure-app';
import { PrismaService } from '../src/database/prisma.service';
import { AuthService } from '../src/modules/auth/services/auth.service';
import { MaintenanceService } from '../src/modules/auth/services/maintenance.service';
import { cleanupTestData } from './cleanup';

config({ path: resolve(__dirname, '../.env'), quiet: true });
const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl || !new URL(databaseUrl).pathname.endsWith('_test'))
  throw new Error(
    'Configura TEST_DATABASE_URL con una base dedicada cuyo nombre termine en _test.',
  );

type Body = Record<string, any>;

describe('Importación, ganancia y sugerencia de compra', () => {
  let app: INestApplication;
  let server: Server;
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
    request(server).get(path(resource)).auth(token, { type: 'bearer' });
  const post = (resource: string, body: Body, key = `key-${randomUUID()}`) =>
    request(server)
      .post(path(resource))
      .auth(token, { type: 'bearer' })
      .set('Idempotency-Key', key)
      .send(body);
  const row = (sku: string, extra: Body = {}) => ({
    name: `Artículo ${sku}`,
    sku,
    cost: '6.00',
    price: '10.00',
    ...extra,
  });

  const patch = (resource: string, body: Body) =>
    request(server)
      .patch(path(resource))
      .auth(token, { type: 'bearer' })
      .send(body);
  /** Caja abierta de la prueba y método en efectivo. */
  const till = async () => ({
    session: (
      await prisma.cashSession.findFirstOrThrow({
        where: { organizationId: org, closedAt: null },
      })
    ).id,
    cash: (
      await prisma.paymentMethod.findFirstOrThrow({
        where: { organizationId: org, code: 'CASH' },
      })
    ).id,
  });

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService)
      .useValue(prisma)
      .compile();
    app = module.createNestApplication({ logger: false });
    configureApp(app);
    await app.init();
    server = app.getHttpServer() as Server;
    const email = `tools-${randomUUID()}@example.com`;
    token = (
      await app.get(AuthService).register(
        {
          email,
          password: 'integration-tools-only-2026',
          name: 'Propietario',
          organizationName: 'Herramientas',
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
  });

  afterAll(async () => {
    try {
      await cleanupTestData(prisma, organizationIds, userIds);
    } finally {
      if (app) await app.close();
      await prisma.$disconnect();
    }
  });

  it('informa cada fila con error y no crea nada', async () => {
    const rejected = await post('products/import', {
      rows: [row('A'), row('A'), row('B', { lowStockThreshold: '1.5' })],
    }).expect(400);
    expect(rejected.body.message).toEqual([
      'Fila 3: el SKU A está repetido',
      'Fila 4: 1.5 no admite esos decimales en UND',
    ]);
    await post('products/import', {
      rows: [row('A', { initialStock: '3' })],
    }).expect(400); // sin almacén
    expect(await prisma.product.count({ where: { organizationId: org } })).toBe(
      0,
    );
  });

  it('importa productos, categorías y stock una sola vez', async () => {
    const body = {
      warehouseId: warehouse,
      rows: [
        row('pan', {
          category: 'Abarrotes',
          initialStock: '20',
          lowStockThreshold: '5',
          barcode: '7751111111111',
        }),
        row('leche', { category: 'abarrotes' }),
      ],
    };
    const key = `key-${randomUUID()}`;
    expect((await post('products/import', body, key).expect(201)).body).toEqual(
      { created: 2 },
    );
    await post('products/import', body, key).expect(201); // reintento
    expect(await prisma.product.count({ where: { organizationId: org } })).toBe(
      2,
    );
    expect(
      await prisma.category.count({ where: { organizationId: org } }),
    ).toBe(1);
    const balance = await prisma.inventoryBalance.findFirstOrThrow({
      where: { organizationId: org },
    });
    expect(balance.quantity.toString()).toBe('20');
    expect(balance.value.toString()).toBe('120');
    // Ya existen en la tienda.
    await post('products/import', body).expect(400);
  });

  it('calcula la ganancia contando como pérdida lo devuelto dañado', async () => {
    const variant = await prisma.productVariant.findFirstOrThrow({
      where: { organizationId: org, sku: 'PAN' },
    });
    const register = await prisma.cashRegister.findFirstOrThrow({
      where: { organizationId: org },
    });
    const cash = await prisma.paymentMethod.findFirstOrThrow({
      where: { organizationId: org, code: 'CASH' },
    });
    const session = (
      await post('cash-sessions', {
        cashRegisterId: register.id,
        opening: '0.00',
      }).expect(201)
    ).body as Body;
    const draft = (
      await post('sales', {
        warehouseId: warehouse,
        cashSessionId: session.id,
        lines: [{ variantId: variant.id, quantity: '10' }],
      }).expect(201)
    ).body as Body;
    const sale = (
      await post(`sales/${draft.id}/confirm`, {
        payments: [{ methodId: cash.id, amount: '100.00' }],
      }).expect(201)
    ).body as Body;
    // 10 × (10 − 6) = 40
    expect((await get('reports/sales').expect(200)).body).toMatchObject({
      cost: '60',
      profit: '40',
    });
    const lineId = (sale.lines as Body[])[0]!.id as string;
    const refund = (restock: boolean) =>
      post(`sales/${sale.id}/returns`, {
        methodId: cash.id,
        cashSessionId: session.id,
        reason: 'Devolución de prueba',
        lines: [{ lineId, quantity: '1', restock }],
      }).expect(201);
    await refund(true); // vuelve al estante: se pierde solo el margen
    await refund(false); // dañado: se pierde también su costo
    // Ingresos 80; costo 60 − 6 recuperado = 54
    expect((await get('reports/sales').expect(200)).body).toMatchObject({
      netTotal: '80',
      cost: '54',
      profit: '26',
      expenses: '0',
      netProfit: '26',
    });
    const category = await prisma.expenseCategory.findFirstOrThrow({
      where: { organizationId: org },
    });
    await post(
      'expenses',
      {
        branchId: register.branchId,
        categoryId: category.id,
        amount: '30.00',
        description: 'Alquiler',
        occurredAt: new Date().toISOString(),
      },
      `key-${randomUUID()}`,
    ).expect(201);
    // Gastar más de lo ganado deja la ganancia neta en negativo.
    expect((await get('reports/sales').expect(200)).body).toMatchObject({
      profit: '26',
      expenses: '30',
      netProfit: '-4',
    });
  });

  it('vende por caja descontando unidades y devuelve la caja completa', async () => {
    const variant = await prisma.productVariant.findFirstOrThrow({
      where: { organizationId: org, sku: 'PAN' },
    });
    const presentations = `products/${variant.productId}/variants/${variant.id}/presentations`;
    await post(presentations, {
      name: 'Uno',
      factor: '1',
      price: '1',
    }).expect(400);
    await post(presentations, {
      name: 'Repetido',
      factor: '6',
      price: '50',
      barcode: '7751111111111', // ya es del producto
    }).expect(409);
    const pack = (
      await post(presentations, {
        name: 'Paquete x6',
        factor: '6',
        price: '54.00',
        barcode: '7752222222222',
      }).expect(201)
    ).body as Body;
    const found = (
      await get(`variants?q=7752222222222&warehouseId=${warehouse}`).expect(200)
    ).body as Body;
    expect((found.items as Body[])[0]!.presentations).toHaveLength(1);

    const stock = async () =>
      (
        await prisma.inventoryBalance.findFirstOrThrow({
          where: { organizationId: org, variantId: variant.id },
        })
      ).quantity.toString();
    const before = Number(await stock());
    const { session, cash } = await till();
    const sell = (lines: Body[]) =>
      post('sales', {
        warehouseId: warehouse,
        cashSessionId: session,
        lines,
      });
    await sell([
      { variantId: variant.id, presentationId: pack.id, quantity: '0.5' },
    ]).expect(400);
    const draft = (
      await sell([
        { variantId: variant.id, quantity: '1' },
        { variantId: variant.id, presentationId: pack.id, quantity: '1' },
      ]).expect(201)
    ).body as Body;
    expect(draft.total).toBe('64');
    const sale = (
      await post(`sales/${draft.id}/confirm`, {
        payments: [{ methodId: cash, amount: '64.00' }],
      }).expect(201)
    ).body as Body;
    expect(Number(await stock())).toBe(before - 7);
    const box = (sale.lines as Body[]).find((l) => l.factor === '6')!;
    expect(box).toMatchObject({
      name: 'Artículo pan (Paquete x6)',
      price: '54',
      cost: '36',
    });
    await post(`sales/${sale.id}/returns`, {
      methodId: cash,
      cashSessionId: session,
      reason: 'Devuelve el paquete',
      lines: [{ lineId: box.id, quantity: '1', restock: true }],
    }).expect(201);
    expect(Number(await stock())).toBe(before - 1);
  });

  it('fía con límite, cobra abonos en caja y descuenta devoluciones de la deuda', async () => {
    const variant = await prisma.productVariant.findFirstOrThrow({
      where: { organizationId: org, sku: 'PAN' },
    });
    const { session, cash } = await till();
    const customer = (
      await post('customers', {
        name: 'Vecina',
        consent: true,
        creditLimit: '25.00',
      }).expect(201)
    ).body as Body;
    const sale = async (quantity: string, customerId?: string) =>
      (
        await post('sales', {
          warehouseId: warehouse,
          cashSessionId: session,
          customerId,
          lines: [{ variantId: variant.id, quantity }],
        }).expect(201)
      ).body as Body;
    const fiar = (id: string, paid?: string) =>
      post(`sales/${id}/confirm`, {
        credit: true,
        payments: paid ? [{ methodId: cash, amount: paid }] : [],
      });
    const account = async () =>
      (await get(`customers/${customer.id}/account`).expect(200)).body as Body;
    const inDrawer = async () =>
      (
        await prisma.cashMovement.aggregate({
          where: { organizationId: org, cashSessionId: session },
          _sum: { amount: true },
        })
      )._sum.amount?.toString() ?? '0';

    await fiar((await sale('1')).id).expect(400); // sin cliente
    await fiar((await sale('3', customer.id)).id).expect(409); // 30 > 25
    const drawer = Number(await inDrawer());
    const credit = (
      await fiar((await sale('2', customer.id)).id, '5.00').expect(201)
    ).body as Body;
    expect(credit.credit).toBe('15');
    expect(Number(await inDrawer())).toBe(drawer + 5);

    const pay = (amount: string, key?: string) =>
      post(
        `customers/${customer.id}/payments`,
        { amount, methodId: cash, cashSessionId: session },
        key,
      );
    await pay('16.00').expect(409);
    const key = `key-${randomUUID()}`;
    await pay('9.00', key).expect(201);
    await pay('9.00', key).expect(201); // reintento: un solo abono
    expect(await account()).toMatchObject({ balance: '6' });
    expect(Number(await inDrawer())).toBe(drawer + 14);
    await patch(`customers/${customer.id}`, { archived: true }).expect(409);

    // Devolver una unidad (10): 6 cancelan la deuda y solo 4 salen de la caja.
    await post(`sales/${credit.id}/returns`, {
      methodId: cash,
      cashSessionId: session,
      reason: 'Devuelve una unidad',
      lines: [
        {
          lineId: (credit.lines as Body[])[0]!.id,
          quantity: '1',
          restock: true,
        },
      ],
    }).expect(201);
    expect(await account()).toMatchObject({ balance: '0' });
    expect(Number(await inDrawer())).toBe(drawer + 10);
    // Anular el abono: vuelve la deuda y el efectivo sale de la caja, una sola vez.
    const entries = (await account()).entries as Body[];
    const payment = entries.find((e) => e.kind === 'PAYMENT')!;
    const voidIt = () =>
      post(`customers/${customer.id}/payments/${payment.id}/void`, {
        cashSessionId: session,
        reason: 'Importe mal escrito',
      });
    await voidIt().expect(201);
    await voidIt().expect(409);
    const after = await account();
    expect(after.balance).toBe('9');
    expect(Number(await inDrawer())).toBe(drawer + 1);
    expect(
      (after.entries as Body[]).find((e) => e.id === payment.id),
    ).toMatchObject({ voided: true });
    await pay('9.00').expect(201); // se vuelve a cobrar correctamente
    expect(await account()).toMatchObject({ balance: '0' });
    expect(Number(await inDrawer())).toBe(drawer + 10);

    const list = (await get('customers').expect(200)).body as Body;
    expect((list.items as Body[])[0]).toMatchObject({ balance: '0' });
    await patch(`customers/${customer.id}`, { archived: true }).expect(200);
  });

  it('compra por paquete y el stock entra en unidades con su costo exacto', async () => {
    const variant = await prisma.productVariant.findFirstOrThrow({
      where: { organizationId: org, sku: 'LECHE' },
      include: { presentations: true },
    });
    const pack = (
      await post(
        `products/${variant.productId}/variants/${variant.id}/presentations`,
        { name: 'Caja x12', factor: '12', price: '100.00' },
      ).expect(201)
    ).body as Body;
    const supplier = (await post('suppliers', { name: 'Lácteos' }).expect(201))
      .body as Body;
    const line = {
      variantId: variant.id,
      presentationId: pack.id as string,
      unitCost: '32.00',
    };
    const create = (quantity: string) =>
      post('purchase-orders', {
        warehouseId: warehouse,
        supplierId: supplier.id,
        lines: [{ ...line, quantity }],
      });
    await create('1.5').expect(400);
    const order = (await create('2').expect(201)).body as Body;
    await post(`purchase-orders/${order.id}/send`, {}).expect(201);
    const detail = (await get(`purchase-orders/${order.id}`).expect(200))
      .body as Body;
    expect((detail.lines as Body[])[0]).toMatchObject({
      name: 'Artículo leche (Caja x12)',
      factor: '12',
      quantity: '2',
    });
    await post(`purchase-orders/${order.id}/receipts`, {
      lines: [
        {
          lineId: (detail.lines as Body[])[0]!.id,
          quantity: '1',
          unitCost: '32.00',
        },
      ],
    }).expect(201);
    const balance = await prisma.inventoryBalance.findFirstOrThrow({
      where: { organizationId: org, variantId: variant.id },
    });
    expect(balance.quantity.toString()).toBe('12');
    expect(balance.value.toString()).toBe('32'); // 32 / 12 no es exacto
  });

  it('sugiere cuánto comprar según lo vendido, el umbral y lo ya pedido', async () => {
    const suggestions = async () =>
      (
        await get(`inventory/restock?warehouseId=${warehouse}&days=30`).expect(
          200,
        )
      ).body as Body[];
    // PAN: 9 en stock, 11 vendidos netos, umbral 5 → 11 + 5 − 9 = 7
    expect(await suggestions()).toEqual([
      expect.objectContaining({
        sku: 'PAN',
        quantity: '9',
        sold: '11',
        pending: '0',
        suggested: '7',
      }),
    ]);
    const supplier = (
      await post('suppliers', { name: 'Proveedor' }).expect(201)
    ).body as Body;
    const variant = await prisma.productVariant.findFirstOrThrow({
      where: { organizationId: org, sku: 'PAN' },
    });
    const order = (
      await post('purchase-orders', {
        warehouseId: warehouse,
        supplierId: supplier.id,
        lines: [{ variantId: variant.id, quantity: '7', unitCost: '6.00' }],
      }).expect(201)
    ).body as Body;
    await post(`purchase-orders/${order.id}/send`, {}).expect(201);
    expect(await suggestions()).toEqual([]);
    await post(`purchase-orders/${order.id}/cancel`, {}).expect(201);
    // Una orden cancelada no cuenta ni como pedido ni como último proveedor.
    expect(await suggestions()).toEqual([
      expect.objectContaining({ supplierId: null, unitCost: '6' }),
    ]);
    const draft = (
      await post('purchase-orders', {
        warehouseId: warehouse,
        supplierId: supplier.id,
        lines: [{ variantId: variant.id, quantity: '7', unitCost: '5.50' }],
      }).expect(201)
    ).body as Body;
    expect(await suggestions()).toEqual([
      expect.objectContaining({
        supplierId: supplier.id,
        supplierName: 'Proveedor',
        unitCost: '5.5',
      }),
    ]);
    await post(`purchase-orders/${draft.id}/send`, {}).expect(201);
    await get(`inventory/restock?warehouseId=${randomUUID()}`).expect(404);
  });

  it('aplica el precio por mayor desde la cantidad mínima', async () => {
    const variant = await prisma.productVariant.findFirstOrThrow({
      where: { organizationId: org, sku: 'PAN' },
    });
    const url = `products/${variant.productId}/variants/${variant.id}`;
    await patch(url, { wholesaleMinQty: '5' }).expect(400);
    await patch(url, { wholesalePrice: '8.00', wholesaleMinQty: '5' }).expect(
      200,
    );
    const quote = async (quantity: string) =>
      (
        await post('quotes', {
          warehouseId: warehouse,
          lines: [{ variantId: variant.id, quantity }],
        }).expect(201)
      ).body as Body;
    expect((await quote('4')).total).toBe('40');
    const big = await quote('5');
    expect(big.total).toBe('40'); // 5 × 8
    expect(big.folio).toBe('C-00000002');
    const list = (await get('quotes').expect(200)).body as Body;
    expect(list.items).toHaveLength(2);
  });

  it('cambia precios en bloque con vista previa y sin aplicarse dos veces', async () => {
    const price = async () =>
      (
        await prisma.productVariant.findFirstOrThrow({
          where: { organizationId: org, sku: 'PAN' },
        })
      ).price.toString();
    const body = { percent: '5', step: '0.50' };
    const preview = (
      await post('products/bulk-price', { ...body, preview: true }).expect(201)
    ).body as Body;
    expect(preview.count).toBe(2);
    expect(await price()).toBe('10');
    const key = `key-${randomUUID()}`;
    await post('products/bulk-price', body, key).expect(201);
    await post('products/bulk-price', body, key).expect(201);
    expect(await price()).toBe('10.5');
    await post('products/bulk-price', { percent: '-95' }).expect(400);
  });

  it('ajusta un conteo completo o nada si el stock cambió', async () => {
    const variants = await prisma.productVariant.findMany({
      where: { organizationId: org },
      orderBy: { sku: 'asc' },
    });
    const stock = async (variantId: string) =>
      (
        await prisma.inventoryBalance.findFirst({
          where: { organizationId: org, variantId },
        })
      )?.quantity.toString() ?? '0';
    const [first, second] = variants as [
      (typeof variants)[0],
      (typeof variants)[0],
    ];
    const lines = async (stale = false) => [
      {
        variantId: first.id,
        expected: await stock(first.id),
        counted: '4',
      },
      {
        variantId: second.id,
        expected: stale ? '999' : await stock(second.id),
        counted: '7',
      },
    ];
    const before = await stock(first.id);
    const send = (body: Body) =>
      post('inventory/counts', {
        warehouseId: warehouse,
        reason: 'Conteo mensual',
        ...body,
      });
    await send({ lines: await lines(true) }).expect(409);
    expect(await stock(first.id)).toBe(before);
    await send({ lines: await lines() }).expect(201);
    expect(await stock(first.id)).toBe('4');
    expect(await stock(second.id)).toBe('7');
  });

  it('borra sesiones vencidas e idempotencia antigua sin tocar lo vigente', async () => {
    const userId = userIds[0]!;
    const old = await prisma.session.create({
      data: {
        userId,
        tokenHash: randomUUID().replaceAll('-', '').padEnd(64, '0'),
        expiresAt: new Date(Date.now() - 8 * 86_400_000),
      },
    });
    const records = () =>
      prisma.idempotencyRecord.count({ where: { organizationId: org } });
    const before = await records();
    await app.get(MaintenanceService).purge();
    expect(await prisma.session.findUnique({ where: { id: old.id } })).toBe(
      null,
    );
    expect(await records()).toBe(before);
    await get('customers').expect(200); // la sesión vigente sigue
  });

  it('lleva la deuda con el proveedor: compra al crédito, pago y anulación', async () => {
    const { session, cash } = await till();
    expect(cash).toBeDefined();
    const variant = await prisma.productVariant.findFirstOrThrow({
      where: { organizationId: org, sku: 'PAN' },
    });
    const supplier = (
      await post('suppliers', { name: 'Distribuidora' }).expect(201)
    ).body as Body;
    const order = (
      await post('purchase-orders', {
        warehouseId: warehouse,
        supplierId: supplier.id,
        lines: [{ variantId: variant.id, quantity: '10', unitCost: '6.00' }],
      }).expect(201)
    ).body as Body;
    await post(`purchase-orders/${order.id}/send`, {}).expect(201);
    await post(`purchase-orders/${order.id}/receipts`, {
      credit: true,
      lines: [
        {
          lineId: (order.lines as Body[])[0]!.id,
          quantity: '10',
          unitCost: '6.00',
        },
      ],
    }).expect(201);
    const account = `suppliers/${supplier.id}/account`;
    const payments = `suppliers/${supplier.id}/payments`;
    expect((await get(account).expect(200)).body).toMatchObject({
      balance: '60',
    });
    await post(payments, { amount: '60.01' }).expect(409);
    const drawer = async () =>
      ((await get(`cash-sessions/${session}`).expect(200)).body as Body)
        .currentExpected as string;
    const before = Number(await drawer());
    // Con dinero de la caja y con dinero de fuera.
    const key = `key-${randomUUID()}`;
    const body = { amount: '20.00', cashSessionId: session };
    const paid = (await post(payments, body, key).expect(201)).body as Body;
    await post(payments, body, key).expect(201); // reintento
    await post(payments, { amount: '10.00', note: 'Transferencia' }).expect(
      201,
    );
    expect(Number(await drawer())).toBe(before - 20);
    await patch(`suppliers/${supplier.id}`, { archived: true }).expect(409);
    const undo = `${payments}/${paid.id}/void`;
    await post(undo, { reason: 'Importe equivocado' }).expect(400); // falta la caja
    await post(undo, {
      cashSessionId: session,
      reason: 'Importe equivocado',
    }).expect(201);
    await post(undo, {
      cashSessionId: session,
      reason: 'Otra vez',
    }).expect(409);
    expect(Number(await drawer())).toBe(before);
    expect((await get(account).expect(200)).body).toMatchObject({
      balance: '50',
    });
    expect(
      (await get('suppliers?q=Distribuidora').expect(200)).body,
    ).toMatchObject({
      items: [{ balance: '50' }],
    });
  });

  it('devuelve mercadería al proveedor: baja stock, la deuda y el reembolso', async () => {
    const { session } = await till();
    const variant = await prisma.productVariant.findFirstOrThrow({
      where: { organizationId: org, sku: 'PAN' },
    });
    const stock = async () =>
      Number(
        (
          await prisma.inventoryBalance.findFirstOrThrow({
            where: { organizationId: org, variantId: variant.id },
          })
        ).quantity,
      );
    const drawer = async () =>
      Number(
        ((await get(`cash-sessions/${session}`).expect(200)).body as Body)
          .currentExpected,
      );
    const supplier = (
      await post('suppliers', { name: 'Devoluciones SA' }).expect(201)
    ).body as Body;
    const order = (
      await post('purchase-orders', {
        warehouseId: warehouse,
        supplierId: supplier.id,
        lines: [{ variantId: variant.id, quantity: '10', unitCost: '6.00' }],
      }).expect(201)
    ).body as Body;
    const lineId = (order.lines as Body[])[0]!.id as string;
    await post(`purchase-orders/${order.id}/send`, {}).expect(201);
    await post(`purchase-orders/${order.id}/receipts`, {
      credit: true,
      lines: [{ lineId, quantity: '10', unitCost: '6.00' }],
    }).expect(201);
    const account = `suppliers/${supplier.id}/account`;
    const returns = `purchase-orders/${order.id}/returns`;
    const give = (quantity: string, extra: Body = {}, key?: string) =>
      post(
        returns,
        {
          reason: 'Producto dañado',
          lines: [{ lineId, quantity, unitCost: '6.00' }],
          ...extra,
        },
        key,
      );
    const start = await stock();

    // Mientras se debe, la devolución reduce la deuda.
    const key = `key-${randomUUID()}`;
    expect((await give('4', {}, key).expect(201)).body).toMatchObject({
      total: '24',
      creditApplied: '24',
      refund: '0',
      balance: '36',
    });
    await give('4', {}, key).expect(201); // reintento
    expect(await stock()).toBe(start - 4);
    await give('7').expect(409); // solo quedan 6 por devolver
    expect(await stock()).toBe(start - 4);

    // Pagada la deuda, lo devuelto vuelve como dinero.
    await post(`suppliers/${supplier.id}/payments`, { amount: '36.00' }).expect(
      201,
    );
    const before = await drawer();
    expect(
      (await give('2', { cashSessionId: session }).expect(201)).body,
    ).toMatchObject({ creditApplied: '0', refund: '12', balance: '0' });
    expect(await drawer()).toBe(before + 12);
    // Sin caja, el reembolso queda registrado fuera de ella.
    expect((await give('2').expect(201)).body).toMatchObject({ refund: '12' });
    expect(await drawer()).toBe(before + 12);
    await give('3').expect(409); // de las 10 recibidas, ya se devolvieron 8
    expect((await get(account).expect(200)).body).toMatchObject({
      balance: '0',
    });
    expect((await get(returns).expect(200)).body).toHaveLength(3);
  });

  it('marca favoritos y los lista solos', async () => {
    const variant = await prisma.productVariant.findFirstOrThrow({
      where: { organizationId: org, sku: 'PAN' },
    });
    expect(
      (await get('variants?favorite=true').expect(200)).body,
    ).toMatchObject({ items: [] });
    await patch(`products/${variant.productId}/variants/${variant.id}`, {
      favorite: true,
    }).expect(200);
    expect(
      (await get('variants?favorite=true').expect(200)).body,
    ).toMatchObject({ items: [{ sku: 'PAN' }] });
  });

  it('muestra la ganancia por producto y el stock que no se vende', async () => {
    const report = async () =>
      (await get('product-insights?days=30').expect(200)).body as Body;
    const first = await report();
    const bread = (first.best as Body[]).find((p) => p.sku === 'PAN')!;
    expect(Number(bread.profit)).toBeGreaterThan(0);
    // Un artículo antiguo con stock y sin ventas cuenta como parado.
    await post('products/import', {
      warehouseId: warehouse,
      rows: [row('PARADO', { initialStock: '5' })],
    }).expect(201);
    const idle = async () =>
      ((await report()).idle as Body[]).find((p) => p.sku === 'PARADO');
    expect(await idle()).toBeUndefined(); // recién creado
    await prisma.productVariant.updateMany({
      where: { organizationId: org, sku: 'PARADO' },
      data: { createdAt: new Date(Date.now() - 90 * 24 * 60 * 60 * 1000) },
    });
    expect(Number((await idle())!.value)).toBe(30);
    await get('product-insights?days=1').expect(400);
  });

  it('registra un gasto fijo una sola vez al mes', async () => {
    const { session } = await till();
    const { branchId } = await prisma.cashRegister.findFirstOrThrow({
      where: { organizationId: org },
    });
    const category = await prisma.expenseCategory.findFirstOrThrow({
      where: { organizationId: org },
    });
    const rent = (
      await post('recurring-expenses', {
        branchId,
        categoryId: category.id,
        description: 'Internet',
        amount: '15.00',
        dayOfMonth: 5,
      }).expect(201)
    ).body as Body;
    const list = async () =>
      (await get('recurring-expenses').expect(200)).body as Body;
    expect(await list()).toMatchObject({ items: [{ paidThisMonth: false }] });
    const before = await prisma.expense.count({
      where: { organizationId: org },
    });
    const register = `recurring-expenses/${rent.id}/register`;
    const key = `key-${randomUUID()}`;
    await post(register, { cashSessionId: session }, key).expect(201);
    await post(register, { cashSessionId: session }, key).expect(201); // reintento
    await post(register, {}).expect(409);
    expect(await prisma.expense.count({ where: { organizationId: org } })).toBe(
      before + 1,
    );
    expect(await list()).toMatchObject({ items: [{ paidThisMonth: true }] });
    await post(`recurring-expenses/${rent.id}/archive`, {}).expect(201);
    expect(await list()).toMatchObject({ items: [] });
  });

  it('avisa lo que vence, descontando lo vendido desde el lote más antiguo', async () => {
    await post('products/import', {
      warehouseId: warehouse,
      rows: [row('YOGUR', { initialStock: '10' })],
    }).expect(201);
    const variant = await prisma.productVariant.findFirstOrThrow({
      where: { organizationId: org, sku: 'YOGUR' },
    });
    const day = (offset: number) =>
      new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
    const batch = (quantity: string, expiresOn: string) =>
      post('inventory/expiry', {
        warehouseId: warehouse,
        variantId: variant.id,
        quantity,
        expiresOn,
      }).expect(201);
    const old = (await batch('6', day(-3))).body as Body;
    await batch('7', day(10));
    await batch('2', day(200));
    const expiring = async (days = 30) =>
      (await get(`inventory/expiring?days=${days}`).expect(200)).body
        .items as Body[];
    // 10 en stock: 2 son del lote lejano, 7 del que vence pronto y 1 del vencido.
    expect(await expiring()).toEqual([
      expect.objectContaining({ quantity: '1', expired: true }),
      expect.objectContaining({ quantity: '7', expired: false }),
    ]);
    expect(await expiring(365)).toHaveLength(3);
    await post(`inventory/expiry/${old.id}/dismiss`, {}).expect(201);
    expect(await expiring()).toEqual([
      expect.objectContaining({ quantity: '7' }),
    ]);

    // Al recibir una compra se puede anotar el vencimiento.
    const supplier = await prisma.supplier.findFirstOrThrow({
      where: { organizationId: org },
    });
    const order = (
      await post('purchase-orders', {
        warehouseId: warehouse,
        supplierId: supplier.id,
        lines: [{ variantId: variant.id, quantity: '4', unitCost: '6.00' }],
      }).expect(201)
    ).body as Body;
    await post(`purchase-orders/${order.id}/send`, {}).expect(201);
    await post(`purchase-orders/${order.id}/receipts`, {
      lines: [
        {
          lineId: order.lines[0].id,
          quantity: '4',
          unitCost: '6.00',
          expiresOn: day(20),
        },
      ],
    }).expect(201);
    expect((await expiring()).map((i) => i.expiresOn)).toEqual([
      day(10),
      day(20),
    ]);
  });

  it('aplica la promoción "3 por 25" al vender', async () => {
    await post('products/import', {
      warehouseId: warehouse,
      rows: [row('PROMO', { initialStock: '10' })],
    }).expect(201);
    const variant = await prisma.productVariant.findFirstOrThrow({
      where: { organizationId: org, sku: 'PROMO' },
    });
    const url = `products/${variant.productId}/variants/${variant.id}`;
    await patch(url, { promoQty: '3' }).expect(400); // falta el precio
    await patch(url, { promoQty: '3', promoPrice: '25.00' }).expect(200);
    const { session, cash } = await till();
    const sale = (
      await post('sales', {
        warehouseId: warehouse,
        cashSessionId: session,
        lines: [{ variantId: variant.id, quantity: '4' }],
      }).expect(201)
    ).body as Body;
    // 3 por 25 más 1 a 10.
    expect(sale).toMatchObject({ gross: '40', discount: '5', total: '35' });
    await post(`sales/${sale.id}/confirm`, {
      payments: [{ methodId: cash, amount: '35.00' }],
      expectedTotal: '35.00',
    }).expect(201);
  });
});
