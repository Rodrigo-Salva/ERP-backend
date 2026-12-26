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
    /** Lista de precios propia; gana sobre la de su grupo. */
    priceListId: uuid.nullable().optional(),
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
export const anonymizeSchema = z.object({ reason }).strict();
export type AnonymizeInput = z.infer<typeof anonymizeSchema>;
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
    priceListId: uuid.nullable().optional(),
  })
  .strict();
export const customerGroupPatch = customerGroupSchema
  .partial()
  .extend({ archived: z.boolean().optional() })
  .refine((v) => Object.keys(v).length > 0);
export type CustomerGroupInput = z.infer<typeof customerGroupSchema>;
export type CustomerGroupPatch = z.infer<typeof customerGroupPatch>;

/** Une la ficha duplicada (la de la ruta) dentro de la ficha que se queda (`intoId`). */
export const mergeCustomerSchema = z.object({ intoId: uuid }).strict();
export type MergeCustomerInput = z.infer<typeof mergeCustomerSchema>;

export const priceListSchema = z.object({ name: label }).strict();
export const priceListPatch = priceListSchema
  .partial()
  .extend({ archived: z.boolean().optional() })
  .refine((v) => Object.keys(v).length > 0);
/** Precios de la lista por artículo; `null` quita el artículo de la lista. */
export const priceListItemsSchema = z
  .object({
    items: z
      .array(z.object({ variantId: uuid, price: amount.nullable() }).strict())
      .min(1)
      .max(200),
  })
  .strict();
export type PriceListInput = z.infer<typeof priceListSchema>;
export type PriceListPatch = z.infer<typeof priceListPatch>;
export type PriceListItemsInput = z.infer<typeof priceListItemsSchema>;
