import { z } from 'zod';
import { email, password } from '../../../common/domain/input';

/** Texto con al menos un carácter visible. */
const named = (min: number, max: number) =>
  z.string().min(min).max(max).regex(/\S/);

export const loginSchema = z
  .object({
    email,
    password,
    /** Código de 6 dígitos de la app, o un código de rescate. Solo si la cuenta usa dos pasos. */
    code: z.string().trim().min(6).max(20).optional(),
  })
  .strict();
export const twoFactorCodeSchema = z
  .object({ code: z.string().trim().min(6).max(20) })
  .strict();
export const twoFactorDisableSchema = z
  .object({ password, code: z.string().trim().min(6).max(20) })
  .strict();
export type TwoFactorCodeInput = z.infer<typeof twoFactorCodeSchema>;
export type TwoFactorDisableInput = z.infer<typeof twoFactorDisableSchema>;

export const registerSchema = z
  .object({
    email,
    password,
    name: named(2, 120),
    organizationName: named(2, 160),
    branchName: named(2, 160),
    currency: z.string().regex(/^[A-Z]{3}$/),
    locale: z.string().min(2).max(35),
    timeZone: z.string().min(1).max(80),
  })
  .strict();

export const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1).max(128),
    newPassword: password,
  })
  .strict();

export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type RegisterInput = z.infer<typeof registerSchema>;
