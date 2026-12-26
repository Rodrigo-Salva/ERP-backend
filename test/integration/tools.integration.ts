import { addDaysToKey, dayKey } from '../../src/common/domain/time';
import { ean13Check } from '../../src/modules/catalog/services/internal-barcodes.service';
import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { config } from 'dotenv';
import { randomUUID } from 'node:crypto';
import { Server } from 'node:http';
import { resolve } from 'node:path';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { Environment } from '../../src/config/environment';
import { configureApp } from '../../src/configure-app';
import { PrismaService } from '../../src/database/prisma.service';
import { AuthService } from '../../src/modules/auth/services/auth.service';
import { MaintenanceService } from '../../src/modules/auth/services/maintenance.service';
import { cleanupTestData } from '../support/cleanup';

config({ path: resolve(__dirname, '../../.env'), quiet: true });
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
          taxRate: '0',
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
    // El impuesto propio llega al producto; sin valor se usa el general.
    const taxes = await prisma.product.findMany({
      where: { organizationId: org },
      orderBy: { name: 'asc' },
      select: { name: true, taxRate: true },
    });
    expect(taxes.map((p) => p.taxRate?.toString() ?? null).sort()).toEqual([
      '0',
      null,
    ]);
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

  it('marca la cotización como aceptada al cobrar la venta que salió de ella, una sola vez', async () => {
    const variant = await prisma.productVariant.findFirstOrThrow({
      where: { organizationId: org, sku: 'PAN' },
    });
    const { session, cash } = await till();
    const lines = [{ variantId: variant.id, quantity: '1' }];
    const quote = (
      await post('quotes', { warehouseId: warehouse, lines }).expect(201)
    ).body as Body;
    const sale = (quoteId?: string) =>
      post('sales', {
        warehouseId: warehouse,
        cashSessionId: session,
        quoteId,
        lines,
      });
    await sale(randomUUID()).expect(404); // cotización inexistente
    const first = (await sale(quote.id as string).expect(201)).body as Body;
    const second = (await sale(quote.id as string).expect(201)).body as Body;
    const accepted = async () =>
      (
        await prisma.quote.findUniqueOrThrow({
          where: { id: quote.id as string },
        })
      ).acceptedAt;
    expect(await accepted()).toBeNull(); // un borrador no la acepta
    const pay = { payments: [{ methodId: cash, amount: '100.00' }] };
    await post(`sales/${first.id}/confirm`, pay).expect(201);
    expect(await accepted()).not.toBeNull();
    expect(
      (
        await prisma.quote.findUniqueOrThrow({
          where: { id: quote.id as string },
        })
      ).saleId,
    ).toBe(first.id);
    // La otra venta del mismo origen ya no se cobra, y no se crean más con esa cotización.
    await post(`sales/${second.id}/confirm`, pay).expect(409);
    await sale(quote.id as string).expect(409);
    const list = (await get('quotes').expect(200)).body as Body;
    expect((list.items as Body[]).find((q) => q.id === quote.id)).toMatchObject(
      { saleId: first.id },
    );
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

  it('fija el plazo de pago y avisa lo vencido, pagando primero lo más antiguo', async () => {
    const variant = await prisma.productVariant.findFirstOrThrow({
      where: { organizationId: org, sku: 'PAN' },
    });
    const supplier = (
      await post('suppliers', {
        name: 'Panadería Mayorista',
        paymentTermDays: 15,
      }).expect(201)
    ).body as Body;
    await post('suppliers', { name: 'X', paymentTermDays: 400 }).expect(400);
    const buy = async (cost: string, extra: Body = {}, status = 201) => {
      const order = (
        await post('purchase-orders', {
          warehouseId: warehouse,
          supplierId: supplier.id,
          lines: [{ variantId: variant.id, quantity: '10', unitCost: cost }],
        }).expect(201)
      ).body as Body;
      await post(`purchase-orders/${order.id}/send`, {}).expect(201);
      await post(`purchase-orders/${order.id}/receipts`, {
        credit: true,
        ...extra,
        lines: [
          {
            lineId: (order.lines as Body[])[0]!.id,
            quantity: '10',
            unitCost: cost,
          },
        ],
      }).expect(status);
    };
    // El plazo corre desde el día de la organización (Lima), no el de UTC.
    const days = (offset: number) =>
      addDaysToKey(dayKey(new Date(), 'America/Lima'), offset);
    await buy('6.00'); // sin fecha: hoy + 15 días del proveedor
    await buy('4.00', { dueOn: days(30) });
    await buy('1.00', { dueOn: days(-3) }, 400); // no puede ser del pasado
    const receipts = await prisma.goodsReceipt.findMany({
      where: { organizationId: org, order: { supplierId: supplier.id } },
      orderBy: { credit: 'desc' },
    });
    const dueOf = (credit: string) =>
      receipts
        .find((r) => r.credit.toString() === credit)
        ?.dueOn?.toISOString()
        .slice(0, 10);
    expect(receipts).toHaveLength(2);
    expect(dueOf('60')).toBe(days(15));
    expect(dueOf('40')).toBe(days(30));
    // Una compra anterior que ya venció (las recepciones no se pueden editar).
    const first = receipts[0]!;
    await prisma.goodsReceipt.create({
      data: {
        organizationId: org,
        branchId: first.branchId,
        purchaseOrderId: first.purchaseOrderId,
        actorId: first.actorId,
        lines: [],
        credit: 50,
        dueOn: new Date(days(-1)),
      },
    });
    const lists = async () =>
      (await get('suppliers/payables').expect(200)).body as Body;
    const mine = async () =>
      ((await lists()).items as Body[]).find((s) => s.id === supplier.id);
    expect(await mine()).toMatchObject({
      balance: '150',
      overdue: '50',
      oldestDueOn: days(-1),
      nextDueOn: days(-1),
    });
    expect(
      ((await lists()).items as Body[])[0]!.id, // lo vencido va primero
    ).toBe(supplier.id);
    expect(
      (await get(`suppliers/${supplier.id}/account`).expect(200)).body,
    ).toMatchObject({ balance: '150', overdue: '50' });
    const payables = (
      (await get('dashboard').expect(200)).body.operations as Body
    ).payables as Body;
    expect(Number(payables.overdue)).toBeGreaterThanOrEqual(50);
    expect(payables.overdueSuppliers).toBeGreaterThanOrEqual(1);
    // Un pago parcial cubre primero la compra más antigua.
    await post(`suppliers/${supplier.id}/payments`, { amount: '20.00' }).expect(
      201,
    );
    expect(await mine()).toMatchObject({ balance: '130', overdue: '30' });
    await post(`suppliers/${supplier.id}/payments`, { amount: '30.00' }).expect(
      201,
    );
    expect(await mine()).toMatchObject({
      balance: '100',
      overdue: '0',
      nextDueOn: days(15),
    });
    await post(`suppliers/${supplier.id}/payments`, {
      amount: '100.00',
    }).expect(201);
    expect(await mine()).toBeUndefined();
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

  it('clasifica los artículos en A, B y C con su rotación y días de stock', async () => {
    const report = (await get('abc?days=30').expect(200)).body as Body;
    const items = report.items as Body[];
    expect(items.length).toBeGreaterThan(0);
    // De mayor a menor venta, las clases nunca vuelven atrás y el aporte suma ~100 %.
    const order = items.map((i) => i.abc as string).join('');
    expect(order).toMatch(/^A+B*C*$/);
    const share = items.reduce((sum, i) => sum + Number(i.share), 0);
    expect(share).toBeGreaterThan(99);
    expect(share).toBeLessThan(101);
    const bread = items.find((i) => i.sku === 'PAN')!;
    expect(bread).toBeDefined();
    expect(Number(bread.units)).toBeGreaterThan(0);
    expect(bread.stock).toBeDefined();
    const summary = report.summary as Body;
    expect(Number(summary.a) + Number(summary.b) + Number(summary.c)).toBe(
      items.length,
    );
    await get('abc?days=1').expect(400);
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

  it('da de baja lo vencido como merma y puede impedir vender mercadería vencida', async () => {
    await post('products/import', {
      warehouseId: warehouse,
      rows: [
        row('LECHE-VENC', { initialStock: '10' }),
        row('QUESO-VENC', { initialStock: '5' }),
      ],
    }).expect(201);
    const variantOf = (sku: string) =>
      prisma.productVariant.findFirstOrThrow({
        where: { organizationId: org, sku },
      });
    const leche = await variantOf('LECHE-VENC');
    const queso = await variantOf('QUESO-VENC');
    const day = (offset: number) =>
      new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
    const batch = async (variantId: string, quantity: string, on: string) =>
      (
        await post('inventory/expiry', {
          warehouseId: warehouse,
          variantId,
          quantity,
          expiresOn: on,
        }).expect(201)
      ).body as Body;
    const stock = async (variantId: string) =>
      (
        await prisma.inventoryBalance.findFirstOrThrow({
          where: { organizationId: org, warehouseId: warehouse, variantId },
        })
      ).quantity.toString();

    // 10 en stock: 2 del lote lejano, 7 del próximo y 1 del vencido.
    const old = await batch(leche.id, '6', day(-3));
    await batch(leche.id, '7', day(10));
    await batch(leche.id, '2', day(200));
    await post('inventory/expiry/' + old.id + '/write-off', {
      reason: 'x',
    }).expect(400); // motivo muy corto
    await post(`inventory/expiry/${randomUUID()}/write-off`, {}).expect(404);
    const key = `key-${randomUUID()}`;
    const written = (
      await post(`inventory/expiry/${old.id}/write-off`, {}, key).expect(201)
    ).body as Body;
    expect(written).toMatchObject({ id: old.id, quantity: '1' });
    expect(Number(written.loss)).toBeCloseTo(6, 2); // 1 unidad a costo 6
    expect(await stock(leche.id)).toBe('9');
    const movement = await prisma.inventoryMovement.findFirstOrThrow({
      where: {
        organizationId: org,
        variantId: leche.id,
        reason: 'Merma: vencido',
      },
    });
    expect(movement).toMatchObject({ kind: 'ADJUSTMENT' });
    expect(movement.delta.toString()).toBe('-1');
    // El reintento con la misma clave no vuelve a descontar; con otra, ya no queda nada.
    await post(`inventory/expiry/${old.id}/write-off`, {}, key).expect(201);
    expect(await stock(leche.id)).toBe('9');
    await post(`inventory/expiry/${old.id}/write-off`, {}).expect(409);
    const left = (await get('inventory/expiring?days=30').expect(200)).body
      .items as Body[];
    expect(left.filter((i) => i.sku === 'LECHE-VENC')).toEqual([
      expect.objectContaining({ quantity: '7', expired: false }),
    ]);

    // La baja cuenta como pérdida del mes, junto con las demás mermas.
    const results = (await get('monthly-results?months=1').expect(200)).body;
    expect(
      (results.shrinkageReasons as Body[]).find(
        (r) => r.reason === 'Merma: vencido',
      ),
    ).toMatchObject({ units: '1.000' });

    // Por omisión se puede vender aunque haya unidades vencidas...
    const { session, cash } = await till();
    await batch(queso.id, '5', day(-2));
    const sell = async (quantity: string) => {
      const draft = (
        await post('sales', {
          warehouseId: warehouse,
          cashSessionId: session,
          lines: [{ variantId: queso.id, quantity }],
        }).expect(201)
      ).body as Body;
      return post(`sales/${draft.id}/confirm`, {
        payments: [{ methodId: cash, amount: '100.00' }],
      });
    };
    expect((await sell('1')).status).toBe(201);
    // ...pero con la opción encendida se rechaza hasta darlas de baja.
    await patch('settings', { blockExpiredSales: true }).expect(200);
    const blocked = await sell('1');
    expect(blocked.status).toBe(409);
    expect(blocked.body).toMatchObject({ code: 'EXPIRED_STOCK' });
    expect(await stock(queso.id)).toBe('4');
    const expired = (
      (await get('inventory/expiring?days=0').expect(200)).body.items as Body[]
    ).find((i) => i.sku === 'QUESO-VENC')!;
    expect(expired).toMatchObject({ quantity: '4', expired: true });
    await post(`inventory/expiry/${expired.id}/write-off`, {}).expect(201);
    expect(await stock(queso.id)).toBe('0');
    await patch('settings', { blockExpiredSales: false }).expect(200);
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

  it('guarda cada cambio de precio y costo y muestra lo que costó cada compra', async () => {
    await post('products/import', {
      warehouseId: warehouse,
      rows: [row('HIST')],
    }).expect(201);
    const variant = await prisma.productVariant.findFirstOrThrow({
      where: { organizationId: org, sku: 'HIST' },
    });
    await patch(`products/${variant.productId}`, {
      price: '12.00',
      cost: '7.00',
    }).expect(200);
    await patch(`products/${variant.productId}/variants/${variant.id}`, {
      price: '13.00',
    }).expect(200);
    // Guardar el mismo valor no deja rastro.
    await patch(`products/${variant.productId}/variants/${variant.id}`, {
      price: '13.00',
    }).expect(200);
    const supplier = await prisma.supplier.findFirstOrThrow({
      where: { organizationId: org },
    });
    const order = (
      await post('purchase-orders', {
        warehouseId: warehouse,
        supplierId: supplier.id,
        lines: [{ variantId: variant.id, quantity: '2', unitCost: '8.00' }],
      }).expect(201)
    ).body as Body;
    await post(`purchase-orders/${order.id}/send`, {}).expect(201);
    await post(`purchase-orders/${order.id}/receipts`, {
      lines: [{ lineId: order.lines[0].id, quantity: '2', unitCost: '8.00' }],
    }).expect(201);
    const history = (
      await get(`variants/${variant.id}/price-history`).expect(200)
    ).body as Body;
    expect(
      (history.changes as Body[])
        .map((c) => [c.field, c.before, c.after])
        .sort(),
    ).toEqual([
      ['cost', '6', '7'],
      ['price', '10', '12'],
      ['price', '12', '13'],
    ]);
    expect(history.purchases).toEqual([
      expect.objectContaining({
        quantity: '2',
        unitCost: '8',
        supplierName: supplier.name,
      }),
    ]);
  });

  it('cierra la caja con el desglose de billetes y monedas', async () => {
    const branch = await prisma.branch.findFirstOrThrow({
      where: { organizationId: org },
    });
    const register = (
      await post('cash-registers', {
        branchId: branch.id,
        name: 'Caja 2',
      }).expect(201)
    ).body as Body;
    const session = (
      await post('cash-sessions', {
        cashRegisterId: register.id,
        opening: '10.00',
      }).expect(201)
    ).body as Body;
    const close = (body: Body) =>
      post(`cash-sessions/${session.id}/close`, body);
    // 2 × 20 + 3 × 0.5 = 41.50, no 40.
    await close({
      counted: '40.00',
      denominations: { '20': 2, '0.5': 3 },
    }).expect(400);
    const closed = (
      await close({
        counted: '41.50',
        denominations: { '20': 2, '0.5': 3, '100': 0 },
      }).expect(201)
    ).body as Body;
    expect(closed.difference).toBe('31.5');
    const saved = await prisma.cashSession.findUniqueOrThrow({
      where: { id: session.id as string },
    });
    expect(saved.countBreakdown).toEqual({ '20': 2, '0.5': 3 });
  });

  it('clasifica los productos A/B/C y agrupa las ventas por hora y día', async () => {
    const insights = (await get('sales-insights?days=30').expect(200))
      .body as Body;
    // Lo vendido en las pruebas anteriores aparece repartido en alguna hora y día.
    expect((insights.hours as Body[]).length).toBeGreaterThan(0);
    const sales = (insights.hours as Body[]).reduce(
      (sum: number, h) => sum + (h.sales as number),
      0,
    );
    expect(
      (insights.weekdays as Body[]).reduce(
        (sum: number, d) => sum + (d.sales as number),
        0,
      ),
    ).toBe(sales);
    const products = insights.products as Body[];
    expect(products[0]).toMatchObject({ class: 'A' });
    // El ingreso va de mayor a menor y las partes suman 100 %.
    const shares = products.map((p) => Number(p.share));
    expect([...shares].sort((a, b) => b - a)).toEqual(shares);
    expect(
      Math.round(shares.reduce((sum, share) => sum + share, 0)),
    ).toBeGreaterThanOrEqual(99);
    const classes = insights.classes as Body;
    expect(
      (classes.A.products as number) +
        (classes.B.products as number) +
        (classes.C.products as number),
    ).toBe(products.length);
  });

  it('guarda la foto de un producto y la sirve con su tipo', async () => {
    await post('products/import', {
      warehouseId: warehouse,
      rows: [row('FOTO')],
    }).expect(201);
    const product = await prisma.product.findFirstOrThrow({
      where: { organizationId: org, variants: { some: { sku: 'FOTO' } } },
    });
    await get(`products/${product.id}/image`).expect(404);
    // Un GIF de 1×1 basta: el servidor no interpreta la imagen.
    const data = Buffer.alloc(200, 7).toString('base64');
    await post(`products/${product.id}/image`, {
      contentType: 'image/gif',
      data,
    }).expect(400);
    await post(`products/${product.id}/image`, {
      contentType: 'image/jpeg',
      data: 'x'.repeat(100_001),
    }).expect(400);
    const saved = (
      await post(`products/${product.id}/image`, {
        contentType: 'image/jpeg',
        data,
      }).expect(201)
    ).body as Body;
    expect(saved.imageUpdatedAt).toEqual(expect.any(String));
    const image = await get(`products/${product.id}/image`).expect(200);
    expect(image.headers['content-type']).toContain('image/jpeg');
    expect((image.body as Buffer).length).toBe(200);
    // La lista dice que hay foto, sin cargarla.
    const listed = (await get('products?q=FOTO').expect(200)).body
      .items as Body[];
    expect(listed[0]!.imageUpdatedAt).toEqual(expect.any(String));
    await post(`products/${product.id}/image/remove`, {}).expect(201);
    await get(`products/${product.id}/image`).expect(404);
  });

  it('descuenta un combo de artículos distintos al vender y al cotizar', async () => {
    await post('products/import', {
      warehouseId: warehouse,
      rows: [
        row('COLA', { price: '3.00', initialStock: '10' }),
        row('GALL', { price: '2.00', initialStock: '10' }),
      ],
    }).expect(201);
    const [cola, gall] = await Promise.all(
      ['COLA', 'GALL'].map((sku) =>
        prisma.productVariant.findFirstOrThrow({
          where: { organizationId: org, sku },
        }),
      ),
    );
    await post('combos', {
      name: 'Gaseosa + galleta',
      price: '4.00',
      items: [{ variantId: cola!.id, quantity: '1' }],
    }).expect(400); // un combo necesita al menos dos artículos
    const combo = (
      await post('combos', {
        name: 'Gaseosa + galleta',
        price: '4.00',
        items: [
          { variantId: cola!.id, quantity: '1' },
          { variantId: gall!.id, quantity: '1' },
        ],
      }).expect(201)
    ).body as Body;
    expect((await get('combos').expect(200)).body).toHaveLength(1);
    const { session, cash } = await till();
    const lines = [
      { variantId: cola!.id, quantity: '2' },
      { variantId: gall!.id, quantity: '3' },
    ];
    // Lista 2×3 + 3×2 = 12; hay 2 combos completos (ahorran 1 c/u) y sobra 1 galleta.
    const sale = (
      await post('sales', {
        warehouseId: warehouse,
        cashSessionId: session,
        lines,
      }).expect(201)
    ).body as Body;
    expect(sale).toMatchObject({ gross: '12', discount: '2', total: '10' });
    await post(`sales/${sale.id}/confirm`, {
      payments: [{ methodId: cash, amount: '10.00' }],
      expectedTotal: '10.00',
    }).expect(201);
    const quote = (
      await post('quotes', { warehouseId: warehouse, lines }).expect(201)
    ).body as Body;
    expect(quote.total).toBe('10');
    // Archivado, deja de aplicarse.
    await post(`combos/${combo.id}/archive`, {}).expect(201);
    const plain = (
      await post('sales', {
        warehouseId: warehouse,
        cashSessionId: session,
        lines,
      }).expect(201)
    ).body as Body;
    expect(plain.total).toBe('12');
  });

  it('acumula puntos por lo que compra el cliente y los canjea en otra venta', async () => {
    await post('products/import', {
      warehouseId: warehouse,
      rows: [row('PTS', { price: '10.00', initialStock: '30' })],
    }).expect(201);
    const variant = await prisma.productVariant.findFirstOrThrow({
      where: { organizationId: org, sku: 'PTS' },
    });
    const customer = (
      await post('customers', { name: 'Cliente Puntos', consent: true }).expect(
        201,
      )
    ).body as Body;
    const { session, cash } = await till();
    const buy = async (quantity: string, extra: Body = {}) => {
      const sale = (
        await post('sales', {
          warehouseId: warehouse,
          cashSessionId: session,
          customerId: customer.id,
          lines: [{ variantId: variant.id, quantity }],
        }).expect(201)
      ).body as Body;
      return post(`sales/${sale.id}/confirm`, {
        payments: [{ methodId: cash, amount: extra.cash ?? '100.00' }],
        ...(extra.rewards ? { rewards: extra.rewards } : {}),
      });
    };
    const profile = async () =>
      (await get(`customers/${customer.id}/profile`).expect(200)).body as Body;

    // Apagado: no hay puntos.
    await buy('2').then((r) => expect(r.status).toBe(201)); // 20.00
    expect((await profile()).rewards.balance).toBe('0');
    await patch('settings', { loyaltyRate: '5' }).expect(200);
    // 5 % de 20.00 ya comprado = 1.00.
    let current = await profile();
    expect(current).toMatchObject({ visits: 1, spent: '20' });
    expect(current.rewards.balance).toBe('1');
    expect(current.topProducts[0]).toMatchObject({ quantity: '2' });

    // No se puede usar más de lo que hay, ni sin cliente, ni como método de pago común.
    expect((await buy('1', { rewards: '1.50' })).status).toBe(409);
    const method = await prisma.paymentMethod.findFirst({
      where: { organizationId: org, code: 'REWARDS' },
    });
    expect(method).toBeNull();
    // Usa 1.00 en una venta de 10.00: paga 9.00 en efectivo.
    const used = await buy('1', { rewards: '1.00', cash: '9.00' });
    expect(used.status).toBe(201);
    expect(used.body.payments).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ methodName: 'Puntos', amount: '1' }),
      ]),
    );
    // Tenía 1.00; gastó 1.00 y la compra de 10.00 suma 0.50 → quedan 0.50.
    current = await profile();
    expect(current.rewards).toMatchObject({ redeemed: '1', balance: '0.5' });
    const rewardsMethod = await prisma.paymentMethod.findFirstOrThrow({
      where: { organizationId: org, code: 'REWARDS' },
    });
    const sale = (
      await post('sales', {
        warehouseId: warehouse,
        cashSessionId: session,
        lines: [{ variantId: variant.id, quantity: '1' }],
      }).expect(201)
    ).body as Body;
    await post(`sales/${sale.id}/confirm`, {
      payments: [{ methodId: rewardsMethod.id, amount: '10.00' }],
    }).expect(400);

    // Niveles: gastar S/ 40 sube al cliente a Plata y toda su compra rinde 10 %.
    await patch('settings', {
      loyaltyTiers: [
        { name: 'Oro', minSpent: '100', rate: '15' },
        { name: 'Plata', minSpent: '40', rate: '10' },
      ],
    }).expect(200);
    await patch('settings', {
      loyaltyTiers: [
        { name: 'A', minSpent: '40', rate: '10' },
        { name: 'B', minSpent: '40', rate: '12' },
      ],
    }).expect(400); // mismo gasto mínimo
    current = await profile();
    expect(current.rewards).toMatchObject({ rate: '5', tier: null });
    expect(current.rewards.nextTier).toMatchObject({
      name: 'Plata',
      missing: '10',
    });
    expect((await buy('1')).status).toBe(201); // gasto neto: 40.00
    current = await profile();
    expect(current.rewards.tier).toMatchObject({ name: 'Plata', rate: '10' });
    expect(current.rewards.nextTier).toMatchObject({
      name: 'Oro',
      missing: '60',
    });
    // 10 % de 40.00 = 4.00, menos 1.00 ya usado.
    expect(current.rewards).toMatchObject({ earned: '4', balance: '3' });
  });

  it('aparta con adelanto, recibe otro abono y lo entrega cobrando solo el resto', async () => {
    await post('products/import', {
      warehouseId: warehouse,
      rows: [row('SEP', { price: '50.00', initialStock: '5' })],
    }).expect(201);
    const variant = await prisma.productVariant.findFirstOrThrow({
      where: { organizationId: org, sku: 'SEP' },
    });
    const customer = (
      await post('customers', {
        name: 'Cliente Separado',
        consent: true,
      }).expect(201)
    ).body as Body;
    const other = (
      await post('customers', { name: 'Otro Cliente', consent: true }).expect(
        201,
      )
    ).body as Body;
    const { session, cash } = await till();
    const cashInTill = async () =>
      (
        await prisma.cashMovement.aggregate({
          where: { cashSessionId: session },
          _sum: { amount: true },
        })
      )._sum.amount!.toString();
    const before = Number(await cashInTill());
    const lines = [{ variantId: variant.id, quantity: '2' }]; // 100.00
    const layaway = (
      await post('layaways', {
        warehouseId: warehouse,
        cashSessionId: session,
        customerId: customer.id,
        lines,
        deposit: { methodId: cash, amount: '120.00' },
      }).expect(400)
    ).body; // más que el total
    expect(layaway.message).toContain('supera');
    const created = (
      await post('layaways', {
        warehouseId: warehouse,
        cashSessionId: session,
        customerId: customer.id,
        lines,
        deposit: { methodId: cash, amount: '30.00' },
      }).expect(201)
    ).body as Body;
    expect(Number(await cashInTill())).toBe(before + 30);
    await post(`layaways/${created.id}/deposits`, {
      methodId: cash,
      amount: '20.00',
      cashSessionId: session,
    }).expect(201);
    await post(`layaways/${created.id}/deposits`, {
      methodId: cash,
      amount: '60.00',
      cashSessionId: session,
    }).expect(409); // solo faltan 50
    const open = (await get('layaways').expect(200)).body.items as Body[];
    expect(open).toEqual([
      expect.objectContaining({
        customerName: 'Cliente Separado',
        deposited: '50',
        balance: '50',
      }),
    ]);

    // Entrega a otro cliente: no. Al correcto: el adelanto cuenta como pago.
    const draft = async (customerId: string) =>
      (
        await post('sales', {
          warehouseId: warehouse,
          cashSessionId: session,
          customerId,
          lines,
        }).expect(201)
      ).body as Body;
    const wrong = await draft(other.id as string);
    await post(`sales/${wrong.id}/confirm`, {
      payments: [{ methodId: cash, amount: '50.00' }],
      layawayId: created.id,
    }).expect(400);
    const sale = await draft(customer.id as string);
    const delivered = await post(`sales/${sale.id}/confirm`, {
      payments: [{ methodId: cash, amount: '50.00' }],
      layawayId: created.id,
    }).expect(201);
    expect(delivered.body.payments).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ methodName: 'Adelanto', amount: '50' }),
      ]),
    );
    // Entraron 30 + 20 de adelantos y 50 de la entrega: 100 en total, sin doble cobro.
    expect(Number(await cashInTill())).toBe(before + 100);
    await post(`sales/${sale.id}/confirm`, {
      payments: [{ methodId: cash, amount: '50.00' }],
      layawayId: created.id,
    }).expect(409);
    expect((await get('layaways').expect(200)).body.items).toHaveLength(0);

    // Cancelar devuelve el adelanto y saca el dinero de la caja.
    const second = (
      await post('layaways', {
        warehouseId: warehouse,
        cashSessionId: session,
        customerId: customer.id,
        lines,
        deposit: { methodId: cash, amount: '40.00' },
      }).expect(201)
    ).body as Body;
    await post(`layaways/${second.id}/cancel`, {}).expect(400); // falta cómo devolver
    await post(`layaways/${second.id}/cancel`, {
      methodId: cash,
      cashSessionId: session,
    }).expect(201);
    expect(Number(await cashInTill())).toBe(before + 100);
    expect(
      (await get('layaways?status=CANCELLED').expect(200)).body.items,
    ).toHaveLength(1);
  });

  it('mantiene apagados los respaldos de la pantalla salvo que se activen', async () => {
    const status = (await get('backups').expect(200)).body as Body;
    expect(status).toEqual({ enabled: false, items: [] });
    await post('backups', {}).expect(403);
    await get('backups/file/../../.env').expect(404);
  });

  it('clasifica por antigüedad lo que deben los clientes, saldando primero lo más viejo', async () => {
    const variant = await prisma.productVariant.findFirstOrThrow({
      where: { organizationId: org, sku: 'PAN' },
    });
    const { session, cash } = await till();
    const customer = (
      await post('customers', { name: 'Don Pepe', consent: true }).expect(201)
    ).body as Body;
    const fiar = async (quantity: string) => {
      const sale = (
        await post('sales', {
          warehouseId: warehouse,
          cashSessionId: session,
          customerId: customer.id,
          lines: [{ variantId: variant.id, quantity }],
        }).expect(201)
      ).body as Body;
      await post(`sales/${sale.id}/confirm`, {
        credit: true,
        payments: [],
      }).expect(201);
      return sale.id as string;
    };
    const old = await fiar('3'); // 31.50 de hace 70 días
    await fiar('2'); // 21 de hoy
    await prisma.sale.update({
      where: { id: old },
      data: { confirmedAt: new Date(Date.now() - 70 * 86_400_000) },
    });
    await post(`customers/${customer.id}/payments`, {
      amount: '10.00',
      methodId: cash,
      cashSessionId: session,
    }).expect(201);
    const report = (await get('customers/receivables').expect(200))
      .body as Body;
    const row = (report.items as Body[]).find(
      (i) => i.customerId === customer.id,
    );
    // El abono de 10 salda primero lo viejo: quedan 21.50 a 61-90 días y 21 al día (unidad a 10.50).
    expect(row).toMatchObject({
      balance: '42.5',
      current: '21',
      d61: '21.5',
      d90: '0',
      oldestDays: 70,
    });
    expect(Number((report.totals as Body).balance)).toBeGreaterThanOrEqual(
      42.5,
    );
  });

  it('arma el estado de resultados del mes con merma, ranking y meta diaria', async () => {
    const variant = await prisma.productVariant.findFirstOrThrow({
      where: { organizationId: org, sku: 'PAN' },
    });
    const before = (await get('monthly-results?months=3').expect(200))
      .body as Body;
    const monthNow = (before.months as Body[]).at(-1)!;
    expect((before.months as Body[]).map((m) => m.month)).toHaveLength(3);
    await post('inventory/adjustments', {
      warehouseId: warehouse,
      variantId: variant.id,
      delta: '-2',
      reason: 'Merma: rotura',
    }).expect(201);
    await patch('settings', { dailyGoal: '500.00' }).expect(200);
    await patch('settings', { dailyGoal: '0' }).expect(400);
    const after = (await get('monthly-results?months=3').expect(200))
      .body as Body;
    const row = (after.months as Body[]).at(-1)!;
    // Dos panes perdidos salen de la utilidad neta, al costo del inventario.
    const lost = Number(row.shrinkage) - Number(monthNow.shrinkage);
    expect(lost).toBeGreaterThan(0);
    expect(Number(monthNow.netProfit) - Number(row.netProfit)).toBeCloseTo(
      lost,
      2,
    );
    expect(
      (after.shrinkageReasons as Body[]).find(
        (r) => r.reason === 'Merma: rotura',
      ),
    ).toBeDefined();
    expect((after.goal as Body).daily).toBe('500');
    expect(Array.isArray(after.staff)).toBe(true);
    expect(Array.isArray(after.shifts)).toBe(true);
    await patch('settings', { dailyGoal: null }).expect(200);
  });

  it('cobra al cliente mayorista su precio y su descuento fijo, también al confirmar', async () => {
    const variant = await prisma.productVariant.findFirstOrThrow({
      where: { organizationId: org, sku: 'PAN' },
    });
    await prisma.productVariant.update({
      where: { id: variant.id },
      data: { wholesalePrice: '8.00', wholesaleMinQty: '100' },
    });
    const { session } = await till();
    const vip = (
      await post('customers', {
        name: 'Tienda vecina',
        consent: true,
        discountRate: '10',
        wholesale: true,
      }).expect(201)
    ).body as Body;
    const draft = async (customerId?: string) =>
      (
        await post('sales', {
          warehouseId: warehouse,
          cashSessionId: session,
          customerId,
          lines: [{ variantId: variant.id, quantity: '2' }],
        }).expect(201)
      ).body as Body;
    const normal = await draft();
    const special = await draft(vip.id as string);
    const price = (sale: Body) => (sale.lines as Body[])[0]!;
    expect(Number(price(normal).price)).toBe(Number(variant.price));
    expect(price(special)).toMatchObject({ price: '8', discountRate: '10' });
    expect(Number(special.total)).toBeLessThan(Number(normal.total));
    // Al confirmar se vuelve a calcular con los mismos beneficios: no hay cambio de total.
    await post(`sales/${special.id}/confirm`, {
      credit: true,
      payments: [],
    }).expect(201);
    expect(
      (
        await prisma.sale.findUniqueOrThrow({
          where: { id: special.id as string },
        })
      ).total.toString(),
    ).toBe(String(special.total));
    await prisma.productVariant.update({
      where: { id: variant.id },
      data: { wholesalePrice: null, wholesaleMinQty: null },
    });
  });

  it('no vende a otro cliente lo que está apartado', async () => {
    const variant = await prisma.productVariant.findFirstOrThrow({
      where: { organizationId: org, sku: 'PAN' },
    });
    const balance = await prisma.inventoryBalance.findFirstOrThrow({
      where: {
        organizationId: org,
        warehouseId: warehouse,
        variantId: variant.id,
      },
    });
    const { session, cash } = await till();
    const customer = (
      await post('customers', { name: 'Reserva', consent: true }).expect(201)
    ).body as Body;
    const apart = (
      await post('layaways', {
        warehouseId: warehouse,
        cashSessionId: session,
        customerId: customer.id,
        lines: [
          { variantId: variant.id, quantity: balance.quantity.toString() },
        ],
      }).expect(201)
    ).body as Body;
    const other = (
      await post('sales', {
        warehouseId: warehouse,
        cashSessionId: session,
        lines: [{ variantId: variant.id, quantity: '1' }],
      }).expect(201)
    ).body as Body;
    await post(`sales/${other.id}/confirm`, {
      payments: [{ methodId: cash, amount: String(other.total) }],
    }).expect(409);
    await post(`layaways/${apart.id}/cancel`, {}).expect(201);
    await post(`sales/${other.id}/confirm`, {
      payments: [{ methodId: cash, amount: String(other.total) }],
    }).expect(201);
  });

  it('registra un pedido a domicilio, lo marca en camino y reserva su stock', async () => {
    const variant = await prisma.productVariant.findFirstOrThrow({
      where: { organizationId: org, sku: 'PAN' },
    });
    const { session } = await till();
    const customer = (
      await post('customers', {
        name: 'Cliente delivery',
        consent: true,
      }).expect(201)
    ).body as Body;
    const order = (
      await post('layaways', {
        warehouseId: warehouse,
        cashSessionId: session,
        customerId: customer.id,
        delivery: { address: 'Av. Los Olivos 123, Lima' },
        lines: [{ variantId: variant.id, quantity: '1' }],
      }).expect(201)
    ).body as Body;
    expect(order).toMatchObject({ delivery: true, onTheWayAt: null });
    await post(`layaways/${order.id}/dispatch`, {}).expect(201);
    const listed = (await get('layaways').expect(200)).body.items as Body[];
    const mine = listed.find((l) => l.id === order.id)!;
    expect(mine).toMatchObject({
      delivery: true,
      address: 'Av. Los Olivos 123, Lima',
    });
    expect(mine.onTheWayAt).not.toBeNull();
    // Un separado común no es un pedido a domicilio.
    const plain = (
      await post('layaways', {
        warehouseId: warehouse,
        cashSessionId: session,
        customerId: customer.id,
        lines: [{ variantId: variant.id, quantity: '1' }],
      }).expect(201)
    ).body as Body;
    await post(`layaways/${plain.id}/dispatch`, {}).expect(409);
    await post(`layaways/${order.id}/cancel`, {}).expect(201);
    await post(`layaways/${plain.id}/cancel`, {}).expect(201);
  });

  it('da a cada cliente los beneficios de su grupo', async () => {
    const variant = await prisma.productVariant.findFirstOrThrow({
      where: { organizationId: org, sku: 'PAN' },
    });
    const { session } = await till();
    const group = (
      await post('customer-groups', {
        name: 'Empleados',
        discountRate: '20',
      }).expect(201)
    ).body as Body;
    await post('customer-groups', { name: 'Empleados' }).expect(409);
    const member = (
      await post('customers', {
        name: 'Empleado Juan',
        consent: true,
        groupId: group.id,
      }).expect(201)
    ).body as Body;
    await post('customers', {
      name: 'Con grupo inexistente',
      consent: true,
      groupId: randomUUID(),
    }).expect(404);
    const sale = (
      await post('sales', {
        warehouseId: warehouse,
        cashSessionId: session,
        customerId: member.id,
        lines: [{ variantId: variant.id, quantity: '1' }],
      }).expect(201)
    ).body as Body;
    expect((sale.lines as Body[])[0]).toMatchObject({ discountRate: '20' });
    expect(
      ((await get('customer-groups').expect(200)).body.items as Body[]).map(
        (g) => g.name,
      ),
    ).toContain('Empleados');
  });

  it('comparte un catálogo público solo cuando la tienda lo activa y sin datos internos', async () => {
    await request(server).get('/api/v1/public/catalog/mi-tienda').expect(404);
    await patch('settings', { catalogSlug: 'Mi Tienda' }).expect(400);
    await patch('settings', { catalogSlug: 'mi-tienda' }).expect(200);
    const response = await request(server)
      .get('/api/v1/public/catalog/mi-tienda')
      .expect(200); // sin sesión
    const body = response.body as Body;
    expect(body.name).toBeDefined();
    const items = body.items as Body[];
    expect(items.length).toBeGreaterThan(0);
    for (const item of items) {
      expect(Object.keys(item).sort()).toEqual(
        [
          'category',
          'description',
          'id',
          'imageVersion',
          'inStock',
          'name',
          'price',
        ].sort(),
      );
    }
    expect(JSON.stringify(body)).not.toMatch(/"cost"|"sku"|"quantity"/);
    await request(server)
      .get(`/api/v1/public/catalog/mi-tienda/image/${randomUUID()}`)
      .expect(404);
    await patch('settings', { catalogSlug: null }).expect(200);
    await request(server).get('/api/v1/public/catalog/mi-tienda').expect(404);
  });

  it('avisa lo que necesita atención: deudas viejas y cajas que quedaron abiertas', async () => {
    await prisma.cashSession.updateMany({
      where: { organizationId: org, closedAt: null },
      data: { createdAt: new Date(Date.now() - 2 * 86_400_000) },
    });
    const items = (await get('notifications').expect(200)).body.items as Body[];
    const kinds = items.map((i) => i.kind);
    expect(kinds).toEqual(
      expect.arrayContaining(['OVERDUE_DEBT', 'OPEN_CASH']),
    );
    expect(items.every((i) => Number(i.count) > 0)).toBe(true);
    // Un producto que se vende bajo su costo se avisa a quien gestiona.
    const variant = await prisma.productVariant.findFirstOrThrow({
      where: { organizationId: org, sku: 'PAN' },
    });
    await prisma.productVariant.update({
      where: { id: variant.id },
      data: { price: '0.10', cost: '5.00' },
    });
    const alerts = (await get('notifications').expect(200)).body
      .items as Body[];
    expect(alerts.map((i) => i.kind)).toContain('BELOW_COST');
    await prisma.productVariant.update({
      where: { id: variant.id },
      data: { price: variant.price, cost: variant.cost },
    });
  });

  it('importa clientes sin duplicar los que ya existen y exige la autorización', async () => {
    const rows = [
      { name: 'Doña Rosa', phone: '999111222', creditLimit: '50.00' },
      { name: 'Don Luis' },
      { name: 'doña rosa' }, // repetida en el mismo archivo
    ];
    await post('customers/import', { rows }).expect(400); // falta consent
    const first = (
      await post('customers/import', { consent: true, rows }).expect(201)
    ).body as Body;
    expect(first).toEqual({ created: 2, skipped: 1 });
    const again = (
      await post('customers/import', { consent: true, rows }).expect(201)
    ).body as Body;
    expect(again).toEqual({ created: 0, skipped: 3 });
  });

  it('genera códigos de barras propios válidos solo para lo que no tiene', async () => {
    const before = await prisma.productVariant.count({
      where: { organizationId: org, barcode: null, archivedAt: null },
    });
    const result = (await post('products/barcodes', {}).expect(201))
      .body as Body;
    expect(result.assigned).toBe(Math.min(before, 200));
    const codes = (
      await prisma.productVariant.findMany({
        where: { organizationId: org, barcode: { startsWith: '20' } },
        select: { barcode: true },
      })
    ).map((v) => v.barcode!);
    expect(codes.length).toBeGreaterThan(0);
    for (const code of codes) {
      expect(code).toMatch(/^\d{13}$/);
      expect(code.slice(12)).toBe(ean13Check(code.slice(0, 12)));
    }
    expect(new Set(codes).size).toBe(codes.length);
    const again = (await post('products/barcodes', {}).expect(201))
      .body as Body;
    expect(again.assigned).toBe(0);
  });
});
