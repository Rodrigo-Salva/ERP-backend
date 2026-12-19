import {
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from 'node:crypto';
import { Environment } from '../../../config/environment';
import { PrismaService } from '../../../database/prisma.service';
import { PasswordService } from './password.service';
import { matchStep, newSecret } from './totp';

const ISSUER = 'Tendio';
const RECOVERY_CODES = 8;

const hash = (code: string) =>
  createHash('sha256').update(code.toUpperCase()).digest('hex');

/** Verificación en dos pasos con app de autenticación (TOTP) y códigos de rescate. */
@Injectable()
export class TwoFactorService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly passwords: PasswordService,
    private readonly config: ConfigService<Environment, true>,
  ) {}

  private key(): Buffer {
    const raw = this.config.get('TOTP_KEY', { infer: true });
    if (!raw)
      throw new ConflictException(
        'La verificación en dos pasos no está configurada en el servidor',
      );
    return createHash('sha256').update(raw).digest();
  }

  private encrypt(text: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key(), iv);
    const body = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64');
  }

  private decrypt(value: string): string {
    const data = Buffer.from(value, 'base64');
    const decipher = createDecipheriv(
      'aes-256-gcm',
      this.key(),
      data.subarray(0, 12),
    );
    decipher.setAuthTag(data.subarray(12, 28));
    return Buffer.concat([
      decipher.update(data.subarray(28)),
      decipher.final(),
    ]).toString('utf8');
  }

  async status(userId: string) {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { totpEnabledAt: true, totpRecoveryHashes: true },
    });
    return {
      available: Boolean(this.config.get('TOTP_KEY', { infer: true })),
      enabled: user.totpEnabledAt !== null,
      recoveryCodesLeft: user.totpRecoveryHashes.length,
    };
  }

  /** Genera un secreto nuevo (aún sin activar). Repetirlo reemplaza el anterior sin activar. */
  async setup(userId: string) {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { email: true, totpEnabledAt: true },
    });
    if (user.totpEnabledAt)
      throw new ConflictException(
        'La verificación en dos pasos ya está activa',
      );
    const secret = newSecret();
    await this.prisma.user.update({
      where: { id: userId },
      data: { totpSecret: this.encrypt(secret), totpLastStep: null },
    });
    const label = encodeURIComponent(`${ISSUER}:${user.email}`);
    return {
      secret,
      otpauthUrl: `otpauth://totp/${label}?secret=${secret}&issuer=${ISSUER}&algorithm=SHA1&digits=6&period=30`,
    };
  }

  /** Confirma con un código de la app, activa el segundo paso y entrega los códigos de rescate. */
  async enable(userId: string, code: string) {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { totpSecret: true, totpEnabledAt: true },
    });
    if (user.totpEnabledAt)
      throw new ConflictException(
        'La verificación en dos pasos ya está activa',
      );
    if (!user.totpSecret)
      throw new BadRequestException('Primero genera el código QR');
    const step = matchStep(
      this.decrypt(user.totpSecret),
      code,
      new Date(),
      null,
    );
    if (step === null) throw new BadRequestException('Código incorrecto');
    const codes = Array.from({ length: RECOVERY_CODES }, () =>
      randomBytes(5).toString('hex').toUpperCase(),
    );
    await this.prisma.user.update({
      where: { id: userId },
      data: {
        totpEnabledAt: new Date(),
        totpLastStep: step,
        totpRecoveryHashes: codes.map(hash),
      },
    });
    return { recoveryCodes: codes };
  }

  /** Para apagarla se piden la contraseña y un código vigente (o de rescate). */
  async disable(userId: string, password: string, code: string) {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
    });
    if (!(await this.passwords.matches(password, user.passwordHash)))
      throw new BadRequestException('Contraseña incorrecta');
    if (!user.totpEnabledAt)
      throw new ConflictException(
        'La verificación en dos pasos no está activa',
      );
    if (!(await this.verifyLogin(user.id, code)))
      throw new BadRequestException('Código incorrecto');
    await this.prisma.user.update({
      where: { id: userId },
      data: {
        totpSecret: null,
        totpEnabledAt: null,
        totpLastStep: null,
        totpRecoveryHashes: [],
      },
    });
  }

  /** ¿La cuenta exige segundo paso al ingresar? */
  async required(userId: string): Promise<boolean> {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { totpEnabledAt: true },
    });
    return user.totpEnabledAt !== null;
  }

  /** Valida el código de la app (una vez por paso) o gasta un código de rescate. */
  async verifyLogin(userId: string, code: string): Promise<boolean> {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: {
        totpSecret: true,
        totpLastStep: true,
        totpRecoveryHashes: true,
      },
    });
    if (!user.totpSecret) return false;
    const step = matchStep(
      this.decrypt(user.totpSecret),
      code,
      new Date(),
      user.totpLastStep,
    );
    if (step !== null) {
      // El paso solo avanza: dos intentos simultáneos con el mismo código no pasan ambos.
      const claimed = await this.prisma.user.updateMany({
        where: {
          id: userId,
          OR: [{ totpLastStep: null }, { totpLastStep: { lt: step } }],
        },
        data: { totpLastStep: step },
      });
      return claimed.count === 1;
    }
    const digest = hash(code);
    if (!user.totpRecoveryHashes.includes(digest)) return false;
    const spent = await this.prisma.user.updateMany({
      where: { id: userId, totpRecoveryHashes: { has: digest } },
      data: {
        totpRecoveryHashes: user.totpRecoveryHashes.filter((h) => h !== digest),
      },
    });
    return spent.count === 1;
  }
}
