import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { config } from 'dotenv';
import { randomUUID } from 'node:crypto';
import { Server } from 'node:http';
import { resolve } from 'node:path';
import request from 'supertest';
import { localClock } from '../../src/common/domain/time';
import { AppModule } from '../../src/app.module';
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

describe('Variantes, códigos de barras, clientes y consulta de ventas', () => {
  let app: INestApplication;
  let server: Server;
  let orgA: string;
  let orgB: string;
  let owner: string;
  let otherOwner: string;
  let cashier: string;
  let otherCashier: string;
  let warehouse: string;
  let register: string;
  let cashMethod: string;
  let session: string;
  let unit: string;
  let product: string;
  let variantM: string;
  let variantL: string;
  const userIds: string[] = [];
  const organizationIds: string[] = [];
  const suffix = randomUUID();
  const password = 'integration-commerce-only-2026';
  const prisma = new PrismaService(
    new ConfigService<Environment, true>({ DATABASE_URL: databaseUrl }),
  );
  const key = () => `key-${randomUUID()}`;
  const path = (resource: string, organization = orgA) =>
    `/api/v1/organizations/${organization}/${resource}`;
  const get = (resource: string, token = owner, organization = orgA) =>
    request(server)
      .get(path(resource, organization))
      .auth(token, { type: 'bearer' });
  const post = (
    resource: string,
    body: Body,
    token = owner,
    idempotencyKey?: string,
    organization = orgA,
  ) => {
    const call = request(server)
      .post(path(resource, organization))
      .auth(token, { type: 'bearer' });
    if (idempotencyKey) call.set('Idempotency-Key', idempotencyKey);
    return call.send(body);
  };
  const patch = (resource: string, body: Body, token = owner) =>
    request(server)
      .patch(path(resource))
      .auth(token, { type: 'bearer' })
      .send(body);
  const created = async (
    resource: string,
    body: Body,
    token = owner,
    idempotencyKey?: string,
  ): Promise<Body> =>
    (await post(resource, body, token, idempotencyKey).expect(201))
      .body as Body;
  const sell = async (
    variantId: string,
    quantity: string,
    token = cashier,
    customerId?: string,
    methodId = cashMethod,
    amount = '1000.00',
  ) => {
    const draft = await created(
      'sales',
      {
        warehouseId: warehouse,
        cashSessionId: session,
        customerId,
        lines: [{ variantId, quantity }],
      },
      token,
    );
    return (
      await post(
        `sales/${draft.id}/confirm`,
        { payments: [{ methodId, amount }] },
        token,
        key(),
      ).expect(201)
    ).body as Body;
  };

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService)
      .useValue(prisma)
      .compile();
    app = module.createNestApplication({ logger: false });
    configureApp(app);
    await app.init();
    server = app.getHttpServer() as Server;
    const auth = app.get(AuthService);
    for (const label of ['a', 'b']) {
      const email = `commerce-${label}-${suffix}@example.com`;
      const result = await auth.register(
        {
          email,
          password,
          name: 'Propietario',
          organizationName: `Comercio ${label}`,
          branchName: 'Principal',
          currency: 'PEN',
          locale: 'es-PE',
          timeZone: 'America/Lima',
        },
        randomUUID(),
      );
      const user = await prisma.user.findUniqueOrThrow({
        where: { email },
        include: { memberships: true },
      });
      userIds.push(user.id);
      organizationIds.push(user.memberships[0]!.organizationId);
      if (label === 'a') {
        owner = result.accessToken;
        orgA = user.memberships[0]!.organizationId;
      } else {
        otherOwner = result.accessToken;
        orgB = user.memberships[0]!.organizationId;
      }
    }
    const passwordHash = await app.get(PasswordService).hash(password);
    for (const name of ['cashier', 'other']) {
      const user = await prisma.user.create({
        data: {
          email: `commerce-${name}-${suffix}@example.com`,
          name,
          passwordHash,
        },
      });
      userIds.push(user.id);
      await prisma.membership.create({
        data: {
          organizationId: orgA,
          userId: user.id,
          role: 'CASHIER',
          allBranches: true,
        },
      });
      const login = await auth.login(
        { email: user.email, password },
        randomUUID(),
      );
      if (name === 'cashier') cashier = login.accessToken;
      else otherCashier = login.accessToken;
    }
    warehouse = (
      await prisma.warehouse.findFirstOrThrow({
        where: { organizationId: orgA },
      })
    ).id;
    register = (
      await prisma.cashRegister.findFirstOrThrow({
        where: { organizationId: orgA },
      })
    ).id;
    cashMethod = (
      await prisma.paymentMethod.findFirstOrThrow({
        where: { organizationId: orgA, code: 'CASH' },
      })
    ).id;
    await patch('settings', { taxRate: '18', taxIncluded: false }).expect(200);
    unit = (await created('units', { code: 'UND', name: 'Unidad' }))
      .id as string;
    product = (
      await created('products', {
        name: 'Polo básico',
        sku: 'POLO',
        barcode: '7750000000000',
        unitId: unit,
        cost: '10.00',
        price: '25.00',
        lowStockThreshold: '1',
      })
    ).id as string;
    session = (
      await created(
        'cash-sessions',
        { cashRegisterId: register, opening: '0.00' },
        cashier,
        key(),
      )
    ).id as string;
  });

  afterAll(async () => {
    try {
      await cleanupTestData(prisma, organizationIds, userIds);
    } finally {
      if (app) await app.close();
      await prisma.$disconnect();
    }
  });

  it('crea variantes con SKU, código y precio propios, únicos por organización', async () => {
    const m = await created(`products/${product}/variants`, {
      name: 'Talla M',
      sku: 'polo-m',
      barcode: '7750000000001',
      price: '30.00',
      cost: '12.00',
    });
    variantM = m.id as string;
    expect(m).toMatchObject({ sku: 'POLO-M', isDefault: false, price: '30' });
    variantL = (
      await created(`products/${product}/variants`, {
        name: 'Talla L',
        sku: 'POLO-L',
        price: '32.00',
        cost: '13.00',
      })
    ).id as string;
    await post(`products/${product}/variants`, {
      name: 'Duplicada',
      sku: 'POLO-M',
      price: '1.00',
      cost: '1.00',
    }).expect(409);
    await post(`products/${product}/variants`, {
      name: 'Código repetido',
      sku: 'POLO-X',
      barcode: '7750000000001',
      price: '1.00',
      cost: '1.00',
    }).expect(409);
    await post(
      `products/${product}/variants`,
      {
        name: 'Otra tienda',
        sku: 'POLO-M',
        price: '1.00',
        cost: '1.00',
      },
      otherOwner,
      undefined,
      orgB,
    ).expect(404); // el producto es de otra organización
    expect(
      await prisma.productVariant.count({
        where: { productId: product, isDefault: true },
      }),
    ).toBe(1);
    await post(
      `products/${product}/variants`,
      {
        name: 'Costos',
        sku: 'POLO-C',
        price: '1.00',
        cost: '1.00',
      },
      cashier,
    ).expect(403);
  });

  it('busca por nombre, SKU o código de barras y oculta costos a cajeros', async () => {
    const byBarcode = await get('variants?q=7750000000001').expect(200);
    expect((byBarcode.body.items as Body[]).map((v) => v.sku)).toEqual([
      'POLO-M',
    ]);
    const byName = await get('variants?q=polo').expect(200);
    expect(byName.body.items).toHaveLength(3);
    const products = await get('products?q=7750000000000').expect(200);
    expect(products.body.items).toHaveLength(1);
    const asCashier = await get('variants?q=POLO-M', cashier).expect(200);
    expect((asCashier.body.items as Body[])[0]).not.toHaveProperty('cost');
    await get('variants?q=POLO', otherOwner, orgB)
      .expect(200)
      .expect((r) => {
        expect(r.body.items).toEqual([]);
      });
  });

  it('vende una variante con su propio precio y conserva el histórico', async () => {
    await post(
      'inventory/adjustments',
      {
        warehouseId: warehouse,
        variantId: variantM,
        delta: '5',
        unitCost: '12.00',
        reason: 'Ingreso inicial',
      },
      owner,
      key(),
    ).expect(201);
    const sale = await sell(variantM, '2');
    const line = (sale.lines as Body[])[0]!;
    expect(line).toMatchObject({
      sku: 'POLO-M',
      name: 'Polo básico - Talla M',
      price: '30',
      total: '70.8',
    });
    await patch(`products/${product}/variants/${variantM}`, {
      price: '99.00',
    }).expect(200);
    await patch(`products/${product}`, { name: 'Polo renombrado' }).expect(200);
    const saved = (await get(`sales/${sale.id}`).expect(200)).body as Body;
    expect((saved.lines as Body[])[0]).toMatchObject({
      price: '30',
      name: 'Polo básico - Talla M',
      total: '70.8',
    });
    const receipt = await get(`sales/${sale.id}/receipt?format=html`).expect(
      200,
    );
    expect(receipt.text).toContain('Polo básico - Talla M');
    expect(receipt.text).not.toContain('renombrado');
  });

  it('incluye las existencias del almacén en la búsqueda y no cruza organizaciones', async () => {
    const found = (
      await get(`variants?q=POLO-M&warehouseId=${warehouse}`, cashier).expect(
        200,
      )
    ).body as Body;
    const balance = await prisma.inventoryBalance.findFirstOrThrow({
      where: { organizationId: orgA, variantId: variantM },
    });
    expect((found.items as Body[])[0]).toMatchObject({
      stock: balance.quantity.toString(),
    });
    const plain = (await get('variants?q=POLO-M').expect(200)).body as Body;
    expect((plain.items as Body[])[0]).not.toHaveProperty('stock');
    await get(`variants?warehouseId=${warehouse}`, otherOwner, orgB).expect(
      404,
    );
  });

  it('no confirma si el total cambió desde que se mostró y no deja efectos', async () => {
    const draft = await created(
      'sales',
      {
        warehouseId: warehouse,
        cashSessionId: session,
        lines: [{ variantId: variantM, quantity: '1' }],
      },
      cashier,
    );
    const stock = async () =>
      (
        await prisma.inventoryBalance.findFirstOrThrow({
          where: { organizationId: orgA, variantId: variantM },
        })
      ).quantity.toString();
    const before = await stock();
    const confirm = (expectedTotal: unknown) =>
      post(
        `sales/${draft.id}/confirm`,
        {
          payments: [{ methodId: cashMethod, amount: '1000.00' }],
          expectedTotal,
        },
        cashier,
        key(),
      );
    await patch(`products/${product}/variants/${variantM}`, {
      price: '101.00',
    }).expect(200);
    const rejected = await confirm(draft.total).expect(409);
    expect(rejected.body).toMatchObject({ code: 'SALE_TOTAL_CHANGED' });
    expect(await stock()).toBe(before);
    const saved = (await get(`sales/${draft.id}`).expect(200)).body as Body;
    expect(saved).toMatchObject({ status: 'DRAFT', payments: [] });
    // 101.00 + 18 % de impuesto agregado
    await confirm('119.18').expect(201);
  });

  it('registra clientes con consentimiento y los asocia a ventas', async () => {
    await post('customers', {
      name: 'Ana Pérez',
      email: 'ana@example.com',
    }).expect(400);
    await post('customers', { name: 'Ana Pérez', consent: false }).expect(400);
    const customer = await created(
      'customers',
      {
        name: 'Ana Pérez',
        email: 'ana@example.com',
        consent: true,
      },
      cashier,
    );
    expect(customer.consentAt).toBeTruthy();
    const updated = await patch(
      `customers/${customer.id}`,
      { phone: '999111222' },
      cashier,
    ).expect(200);
    expect(updated.body.phone).toBe('999111222');
    await get('customers', otherOwner, orgB)
      .expect(200)
      .expect((r) => {
        expect(r.body.items).toEqual([]);
      });
    await patch(
      `customers/${customer.id}`,
      { name: 'Intruso' },
      otherOwner,
    ).expect(404);
    await post(
      'sales',
      {
        warehouseId: warehouse,
        cashSessionId: session,
        customerId: randomUUID(),
        lines: [{ variantId: variantL, quantity: '1' }],
      },
      cashier,
    ).expect(404);

    await post(
      'inventory/adjustments',
      {
        warehouseId: warehouse,
        variantId: variantL,
        delta: '4',
        unitCost: '13.00',
        reason: 'Ingreso inicial',
      },
      owner,
      key(),
    ).expect(201);
    const withCustomer = await sell(
      variantL,
      '1',
      cashier,
      customer.id as string,
    );
    await post(
      'sales',
      {
        warehouseId: warehouse,
        cashSessionId: session,
        lines: [{ variantId: variantL, quantity: '1' }],
      },
      otherCashier,
    ).expect(403); // caja de otro cajero
    const filtered = await get(`sales?customerId=${customer.id}`).expect(200);
    expect((filtered.body.items as Body[]).map((s) => s.id)).toEqual([
      withCustomer.id,
    ]);
    await patch(`customers/${customer.id}`, { archived: true }).expect(200);
    await post(
      'sales',
      {
        warehouseId: warehouse,
        cashSessionId: session,
        customerId: customer.id,
        lines: [{ variantId: variantL, quantity: '1' }],
      },
      cashier,
    ).expect(404); // archivado
    expect((await get('customers').expect(200)).body.items).toEqual([]);
  });

  it('consulta ventas por folio, fecha, cajero y limita al cajero a las suyas', async () => {
    const all = (await get('sales').expect(200)).body.items as Body[];
    expect(all.length).toBeGreaterThanOrEqual(2);
    const folio = all[0]!.folio as string;
    const byFolio = await get(`sales?q=${folio}`).expect(200);
    expect(byFolio.body.items).toHaveLength(1);
    const day = new Date();
    const from = new Date(day.getTime() - 3600_000).toISOString();
    const to = new Date(day.getTime() + 3600_000).toISOString();
    expect(
      (
        await get(
          `sales?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
        ).expect(200)
      ).body.items,
    ).toHaveLength(all.length);
    const past = new Date(day.getTime() - 86400_000 * 3).toISOString();
    const earlier = new Date(day.getTime() - 86400_000 * 2).toISOString();
    expect(
      (
        await get(
          `sales?from=${encodeURIComponent(past)}&to=${encodeURIComponent(earlier)}`,
        ).expect(200)
      ).body.items,
    ).toEqual([]);
    await get(
      `sales?from=${encodeURIComponent(to)}&to=${encodeURIComponent(from)}`,
    ).expect(400);
    const cashierUser = (
      await prisma.user.findFirstOrThrow({
        where: { email: `commerce-cashier-${suffix}@example.com` },
      })
    ).id;
    const mine = await get(`sales?actorId=${cashierUser}`).expect(200);
    expect(mine.body.items).toHaveLength(all.length);
    const asOther = await get('sales', otherCashier).expect(200);
    expect(asOther.body.items).toEqual([]); // un cajero no ve ventas ajenas
    await get(`sales/${all[0]!.id}`, otherCashier).expect(403);
  });

  it('configura métodos de pago y rechaza los archivados', async () => {
    const qr = await created('payment-methods', {
      name: 'Billetera QR',
      code: 'qr',
      isCash: false,
    });
    expect(qr.code).toBe('QR');
    // El listado está paginado: cada página trae solo `limit` filas y no se repiten.
    const one = await get('payment-methods?limit=1').expect(200);
    expect(one.body.items).toHaveLength(1);
    expect(one.body).toMatchObject({ page: 1, limit: 1 });
    const two = await get('payment-methods?limit=1&page=2').expect(200);
    expect(two.body.items).toHaveLength(1);
    expect(two.body.items[0].id).not.toBe(one.body.items[0].id);
    await post('payment-methods', {
      name: 'Otra',
      code: 'QR',
      isCash: false,
    }).expect(409);
    await post(
      'payment-methods',
      { name: 'Hack', code: 'HACK', isCash: true },
      cashier,
    ).expect(403);
    await post(
      'inventory/adjustments',
      {
        warehouseId: warehouse,
        variantId: variantL,
        delta: '2',
        unitCost: '13.00',
        reason: 'Reposición',
      },
      owner,
      key(),
    ).expect(201);
    const paid = await sell(
      variantL,
      '1',
      cashier,
      undefined,
      qr.id as string,
      '37.76',
    );
    expect(paid.change).toBe('0');
    await patch(`payment-methods/${qr.id}`, { archived: true }).expect(200);
    const draft = await created(
      'sales',
      {
        warehouseId: warehouse,
        cashSessionId: session,
        lines: [{ variantId: variantL, quantity: '1' }],
      },
      cashier,
    );
    await post(
      `sales/${draft.id}/confirm`,
      { payments: [{ methodId: qr.id, amount: '37.76' }] },
      cashier,
      key(),
    ).expect(404);
    await post(
      `sales/${draft.id}/confirm`,
      {
        payments: [
          { methodId: qr.id, amount: '37.76' },
          { methodId: qr.id, amount: '1.00' },
        ],
      },
      cashier,
      key(),
    ).expect(400); // método duplicado
    await post(
      `sales/${draft.id}/cancel`,
      { reason: 'Cliente desistió' },
      cashier,
      key(),
    ).expect(201);
    expect(
      (
        await prisma.sale.findUniqueOrThrow({
          where: { id: draft.id as string },
        })
      ).status,
    ).toBe('CANCELLED');
  });

  it('cobra el impuesto propio de cada producto y el general si no tiene uno', async () => {
    const make = async (name: string, sku: string, taxRate?: string | null) => {
      const result = await created('products', {
        name,
        sku,
        unitId: unit,
        cost: '5.00',
        price: '20.00',
        ...(taxRate === undefined ? {} : { taxRate }),
      });
      await post(
        'inventory/adjustments',
        {
          warehouseId: warehouse,
          variantId: result.variantId,
          delta: '5',
          unitCost: '5.00',
          reason: 'Ingreso inicial',
        },
        owner,
        key(),
      ).expect(201);
      return result;
    };
    const exempt = await make('Pan exento', 'PAN-EX', '0');
    const reduced = await make('Libro reducido', 'LIBRO-10', '10');
    const general = await make('Juguete general', 'JUG-GEN');
    expect(exempt.taxRate).toBe('0.0000');
    expect(general.taxRate).toBeNull();
    await post('products', {
      name: 'Imposible',
      sku: 'IMP-101',
      unitId: unit,
      cost: '1.00',
      price: '2.00',
      taxRate: '101',
    }).expect(400);

    const draft = await created(
      'sales',
      {
        warehouseId: warehouse,
        cashSessionId: session,
        lines: [exempt, reduced, general].map((p) => ({
          variantId: p.variantId,
          quantity: '1',
        })),
      },
      cashier,
    );
    const byName = (lines: Body[], sku: string) =>
      lines.find((l) => l.sku === sku)!;
    const lines = draft.lines as Body[];
    expect(byName(lines, 'PAN-EX')).toMatchObject({ tax: '0', total: '20' });
    expect(byName(lines, 'LIBRO-10')).toMatchObject({ tax: '2', total: '22' });
    expect(byName(lines, 'JUG-GEN')).toMatchObject({
      tax: '3.6',
      total: '23.6',
    });
    expect(draft).toMatchObject({ tax: '5.6', total: '65.6' });

    // Al confirmar se recalcula con la misma regla y cada línea guarda su tasa.
    const sale = (
      await post(
        `sales/${draft.id as string}/confirm`,
        { payments: [{ methodId: cashMethod, amount: '100.00' }] },
        cashier,
        key(),
      ).expect(201)
    ).body as Body;
    expect(sale).toMatchObject({ tax: '5.6', total: '65.6' });
    const saved = await prisma.saleLine.findMany({
      where: { saleId: sale.id as string },
      orderBy: { sku: 'asc' },
    });
    expect(saved.map((l) => [l.sku, l.taxRate.toString()])).toEqual([
      ['JUG-GEN', '18'],
      ['LIBRO-10', '10'],
      ['PAN-EX', '0'],
    ]);

    // El recibo imprimible desglosa el impuesto por tasa.
    const html = await get(
      `sales/${sale.id as string}/receipt?format=html`,
      cashier,
    ).expect(200);
    expect(html.text).toContain('Impuestos (varias tasas, agregados): 5.60');
    expect(html.text).toContain('18%: 3.60 · 10%: 2.00 · 0%: 0.00');

    // El reporte de ventas separa el impuesto cobrado por tasa.
    const report = (await get('reports/sales').expect(200)).body as Body;
    const byRate = report.taxByRate as Array<{ rate: string; tax: string }>;
    expect(byRate.map((r) => r.rate)).toEqual(['18', '10', '0']);
    expect(byRate.find((r) => r.rate === '10')).toMatchObject({ tax: '2' });
    expect(byRate.find((r) => r.rate === '0')).toMatchObject({ tax: '0' });

    // Quitar el impuesto propio devuelve el producto a la tasa general.
    const back = (
      await patch(`products/${exempt.id as string}`, { taxRate: null }).expect(
        200,
      )
    ).body as Body;
    expect(back.taxRate).toBeNull();
  });

  it('aplica un descuento de monto fijo sobre toda la venta, repartido entre las líneas', async () => {
    const make = async (
      name: string,
      sku: string,
      price: string,
      taxRate: string,
    ) => {
      const result = await created('products', {
        name,
        sku,
        unitId: unit,
        cost: '1.00',
        price,
        taxRate,
      });
      await post(
        'inventory/adjustments',
        {
          warehouseId: warehouse,
          variantId: result.variantId,
          delta: '5',
          unitCost: '1.00',
          reason: 'Ingreso inicial',
        },
        owner,
        key(),
      ).expect(201);
      return result.variantId as string;
    };
    const a = await make('Mesa', 'MESA', '30.00', '0');
    const b = await make('Lámpara', 'LAMP', '10.00', '10');
    const body = (totalDiscount: string) => ({
      warehouseId: warehouse,
      cashSessionId: session,
      totalDiscount,
      lines: [
        { variantId: a, quantity: '1' },
        { variantId: b, quantity: '1' },
      ],
    });
    await post('sales', body('41.00'), owner).expect(400); // más que la venta
    await post('sales', body('8.00'), cashier).expect(403); // 20 % sin permiso de descuento

    const draft = await created('sales', body('8.00'), owner);
    const lines = draft.lines as Body[];
    // Se reparte 6 y 2 en proporción a 30 y 10.
    expect(lines.find((l) => l.sku === 'MESA')).toMatchObject({
      discount: '6',
      tax: '0',
      total: '24',
    });
    expect(lines.find((l) => l.sku === 'LAMP')).toMatchObject({
      discount: '2',
      tax: '0.8',
      total: '8.8',
    });
    expect(draft).toMatchObject({ discount: '8', tax: '0.8', total: '32.8' });

    const confirmed = (
      await post(
        `sales/${draft.id as string}/confirm`,
        { payments: [{ methodId: cashMethod, amount: '40.00' }] },
        owner,
        key(),
      ).expect(201)
    ).body as Body;
    expect(confirmed).toMatchObject({ discount: '8', total: '32.8' });
    const saved = await prisma.saleLine.findMany({
      where: { saleId: draft.id as string },
      orderBy: { sku: 'asc' },
    });
    expect(saved.map((l) => l.extraDiscount.toString())).toEqual(['2', '6']);

    // Una devolución total reintegra exactamente lo cobrado.
    const lamp = saved.find((l) => l.sku === 'LAMP')!;
    const back = await post(
      `sales/${draft.id as string}/returns`,
      {
        reason: 'Cambio de opinión',
        methodId: cashMethod,
        cashSessionId: session,
        lines: [{ lineId: lamp.id, quantity: '1', restock: true }],
      },
      owner,
      key(),
    );
    expect(back.status).toBe(201);
    expect(back.body).toMatchObject({ total: '8.8' });
  });

  it('entrega los datos de un cliente y los borra sin perder el historial contable', async () => {
    const product = await created('products', {
      name: 'Taza',
      sku: 'TAZA',
      unitId: unit,
      cost: '2.00',
      price: '10.00',
    });
    await post(
      'inventory/adjustments',
      {
        warehouseId: warehouse,
        variantId: product.variantId,
        delta: '5',
        unitCost: '2.00',
        reason: 'Ingreso inicial',
      },
      owner,
      key(),
    ).expect(201);
    const customer = await created('customers', {
      name: 'Marta Quispe',
      email: 'marta@example.com',
      phone: '987654321',
      consent: true,
      birthday: '1990-05-01',
      whatsappOptIn: true,
    });
    const id = customer.id as string;
    const sale = await sell(product.variantId as string, '1', cashier, id);

    // Entrega de datos: solo la gestión; incluye lo que se guarda de la persona.
    await get(`customers/${id}/data-export`, cashier).expect(403);
    const exported = (await get(`customers/${id}/data-export`).expect(200))
      .body as Body;
    expect(exported.customer).toMatchObject({
      name: 'Marta Quispe',
      email: 'marta@example.com',
      phone: '987654321',
    });
    expect((exported.sales as Body[])[0]).toMatchObject({ folio: sale.folio });

    // Con deuda no se borra; al saldarla sí.
    const draft = await created(
      'sales',
      {
        warehouseId: warehouse,
        cashSessionId: session,
        customerId: id,
        lines: [{ variantId: product.variantId, quantity: '1' }],
      },
      cashier,
    );
    await post(
      `sales/${draft.id as string}/confirm`,
      { payments: [], credit: true },
      cashier,
      key(),
    ).expect(201);
    await post(
      `customers/${id}/anonymize`,
      { reason: 'Lo pidió' },
      cashier,
    ).expect(403);
    await post(`customers/${id}/anonymize`, { reason: 'Lo pidió' }).expect(409);
    await post(
      `customers/${id}/payments`,
      { amount: '11.80', methodId: cashMethod, cashSessionId: session },
      owner,
      key(),
    ).expect(201);
    await post(`customers/${id}/anonymize`, { reason: 'ok' }).expect(400); // motivo muy corto
    await post(`customers/${id}/anonymize`, {
      reason: 'Lo pidió el cliente',
    }).expect(201);

    const row = await prisma.customer.findUniqueOrThrow({ where: { id } });
    expect(row).toMatchObject({
      name: 'Cliente anónimo',
      email: null,
      phone: null,
      birthday: null,
      whatsappOptIn: false,
    });
    expect(row.anonymizedAt).not.toBeNull();
    expect(row.archivedAt).not.toBeNull();
    // Las ventas siguen ahí, ligadas a la ficha anónima.
    expect(
      await prisma.sale.count({
        where: { customerId: id, status: 'CONFIRMED' },
      }),
    ).toBe(2);
    // La auditoría guarda el motivo, no los datos.
    const events = await prisma.auditEvent.findMany({
      where: { resourceId: id, action: 'customer.anonymized' },
    });
    expect(events).toHaveLength(1);
    expect(JSON.stringify(events[0]!.changes)).not.toContain('Marta');
    await post(`customers/${id}/anonymize`, { reason: 'Otra vez' }).expect(409);
    const again = (await get(`customers/${id}/data-export`).expect(200))
      .body as Body;
    expect(again.customer).toMatchObject({
      name: 'Cliente anónimo',
      phone: null,
    });
  });

  it('cobra la propina aparte del total, sin impuesto ni fiado', async () => {
    const product = await created('products', {
      name: 'Café',
      sku: 'CAFE',
      unitId: unit,
      cost: '2.00',
      price: '10.00',
    });
    await post(
      'inventory/adjustments',
      {
        warehouseId: warehouse,
        variantId: product.variantId,
        delta: '10',
        unitCost: '2.00',
        reason: 'Ingreso inicial',
      },
      owner,
      key(),
    ).expect(201);
    const customer = await created('customers', {
      name: 'Cliente Propina',
      consent: true,
    });
    const confirm = async (
      body: Body,
      customerId?: string,
    ): Promise<request.Response> => {
      const draft = await created(
        'sales',
        {
          warehouseId: warehouse,
          cashSessionId: session,
          customerId,
          lines: [{ variantId: product.variantId, quantity: '1' }],
        },
        cashier,
      );
      return post(`sales/${draft.id as string}/confirm`, body, cashier, key());
    };
    const pay = (amount: string) => ({
      payments: [{ methodId: cashMethod, amount }],
    });

    // Pago justo: total 11.80 (con impuesto) + propina 2 = 13.80.
    await confirm({ ...pay('13.00'), tip: '2.00' }).then((r) =>
      expect(r.status).toBe(400),
    );
    const paid = await confirm({ ...pay('13.80'), tip: '2.00' });
    expect(paid.status).toBe(201);
    expect(paid.body).toMatchObject({ total: '11.8', tip: '2', change: '0' });
    // Con vuelto: paga 20 → vuelto 6.20.
    const change = await confirm({ ...pay('20.00'), tip: '2.00' });
    expect(change.body).toMatchObject({
      total: '11.8',
      tip: '2',
      change: '6.2',
    });
    // La propina no se fía.
    await confirm(
      { payments: [], credit: true, tip: '2.00' },
      customer.id as string,
    ).then((r) => expect(r.status).toBe(400));
    const partial = await confirm(
      { ...pay('5.00'), credit: true, tip: '2.00' },
      customer.id as string,
    );
    expect(partial.status).toBe(201);
    expect(partial.body).toMatchObject({ tip: '2', credit: '8.8' });
    // Sin propina todo sigue igual.
    const plain = await confirm(pay('11.80'));
    expect(plain.body).toMatchObject({ total: '11.8', tip: '0' });

    // El reporte las separa de las ventas y el recibo las muestra.
    const report = (await get('reports/sales').expect(200)).body as Body;
    expect(Number(report.tips)).toBe(6);
    const receipt = await request(server)
      .get(path(`sales/${paid.body.id as string}/receipt?format=html`))
      .auth(owner, { type: 'bearer' });
    expect(receipt.text).toContain('Propina: 2.00');
  });

  it('vende con la lista de precios del cliente o la de su grupo', async () => {
    const product = await created('products', {
      name: 'Pila',
      sku: 'PILA',
      unitId: unit,
      cost: '2.00',
      price: '10.00',
    });
    const variantId = product.variantId as string;
    const mayorista = await created('price-lists', { name: 'Mayorista' });
    const empleados = await created('price-lists', { name: 'Empleados' });
    await post('price-lists', { name: 'Mayorista' }).expect(409);
    await request(server)
      .patch(path(`price-lists/${mayorista.id as string}/items`))
      .auth(cashier, { type: 'bearer' })
      .send({ items: [{ variantId, price: '7.00' }] })
      .expect(403);
    await request(server)
      .patch(path(`price-lists/${mayorista.id as string}/items`))
      .auth(owner, { type: 'bearer' })
      .send({ items: [{ variantId, price: '7.00' }] })
      .expect(200);
    await request(server)
      .patch(path(`price-lists/${empleados.id as string}/items`))
      .auth(owner, { type: 'bearer' })
      .send({ items: [{ variantId, price: '5.00' }] })
      .expect(200);
    await request(server)
      .patch(path(`price-lists/${empleados.id as string}/items`))
      .auth(owner, { type: 'bearer' })
      .send({ items: [{ variantId: product.id, price: '5.00' }] })
      .expect(404); // no es un artículo
    const items = (
      await get(`price-lists/${mayorista.id as string}/items`).expect(200)
    ).body as Body;
    expect((items.items as Body[])[0]).toMatchObject({
      sku: 'PILA',
      regularPrice: '10',
      price: '7',
    });

    const unitPriceFor = async (customerId?: string) => {
      const draft = await created(
        'sales',
        {
          warehouseId: warehouse,
          cashSessionId: session,
          customerId,
          lines: [{ variantId, quantity: '1' }],
        },
        cashier,
      );
      return ((draft.lines as Body[])[0] as Body).price;
    };

    await post('customers', {
      name: 'Con lista falsa',
      consent: true,
      priceListId: '00000000-0000-4000-8000-000000000000',
    }).expect(404);
    const own = await created('customers', {
      name: 'Cliente Mayorista',
      consent: true,
      priceListId: mayorista.id,
    });
    const plain = await created('customers', {
      name: 'Cliente Común',
      consent: true,
    });
    expect(await unitPriceFor()).toBe('10');
    expect(await unitPriceFor(plain.id as string)).toBe('10');
    expect(await unitPriceFor(own.id as string)).toBe('7');

    // Un grupo con lista: sus clientes la heredan, pero la propia del cliente gana.
    const group = await created('customer-groups', {
      name: 'Staff',
      priceListId: empleados.id,
    });
    await request(server)
      .patch(path(`customers/${plain.id as string}`))
      .auth(owner, { type: 'bearer' })
      .send({ groupId: group.id })
      .expect(200);
    await request(server)
      .patch(path(`customers/${own.id as string}`))
      .auth(owner, { type: 'bearer' })
      .send({ groupId: group.id })
      .expect(200);
    expect(await unitPriceFor(plain.id as string)).toBe('5');
    expect(await unitPriceFor(own.id as string)).toBe('7');

    // Cobrar respeta el precio de la lista (7 + 18 % = 8.26).
    const draft = await created(
      'sales',
      {
        warehouseId: warehouse,
        cashSessionId: session,
        customerId: own.id,
        lines: [{ variantId, quantity: '1' }],
      },
      cashier,
    );
    expect(draft.total).toBe('8.26');

    // Una lista en uso no se archiva; al quitarle el artículo vuelve al precio normal.
    await request(server)
      .patch(path(`price-lists/${mayorista.id as string}`))
      .auth(owner, { type: 'bearer' })
      .send({ archived: true })
      .expect(409);
    await request(server)
      .patch(path(`price-lists/${mayorista.id as string}/items`))
      .auth(owner, { type: 'bearer' })
      .send({ items: [{ variantId, price: null }] })
      .expect(200);
    // La lista del cliente gana entera: sin el artículo cobra el precio normal.
    expect(await unitPriceFor(own.id as string)).toBe('10');
  });

  it('deja que un encargado apruebe con su PIN un descuento y una anulación', async () => {
    const product = await created('products', {
      name: 'Lapicero',
      sku: 'LAPI',
      unitId: unit,
      cost: '1.00',
      price: '10.00',
    });
    await post(
      'inventory/adjustments',
      {
        warehouseId: warehouse,
        variantId: product.variantId,
        delta: '10',
        unitCost: '1.00',
        reason: 'Ingreso inicial',
      },
      owner,
      key(),
    ).expect(201);

    // Solo la gestión fija su PIN, de 4 a 8 dígitos.
    await post('approval-pin', { pin: '4821' }, cashier).expect(403);
    await post('approval-pin', { pin: '12' }).expect(400);
    await post('approval-pin', { pin: '4821' }).expect(201);
    expect((await get('approval-pin').expect(200)).body).toEqual({
      configured: true,
    });

    const discounted = (extra: Body = {}) =>
      post(
        'sales',
        {
          warehouseId: warehouse,
          cashSessionId: session,
          lines: [
            { variantId: product.variantId, quantity: '1', discountRate: '50' },
          ],
          ...extra,
        },
        cashier,
      );
    // Sin PIN, el cajero no puede dar un descuento tan alto: el servidor pide autorización.
    const denied = await discounted();
    expect(denied.status).toBe(403);
    expect(denied.body.code).toBe('APPROVAL_REQUIRED');
    expect((await discounted({ approvalPin: '0000' })).status).toBe(403);
    const draft = await discounted({ approvalPin: '4821' });
    expect(draft.status).toBe(201);
    // La venta queda aprobada: el cajero la cobra sin volver a pedir el PIN.
    const paid = await post(
      `sales/${draft.body.id as string}/confirm`,
      { payments: [{ methodId: cashMethod, amount: '100.00' }] },
      cashier,
      key(),
    );
    expect(paid.status).toBe(201);
    expect(paid.body.discount).toBe('5');

    // Anular una venta confirmada también pide al encargado.
    const cancel = {
      reason: 'Se equivocó el cajero',
      methodId: cashMethod,
      cashSessionId: session,
      restock: true,
    };
    const noPin = await post(
      `sales/${draft.body.id as string}/cancel`,
      cancel,
      cashier,
      key(),
    );
    expect(noPin.status).toBe(403);
    expect(noPin.body.code).toBe('APPROVAL_REQUIRED');
    await post(
      `sales/${draft.body.id as string}/cancel`,
      { ...cancel, approvalPin: '4821' },
      cashier,
      key(),
    ).expect(201);

    // La auditoría dice quién aprobó y no guarda el PIN.
    const ownerId = (
      await prisma.membership.findFirstOrThrow({
        where: { organizationId: orgA, role: 'OWNER' },
      })
    ).userId;
    const granted = await prisma.auditEvent.findMany({
      where: { organizationId: orgA, action: 'approval.granted' },
    });
    expect(granted.length).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(granted[0]!.changes)).toContain(ownerId);
    const trail = JSON.stringify(
      await prisma.auditEvent.findMany({ where: { organizationId: orgA } }),
    );
    expect(trail).not.toContain('4821');

    // Tras 5 PIN incorrectos seguidos, el cajero queda bloqueado un rato.
    for (let i = 0; i < 4; i++)
      expect((await discounted({ approvalPin: '1111' })).status).toBe(403);
    expect((await discounted({ approvalPin: '4821' })).status).toBe(429);
  });

  it('aplica promociones programadas: lleva 3 paga 2, porcentaje, precio especial y vigencia', async () => {
    const make = async (name: string, sku: string) => {
      const product = await created('products', {
        name,
        sku,
        unitId: unit,
        cost: '2.00',
        price: '10.00',
      });
      await post(
        'inventory/adjustments',
        {
          warehouseId: warehouse,
          variantId: product.variantId,
          delta: '20',
          unitCost: '2.00',
          reason: 'Ingreso inicial',
        },
        owner,
        key(),
      ).expect(201);
      return product.variantId as string;
    };
    const gaseosa = await make('Gaseosa', 'GASEOSA');
    const galleta = await make('Galleta p', 'GALLETAP');
    const jugo = await make('Jugo', 'JUGO');
    const draftOf = async (variantId: string, quantity: string) =>
      await created(
        'sales',
        {
          warehouseId: warehouse,
          cashSessionId: session,
          lines: [{ variantId, quantity }],
        },
        cashier,
      );

    // Solo la gestión las crea y se validan los datos.
    const base = {
      name: 'Gaseosa 3x2',
      kind: 'BUY_X_PAY_Y',
      buyQty: 3,
      payQty: 2,
    };
    await post(
      'promotions',
      { ...base, variantIds: [gaseosa] },
      cashier,
    ).expect(403);
    await post('promotions', {
      ...base,
      payQty: 3,
      variantIds: [gaseosa],
    }).expect(400);
    await post('promotions', {
      ...base,
      percent: '10',
      variantIds: [gaseosa],
    }).expect(400);
    await post('promotions', {
      ...base,
      startTime: '18:00',
      variantIds: [gaseosa],
    }).expect(400); // la franja necesita inicio y fin
    await post('promotions', { ...base, variantIds: [jugo, jugo] }).expect(400);

    // Lleva 3 paga 2: con 3 se descuenta uno; con 2 no pasa nada; con 7, dos grupos.
    const threeForTwo = await created('promotions', {
      ...base,
      variantIds: [gaseosa],
    });
    expect((await draftOf(gaseosa, '3')).discount).toBe('10');
    expect((await draftOf(gaseosa, '2')).discount).toBe('0');
    expect((await draftOf(gaseosa, '7')).discount).toBe('20');
    // Los 3 cuestan 20 + 18 % = 23.60 y el cobro confirma exactamente ese total.
    const three = await draftOf(gaseosa, '3');
    expect(three.total).toBe('23.6');
    const paid = await post(
      `sales/${three.id as string}/confirm`,
      {
        payments: [{ methodId: cashMethod, amount: '30.00' }],
        expectedTotal: '23.60',
      },
      cashier,
      key(),
    );
    expect(paid.status).toBe(201);
    expect(paid.body).toMatchObject({ total: '23.6', discount: '10' });

    // Porcentaje en una franja que ya pasó o fuera de fechas: no aplica.
    await created('promotions', {
      name: 'Pasada',
      kind: 'PERCENT',
      percent: '50',
      validUntil: '2020-01-01',
      variantIds: [galleta],
    });
    expect((await draftOf(galleta, '2')).discount).toBe('0');
    // Hoy y todo el día: aplica; entre dos vigentes gana la que más ahorra.
    const today = localClock(new Date(), 'America/Lima');
    await created('promotions', {
      name: 'Galleta 10 %',
      kind: 'PERCENT',
      percent: '10',
      weekdays: [today.weekday],
      variantIds: [galleta],
    });
    await created('promotions', {
      name: 'Galleta precio',
      kind: 'PRICE',
      specialPrice: '7.00',
      validFrom: today.day,
      variantIds: [galleta],
    });
    expect((await draftOf(galleta, '2')).discount).toBe('6'); // 2 × (10 − 7) > 10 % de 20
    // Otro día de la semana: no aplica.
    await created('promotions', {
      name: 'Otro día',
      kind: 'PERCENT',
      percent: '90',
      weekdays: [(today.weekday + 1) % 7],
      variantIds: [jugo],
    });
    expect((await draftOf(jugo, '1')).discount).toBe('0');

    // Archivada deja de aplicar.
    await post(`promotions/${threeForTwo.id as string}/archive`, {}).expect(
      201,
    );
    expect((await draftOf(gaseosa, '3')).discount).toBe('0');
    expect(((await get('promotions').expect(200)).body as Body[]).length).toBe(
      4,
    );
  });

  it('une dos fichas del mismo cliente sin perder deuda, puntos ni historial', async () => {
    const product = await created('products', {
      name: 'Vaso',
      sku: 'VASO',
      unitId: unit,
      cost: '2.00',
      price: '10.00',
    });
    await post(
      'inventory/adjustments',
      {
        warehouseId: warehouse,
        variantId: product.variantId,
        delta: '5',
        unitCost: '2.00',
        reason: 'Ingreso inicial',
      },
      owner,
      key(),
    ).expect(201);
    const keep = await created('customers', {
      name: 'Luis Ramos',
      consent: true,
    });
    const dup = await created('customers', {
      name: 'Luis Ramos (otra ficha)',
      phone: '911222333',
      email: 'luis@example.com',
      consent: true,
      whatsappOptIn: true,
    });
    const keepId = keep.id as string;
    const dupId = dup.id as string;
    await sell(product.variantId as string, '1', cashier, dupId);
    const draft = await created(
      'sales',
      {
        warehouseId: warehouse,
        cashSessionId: session,
        customerId: dupId,
        lines: [{ variantId: product.variantId, quantity: '1' }],
      },
      cashier,
    );
    await post(
      `sales/${draft.id as string}/confirm`,
      { payments: [], credit: true },
      cashier,
      key(),
    ).expect(201);
    await post(
      `customers/${dupId}/payments`,
      { amount: '4.00', methodId: cashMethod, cashSessionId: session },
      owner,
      key(),
    ).expect(201);
    const before = (await get(`customers/${dupId}/account`).expect(200))
      .body as Body;

    await post(`customers/${dupId}/merge`, { intoId: dupId }).expect(400);
    await post(`customers/${dupId}/merge`, { intoId: keepId }, cashier).expect(
      403,
    );
    await post(`customers/${dupId}/merge`, { intoId: keepId }).expect(201);

    // Todo pasó a la ficha que se queda, con la misma deuda.
    const after = (await get(`customers/${keepId}/account`).expect(200))
      .body as Body;
    expect(after.balance).toEqual(before.balance);
    expect(Number(after.balance)).toBeGreaterThan(0);
    expect(await prisma.sale.count({ where: { customerId: keepId } })).toBe(2);
    expect(
      await prisma.customerPayment.count({ where: { customerId: keepId } }),
    ).toBe(1);
    expect(await prisma.sale.count({ where: { customerId: dupId } })).toBe(0);
    const kept = await prisma.customer.findUniqueOrThrow({
      where: { id: keepId },
    });
    expect(kept).toMatchObject({
      phone: '911222333',
      email: 'luis@example.com',
      whatsappOptIn: false,
    });
    const gone = await prisma.customer.findUniqueOrThrow({
      where: { id: dupId },
    });
    expect(gone.archivedAt).not.toBeNull();
    expect(
      await prisma.auditEvent.count({
        where: { resourceId: dupId, action: 'customer.merged' },
      }),
    ).toBe(1);
    // La ficha archivada ya no se puede volver a unir.
    await post(`customers/${dupId}/merge`, { intoId: keepId }).expect(409);
    // Los abonos siguen siendo inmutables salvo el cambio de ficha.
    await expect(
      prisma.customerPayment.updateMany({
        where: { customerId: keepId },
        data: { amount: '99' },
      }),
    ).rejects.toThrow();
  });

  it('archiva productos sin perder el historial y no ofrece borrado físico', async () => {
    await request(server)
      .delete(path(`products/${product}`))
      .auth(owner, { type: 'bearer' })
      .expect(404);
    await post(`products/${product}/archive`, {}).expect(200);
    const draft = post(
      'sales',
      {
        warehouseId: warehouse,
        cashSessionId: session,
        lines: [{ variantId: variantM, quantity: '1' }],
      },
      cashier,
    );
    await draft.expect(404); // un producto archivado no se vende
    expect(
      await prisma.saleLine.count({ where: { variantId: variantM } }),
    ).toBeGreaterThan(0);
    expect(
      await prisma.inventoryMovement.count({ where: { variantId: variantM } }),
    ).toBeGreaterThan(0);
    await expect(
      prisma.productVariant.delete({ where: { id: variantM } }),
    ).rejects.toThrow();
    await post(`products/${product}/restore`, {}).expect(200);
  });

  it('vende tarjetas de regalo y las acepta como pago sin gastar dos veces el saldo', async () => {
    const product = await created('products', {
      name: 'Regalable',
      sku: 'REGALABLE',
      unitId: unit,
      cost: '2.00',
      price: '10.00',
    });
    await post(
      'inventory/adjustments',
      {
        warehouseId: warehouse,
        variantId: product.variantId,
        delta: '20',
        unitCost: '2.00',
        reason: 'Ingreso inicial',
      },
      owner,
      key(),
    ).expect(201);
    const draft = async () =>
      await created(
        'sales',
        {
          warehouseId: warehouse,
          cashSessionId: session,
          lines: [{ variantId: product.variantId, quantity: '1' }],
        },
        cashier,
      );
    const pay = (id: string, body: Body) =>
      post(`sales/${id}/confirm`, body, cashier, key());

    // Se vende por caja: el efectivo entra al cajón y hace falta una caja abierta.
    await post(
      'gift-cards',
      { amount: '20.00', methodId: cashMethod },
      cashier,
    ).expect(400);
    await post(
      'gift-cards',
      {
        amount: '20.00',
        methodId: cashMethod,
        cashSessionId: session,
        expiresAt: '2020-01-01',
      },
      cashier,
    ).expect(400);
    const card = await created(
      'gift-cards',
      { amount: '20.00', methodId: cashMethod, cashSessionId: session },
      cashier,
    );
    expect(card.code).toMatch(/^GC-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    expect(card.balance).toBe('20');
    expect(
      await prisma.cashMovement.count({
        where: { referenceId: card.id as string, kind: 'GIFT_CARD' },
      }),
    ).toBe(1);

    // Consulta por código (sin importar mayúsculas) y una tarjeta que no existe.
    const lookup = await get(
      `gift-cards/by-code/${(card.code as string).toLowerCase()}`,
      cashier,
    ).expect(200);
    expect(lookup.body).toMatchObject({ balance: '20', expired: false });
    await get('gift-cards/by-code/GC-NOPE-NOPE', cashier).expect(404);

    // Pago parcial con la tarjeta: 5 de la tarjeta y el resto en efectivo.
    const first = await draft();
    const used = await pay(first.id as string, {
      giftCard: { code: card.code, amount: '5.00' },
      payments: [{ methodId: cashMethod, amount: '10.00' }],
    });
    expect(used.status).toBe(201);
    expect(
      (used.body as { payments: Array<{ methodName: string; amount: string }> })
        .payments,
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ methodName: 'Tarjeta de regalo' }),
      ]),
    );
    expect(
      (await get(`gift-cards/by-code/${card.code as string}`, cashier)).body,
    ).toMatchObject({ balance: '15' });

    // Más que el saldo, más que el total y la vía equivocada se rechazan.
    const second = await draft();
    const tooMuch = await pay(second.id as string, {
      giftCard: { code: card.code, amount: '15.00' },
      payments: [],
    });
    expect(tooMuch.status).toBe(400); // supera el total (11.80)
    const gift = await prisma.paymentMethod.findFirstOrThrow({
      where: { code: 'GIFT', organizationId: orgA },
    });
    expect(
      (
        await pay(second.id as string, {
          payments: [{ methodId: gift.id, amount: '11.80' }],
        })
      ).status,
    ).toBe(400);
    // La tarjeta sola cubre una venta si su saldo alcanza.
    const small = await created(
      'gift-cards',
      { amount: '5.00', methodId: cashMethod, cashSessionId: session },
      cashier,
    );
    const short = await pay(second.id as string, {
      giftCard: { code: small.code, amount: '5.00' },
      payments: [{ methodId: cashMethod, amount: '6.80' }],
    });
    expect(short.status).toBe(201);
    await get(`gift-cards/by-code/${small.code as string}`, cashier)
      .expect(200)
      .expect(({ body }) => expect(body.balance).toBe('0'));
    // Una tarjeta agotada ya no paga.
    const third = await draft();
    const empty = await pay(third.id as string, {
      giftCard: { code: small.code, amount: '1.00' },
      payments: [{ methodId: cashMethod, amount: '10.80' }],
    });
    expect(empty.status).toBe(409);
    expect(empty.body).toMatchObject({ code: 'GIFT_CARD_BALANCE' });

    // Dos cobros a la vez contra la misma tarjeta: solo uno gasta el saldo.
    const race = await created(
      'gift-cards',
      { amount: '11.80', methodId: cashMethod, cashSessionId: session },
      cashier,
    );
    const [d1, d2] = [await draft(), await draft()];
    const results = await Promise.all(
      [d1, d2].map((d) =>
        pay(d.id as string, {
          giftCard: { code: race.code, amount: '11.80' },
          payments: [],
        }),
      ),
    );
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(
      (await get(`gift-cards/by-code/${race.code as string}`, cashier)).body,
    ).toMatchObject({ balance: '0' });

    // Vencida: se ve vencida y no se acepta. Los movimientos no se editan.
    const old = await prisma.giftCard.create({
      data: {
        organizationId: orgA,
        code: 'GC-OLD1-OLD2',
        initialAmount: '10',
        expiresAt: new Date('2020-01-01'),
      },
    });
    const movement = await prisma.giftCardMovement.create({
      data: {
        organizationId: orgA,
        giftCardId: old.id,
        kind: 'ISSUE',
        amount: '10',
        actorId: (await prisma.user.findFirstOrThrow()).id,
      },
    });
    expect(
      (await get('gift-cards/by-code/GC-OLD1-OLD2', cashier)).body,
    ).toMatchObject({ expired: true });
    const stale = await pay((await draft()).id as string, {
      giftCard: { code: 'GC-OLD1-OLD2', amount: '5.00' },
      payments: [{ methodId: cashMethod, amount: '10.00' }],
    });
    expect(stale.status).toBe(409);
    expect(stale.body).toMatchObject({ code: 'GIFT_CARD_EXPIRED' });
    await expect(
      prisma.giftCardMovement.update({
        where: { id: movement.id },
        data: { amount: '999' },
      }),
    ).rejects.toThrow();
    // El listado las muestra con su saldo.
    const list = (await get('gift-cards').expect(200)).body as Body[];
    expect(list.length).toBeGreaterThanOrEqual(4);
  });
});
