import { z } from 'zod';
import { rate } from '../../../common/domain/input';

const day = z.iso.date();
export const couponSchema = z
  .object({
    code: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z0-9][A-Z0-9_-]{2,29}$/, 'De 3 a 30: letras, números, guion'),
    percent: rate.refine((v) => Number(v) > 0, 'Debe ser mayor que 0'),
    validFrom: day.nullable().optional(),
    validUntil: day.nullable().optional(),
    maxUses: z.number().int().min(1).max(1_000_000).nullable().optional(),
  })
  .strict()
  .refine(
    (c) => !c.validFrom || !c.validUntil || c.validFrom <= c.validUntil,
    'La vigencia termina antes de empezar',
  );
export const couponPatchSchema = z.object({ archived: z.boolean() }).strict();
export type CouponInput = z.infer<typeof couponSchema>;
export type CouponPatch = z.infer<typeof couponPatchSchema>;
