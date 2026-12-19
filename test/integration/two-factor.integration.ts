import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { config } from 'dotenv';
import { randomUUID } from 'node:crypto';
import { Server } from 'node:http';
import { resolve } from 'node:path';
import request from 'supertest';
import { Environment } from '../../src/config/environment';
import { configureApp } from '../../src/configure-app';
import { PrismaService } from '../../src/database/prisma.service';
import { AuthService } from '../../src/modules/auth/services/auth.service';
import { codeAt, stepOf } from '../../src/modules/auth/services/totp';
import { cleanupTestData } from '../support/cleanup';

config({ path: resolve(__dirname, '../../.env'), quiet: true });
const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl || !new URL(databaseUrl).pathname.endsWith('_test'))
  throw new Error(
    'Configura TEST_DATABASE_URL con una base dedicada cuyo nombre termine en _test.',
  );

type Body = Record<string, any>;
const PASSWORD = 'integration-two-factor-2026';

describe('Verificación en dos pasos', () => {
  let app: INestApplication;
  let server: Server;
  let token: string;
  const email = `dos-pasos-${randomUUID()}@example.com`;
  const userIds: string[] = [];
  const organizationIds: string[] = [];
  const prisma = new PrismaService(
    new ConfigService<Environment, true>({ DATABASE_URL: databaseUrl }),
  );
  const authed = (method: 'get' | 'post', path: string, body?: Body) =>
    request(server)
      [method](`/api/v1/${path}`)
      .auth(token, { type: 'bearer' })
      .send(body);
  const login = (body: Body) =>
    request(server)
      .post('/api/v1/auth/login')
      .send({ email, password: PASSWORD, ...body });

  beforeAll(async () => {
    process.env.TOTP_KEY =
      'clave-de-prueba-para-cifrar-secretos-2fa-0123456789';
    const { AppModule } = await import('../../src/app.module');
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService)
      .useValue(prisma)
      .compile();
    app = module.createNestApplication({ logger: false });
    configureApp(app);
    await app.init();
    server = app.getHttpServer() as Server;
    token = (
      await app.get(AuthService).register(
        {
          email,
          password: PASSWORD,
          name: 'Con dos pasos',
          organizationName: 'Seguridad',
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
    organizationIds.push(user.memberships[0]!.organizationId);
  }, 90_000);

  afterAll(async () => {
    try {
      await cleanupTestData(prisma, organizationIds, userIds);
    } finally {
      if (app) await app.close();
      await prisma.$disconnect();
    }
  });

  it('activa, exige el código al ingresar, gasta los de rescate y se apaga con contraseña y código', async () => {
    expect((await authed('get', 'me/two-factor').expect(200)).body).toEqual({
      available: true,
      enabled: false,
      recoveryCodesLeft: 0,
    });
    await authed('post', 'me/two-factor/enable', { code: '123456' }).expect(
      400,
    ); // sin secreto

    const setup = (await authed('post', 'me/two-factor/setup').expect(200))
      .body as Body;
    expect(setup.secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(setup.otpauthUrl).toContain(`secret=${setup.secret}`);
    // El secreto no queda en claro en la base.
    const stored = await prisma.user.findUniqueOrThrow({ where: { email } });
    expect(stored.totpSecret).not.toContain(setup.secret);

    await authed('post', 'me/two-factor/enable', { code: '000000' }).expect(
      400,
    );
    const step = stepOf(new Date());
    const enabled = (
      await authed('post', 'me/two-factor/enable', {
        code: codeAt(setup.secret, step),
      }).expect(200)
    ).body as Body;
    expect(enabled.recoveryCodes).toHaveLength(8);
    await authed('post', 'me/two-factor/setup').expect(409); // ya activa

    // Contraseña correcta pero sin código: lo pide, sin dar la sesión.
    const missing = await login({}).expect(401);
    expect(missing.body.code).toBe('TWO_FACTOR_REQUIRED');
    expect(missing.body.accessToken).toBeUndefined();
    // Contraseña incorrecta: no revela que la cuenta usa dos pasos.
    const wrong = await login({
      password: 'otra-clave-equivocada-2026',
    }).expect(401);
    expect(wrong.body.code).toBeUndefined();
    await login({ code: '000000' }).expect(401);

    // El código del paso ya usado al activar no sirve de nuevo; el siguiente, sí.
    await login({ code: codeAt(setup.secret, step) }).expect(401);
    const next = codeAt(setup.secret, step + 1);
    const ok = await login({ code: next }).expect(200);
    expect(ok.body.accessToken).toBeDefined();
    await login({ code: next }).expect(401); // tampoco se reutiliza

    // Código de rescate: sirve una sola vez.
    const rescue = (enabled.recoveryCodes as string[])[0]!;
    await login({ code: rescue }).expect(200);
    await login({ code: rescue }).expect(401);
    expect(
      (await authed('get', 'me/two-factor').expect(200)).body,
    ).toMatchObject({
      enabled: true,
      recoveryCodesLeft: 7,
    });

    // Apagar exige contraseña y un código.
    await authed('post', 'me/two-factor/disable', {
      password: 'otra-clave-equivocada-2026',
      code: enabled.recoveryCodes[1],
    }).expect(400); // 400, no 401: un 401 cerraría la sesión en el navegador
    await authed('post', 'me/two-factor/disable', {
      password: PASSWORD,
      code: '999999',
    }).expect(400);
    await authed('post', 'me/two-factor/disable', {
      password: PASSWORD,
      code: enabled.recoveryCodes[1],
    }).expect(204);
    await login({}).expect(200); // vuelve a entrar sin código
  });
});
