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
    /** Grupo de clientes; sus beneficios se suman a los propios. */
    groupId: uuid.nullable().optional(),
    /** El cliente aceptó recibir avisos por WhatsApp en su teléfono. */
    whatsappOptIn: z.boolean().optional(),
    /** Fecha de nacimiento, para el saludo de cumpleaños. */
    birthday: z.iso.date().nullable().optional(),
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

/** Alta masiva de clientes: quien importa declara que tiene su autorización para guardar sus datos. */
export const customerImportSchema = z
  .object({
    consent: z.literal(true),
    rows: z
      .array(
        z
          .object({
            name: label,
            phone: z.string().trim().max(40).optional(),
            email: z.email().max(254).optional(),
            creditLimit: amount.optional(),
          })
          .strict(),
      )
      .min(1)
      .max(300),
  })
  .strict();
export type CustomerImportInput = z.infer<typeof customerImportSchema>;

export const customerGroupSchema = z
  .object({
    name: label,
    discountRate: rate.default('0'),
    wholesale: z.boolean().default(false),
  })
  .strict();
export const customerGroupPatch = customerGroupSchema
  .partial()
  .extend({ archived: z.boolean().optional() })
  .refine((v) => Object.keys(v).length > 0);
export type CustomerGroupInput = z.infer<typeof customerGroupSchema>;
export type CustomerGroupPatch = z.infer<typeof customerGroupPatch>;
