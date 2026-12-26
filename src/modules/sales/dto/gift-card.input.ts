import { z } from 'zod';
import { amount, uuid } from '../../../common/domain/input';

export const giftCardSchema = z
  .object({
    amount,
    /** Cómo paga el cliente la tarjeta; si es efectivo, entra a la caja indicada. */
    methodId: uuid,
    cashSessionId: uuid.optional(),
    customerId: uuid.optional(),
    expiresAt: z.iso.date().optional(),
  })
  .strict();
export type GiftCardInput = z.infer<typeof giftCardSchema>;

/** Código tal como lo teclea el cajero: sin espacios y en mayúsculas. */
export const giftCardCode = z
  .string()
  .trim()
  .min(4)
  .max(24)
  .transform((v) => v.toUpperCase());
