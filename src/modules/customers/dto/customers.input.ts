import { z } from 'zod';
import {
  amount,
  label,
  rate,
  reason,
  uuid,
} from '../../../common/domain/input';

export const customerSchema = z
  .object({
    name: label,
    email: z.email().max(254).nullable().optional(),
    phone: z.string().max(40).nullable().optional(),
    consent: z.literal(true),
    /** Tope de deuda al fiado; null = sin límite. */
    creditLimit: amount.nullable().optional(),
    /** % de descuento en toda compra; lo puede sobrepasar el límite general. */
    discountRate: rate.optional(),
    /** Siempre cobra el precio por mayor cuando el artículo lo tiene. */
    wholesale: z.boolean().optional(),
  })
  .strict();
export const customerPaymentSchema = z
  .object({ amount, methodId: uuid, cashSessionId: uuid })
  .strict();
export const voidPaymentSchema = z
  .object({ cashSessionId: uuid, reason })
  .strict();
export type VoidPaymentInput = z.infer<typeof voidPaymentSchema>;
export type CustomerPaymentInput = z.infer<typeof customerPaymentSchema>;
export const customerPatch = customerSchema
  .partial()
  .extend({ archived: z.boolean().optional() })
  .refine((v) => Object.keys(v).length > 0);

export type CustomerInput = z.infer<typeof customerSchema>;
export type CustomerPatch = z.infer<typeof customerPatch>;
