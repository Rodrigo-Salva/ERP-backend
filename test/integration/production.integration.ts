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
type Who = { org: string; token: string };

describe('Producción y recetas', () => {
  let app: INestApplication;
  let http: ReturnType<INestApplication['getHttpServer']>;
  const shop = { org: '', token: '', warehouse: '' };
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
  const post = (
    resource: string,
    body: Body = {},
    who: Who = shop,
    key = `key-${randomUUID()}`,
  ) =>
    request(http)
      .post(path(resource, who.org))
      .auth(who.token, { type: 'bearer' })
      .set('Idempotency-Key', key)
      .send(body);
  const patch = (resource: string, body: Body, who: Who = shop) =>
    request(http)
      .patch(path(resource, who.org))
      .auth(who.token, { type: 'bearer' })
      .send(body);

  async function register(name: string) {
    const email = `produccion-${randomUUID()}@example.com`;
    const token = (
      await app.get(AuthService).register(
        {
          email,
          password: 'integration-produccion-only-2026',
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

  const stock = async (sku: string) =>
    Number(
      (
        await prisma.inventoryBalance.findFirst({
          where: {
            organizationId: shop.org,
            variant: { sku },
          },
        })
      )?.quantity ?? 0,
    );
  const variant = (sku: string) =>
    prisma.productVariant.findFirstOrThrow({
      where: { organizationId: shop.org, sku },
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
    Object.assign(shop, await register('Pastelería Dulce'));
    Object.assign(rival, await register('Pastelería Vecina'));
    shop.warehouse = (
      await prisma.warehouse.findFirstOrThrow({
        where: { organizationId: shop.org },
      })
    ).id;
    await post('units', { name: 'Kilogramo', code: 'KG', precision: 3 }).expect(
      201,
    );
    await post('products/import', {
      warehouseId: shop.warehouse,
      rows: [
        {
          name: 'Harina',
          sku: 'HARINA',
          unit: 'KG',
          cost: '3.00',
          price: '5.00',
          initialStock: '50',
        },
        {
          name: 'Azúcar',
          sku: 'AZUCAR',
          unit: 'KG',
          cost: '4.00',
          price: '6.00',
          initialStock: '10',
        },
        { name: 'Torta', sku: 'TORTA', cost: '0.00', price: '30.00' },
        {
          name: 'Caja',
          sku: 'CAJA',
          cost: '1.00',
          price: '2.00',
          initialStock: '5',
        },
      ],
    }).expect(201);
    for (const sku of ['HARINA', 'AZUCAR', 'TORTA', 'CAJA'])
      ids[sku] = (await variant(sku)).id;
  }, 90_000);

  afterAll(async () => {
    try {
      await cleanupTestData(prisma, organizationIds, userIds);
    } finally {
      if (app) await app.close();
      await prisma.$disconnect();
    }
  });

  const tortaRecipe = () => ({
    outputVariantId: ids.TORTA,
    yield: '2',
    note: 'Bizcocho base',
    ingredients: [
      { variantId: ids.HARINA, quantity: '1.5' },
      { variantId: ids.AZUCAR, quantity: '0.5' },
    ],
  });

  it('valida la receta: sin repetidos, sin ser su propio insumo y respetando los decimales de cada unidad', async () => {
    await post('recipes', { ...tortaRecipe(), ingredients: [] }).expect(400);
    await post('recipes', {
      ...tortaRecipe(),
      ingredients: [
        { variantId: ids.HARINA, quantity: '1' },
        { variantId: ids.HARINA, quantity: '2' },
      ],
    }).expect(400);
    await post('recipes', {
      ...tortaRecipe(),
      ingredients: [{ variantId: ids.TORTA, quantity: '1' }],
    }).expect(400);
    // La unidad "UND" no admite decimales.
    await post('recipes', {
      ...tortaRecipe(),
      ingredients: [{ variantId: ids.CAJA, quantity: '0.5' }],
    }).expect(400);
    await post('recipes', { ...tortaRecipe(), yield: '0' }).expect(400);
    await post('recipes', { ...tortaRecipe(), extra: 1 }).expect(400);
    await post('recipes', {
      ...tortaRecipe(),
      outputVariantId: randomUUID(),
    }).expect(404);
    await post('recipes', {
      ...tortaRecipe(),
      ingredients: [{ variantId: randomUUID(), quantity: '1' }],
    }).expect(404);
  });

  it('crea, lista con el costo estimado, edita y archiva una receta', async () => {
    const created = (await post('recipes', tortaRecipe()).expect(201)).body;
    ids.recipe = created.id as string;
    // Un producto tiene una sola receta.
    await post('recipes', tortaRecipe()).expect(409);

    let listed = (await get('recipes').expect(200)).body.items as Body[];
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({
      outputSku: 'TORTA',
      yield: '2',
      // (1,5 × 3,00 + 0,5 × 4,00) / 2 tandas de 2 = 6,50 / 2
      estimatedUnitCost: '3.25',
      estimatedMargin: '26.75',
    });
    expect((listed[0]!.ingredients as Body[]).map((i) => i.sku).sort()).toEqual(
      ['AZUCAR', 'HARINA'],
    );

    await patch(`recipes/${ids.recipe}`, {}).expect(400);
    await patch(`recipes/${randomUUID()}`, { yield: '3' }).expect(404);
    await patch(`recipes/${ids.recipe}`, {
      yield: '4',
      ingredients: [
        { variantId: ids.HARINA, quantity: '3' },
        { variantId: ids.AZUCAR, quantity: '1' },
      ],
    }).expect(200);
    listed = (await get('recipes').expect(200)).body.items as Body[];
    expect(listed[0]).toMatchObject({ yield: '4', estimatedUnitCost: '3.25' });

    // Al editar, el producto terminado tampoco puede ser su propio insumo.
    await patch(`recipes/${ids.recipe}`, {
      ingredients: [{ variantId: ids.TORTA, quantity: '1' }],
    }).expect(400);

    await patch(`recipes/${ids.recipe}`, { archived: true }).expect(200);
    expect((await get('recipes').expect(200)).body.items).toHaveLength(0);
    expect(
      (await get('recipes?status=archived').expect(200)).body.items,
    ).toHaveLength(1);
    await post('production-runs', {
      recipeId: ids.recipe,
      warehouseId: shop.warehouse,
      batches: '1',
    }).expect(409); // archivada
    await patch(`recipes/${ids.recipe}`, {
      archived: false,
      yield: '2',
      ingredients: [
        { variantId: ids.HARINA, quantity: '1.5' },
        { variantId: ids.AZUCAR, quantity: '0.5' },
      ],
    }).expect(200);
  });

  it('produce: gasta los insumos, suma el producto al costo real y no repite con la misma clave', async () => {
    const body = {
      recipeId: ids.recipe,
      warehouseId: shop.warehouse,
      batches: '4',
      note: 'Lote del sábado',
    };
    const key = `key-${randomUUID()}`;
    const run = (await post('production-runs', body, shop, key).expect(201))
      .body as Body;
    expect(run).toMatchObject({
      outputSku: 'TORTA',
      batches: '4',
      quantity: '8',
      totalCost: '26',
      unitCost: '3.25',
    });
    expect(run.consumed).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ sku: 'HARINA', quantity: '6', cost: '18' }),
        expect.objectContaining({ sku: 'AZUCAR', quantity: '2', cost: '8' }),
      ]),
    );
    expect(await stock('HARINA')).toBe(44);
    expect(await stock('AZUCAR')).toBe(8);
    expect(await stock('TORTA')).toBe(8);

    // El producto terminado queda valorizado a lo que costó hacerlo.
    const balance = await prisma.inventoryBalance.findFirstOrThrow({
      where: { organizationId: shop.org, variantId: ids.TORTA },
    });
    expect(balance.value.toString()).toBe('26');

    // Los movimientos quedan atados a la misma producción.
    const moves = await prisma.inventoryMovement.findMany({
      where: { organizationId: shop.org, referenceId: run.id as string },
    });
    expect(moves.map((m) => m.kind).sort()).toEqual([
      'PRODUCTION_IN',
      'PRODUCTION_OUT',
      'PRODUCTION_OUT',
    ]);

    // Reenviar la misma petición devuelve lo mismo y no gasta de nuevo.
    const again = (await post('production-runs', body, shop, key).expect(201))
      .body as Body;
    expect(again.id).toBe(run.id);
    expect(await stock('HARINA')).toBe(44);
    expect(await stock('TORTA')).toBe(8);
    // Sin la clave, se rechaza.
    await request(http)
      .post(path('production-runs'))
      .auth(shop.token, { type: 'bearer' })
      .send(body)
      .expect(400);
  });

  it('usa el costo promedio vigente de los insumos en la siguiente producción', async () => {
    // Entran 10 kg de harina a 5,00: el promedio sube de 3,00 a ~3,37.
    await post('inventory/adjustments', {
      warehouseId: shop.warehouse,
      variantId: ids.HARINA,
      delta: '10',
      unitCost: '5.00',
      reason: 'Compra de harina más cara',
    }).expect(201);
    const run = (
      await post('production-runs', {
        recipeId: ids.recipe,
        warehouseId: shop.warehouse,
        batches: '1',
      }).expect(201)
    ).body as Body;
    // Insumos de 1 tanda: 1,5 kg de harina (~3,37 c/u) y 0,5 kg de azúcar (4,00 c/u).
    expect(Number(run.totalCost)).toBeGreaterThan(6.5);
    expect(Number(run.totalCost)).toBeCloseTo(1.5 * (182 / 54) + 2, 3);
    expect(Number(run.unitCost)).toBeCloseTo(Number(run.totalCost) / 2, 3);
    expect(await stock('TORTA')).toBe(10);
  });

  it('no produce si falta un insumo, dice cuál, y no deja nada a medias', async () => {
    const before = {
      harina: await stock('HARINA'),
      azucar: await stock('AZUCAR'),
      torta: await stock('TORTA'),
      runs: await prisma.productionRun.count({
        where: { organizationId: shop.org },
      }),
    };
    const failed = await post('production-runs', {
      recipeId: ids.recipe,
      warehouseId: shop.warehouse,
      batches: '100', // 150 kg de harina, 50 de azúcar
    }).expect(409);
    expect(failed.body.message).toMatch(
      /Falta (Harina|Azúcar): hay [\d.]+ y se necesitan/,
    );
    expect({
      harina: await stock('HARINA'),
      azucar: await stock('AZUCAR'),
      torta: await stock('TORTA'),
      runs: await prisma.productionRun.count({
        where: { organizationId: shop.org },
      }),
    }).toEqual(before);

    await post('production-runs', {
      recipeId: randomUUID(),
      warehouseId: shop.warehouse,
      batches: '1',
    }).expect(404);
    await post('production-runs', {
      recipeId: ids.recipe,
      warehouseId: randomUUID(),
      batches: '1',
    }).expect(404);
    await post('production-runs', {
      recipeId: ids.recipe,
      warehouseId: shop.warehouse,
      batches: '0',
    }).expect(400);
    // Una fracción de tanda que daría 0,002 tortas: la unidad no admite decimales.
    const fractional = await post('production-runs', {
      recipeId: ids.recipe,
      warehouseId: shop.warehouse,
      batches: '0.001',
    }).expect(400);
    expect(fractional.body.message).toContain('Torta');
    expect(await stock('TORTA')).toBe(before.torta);
  });

  it('lista las producciones hechas con quién, dónde y cuánto costó', async () => {
    const runs = (await get('production-runs').expect(200)).body
      .items as Body[];
    expect(runs).toHaveLength(2);
    expect(runs[0]).toMatchObject({
      outputName: 'Torta',
      warehouseName: expect.any(String),
      actorName: 'Propietario',
    });
    // La más reciente primero.
    expect(
      new Date(runs[0]!.createdAt as string).getTime(),
    ).toBeGreaterThanOrEqual(new Date(runs[1]!.createdAt as string).getTime());
    await get('production-runs?limit=1').expect(200);
    await get('production-runs?limit=1000').expect(400);

    // El panel resume lo producido hoy.
    const today = (await get('dashboard').expect(200)).body.operations
      .production as Body;
    expect(today.runsToday).toBe(2);
    expect(Number(today.unitsToday)).toBe(
      runs.reduce((sum, r) => sum + Number(r.quantity), 0),
    );
  });

  it('exige sesión y no mezcla las recetas ni las producciones de otra tienda', async () => {
    await request(http).get(path('recipes')).expect(401);
    await request(http).get(path('production-runs')).expect(401);
    expect((await get('recipes', rival).expect(200)).body.items).toHaveLength(
      0,
    );
    expect(
      (await get('production-runs', rival).expect(200)).body.items,
    ).toHaveLength(0);
    await post(
      'production-runs',
      { recipeId: ids.recipe, warehouseId: shop.warehouse, batches: '1' },
      rival,
    ).expect(404);
    await patch(`recipes/${ids.recipe}`, { yield: '9' }, rival).expect(404);
    await request(http)
      .get(path('recipes', rival.org))
      .auth(shop.token, { type: 'bearer' })
      .expect(404);
  });
});
