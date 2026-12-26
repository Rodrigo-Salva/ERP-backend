import { z } from 'zod';
import {
  amount,
  quantity,
  rate,
  reason,
  uuid,
} from '../../../common/domain/input';
const saleBase = z
  .object({
    warehouseId: uuid,
    cashSessionId: uuid,
    customerId: uuid.optional(),
    lines: z
      .array(
        z
          .object({
            variantId: uuid,
            presentationId: uuid.optional(),
            quantity,
            discountRate: rate.default('0'),
          })
          .strict(),
      )
      .min(1)
      .max(100),
  })
  .strict();
/** PIN de encargado: 4 a 8 dígitos. */
export const approvalPin = z.string().regex(/^\d{4,8}$/);
export const saleSchema = saleBase.extend({
  /** Código de cupón: da su % de descuento en toda la venta. */
  couponCode: z.string().trim().max(30).optional(),
  /** Descuento de monto fijo sobre toda la venta (se reparte entre las líneas). */
  totalDiscount: amount.optional(),
  /** Cotización de la que sale esta venta; queda aceptada al cobrarla. */
  quoteId: uuid.optional(),
  /** PIN de un encargado que aprueba un descuento que el cajero no puede dar solo. */
  approvalPin: approvalPin.optional(),
});
export const quoteSchema = saleBase
  .omit({ cashSessionId: true })
  .extend({ validDays: z.number().int().min(1).max(90).default(7) });
export type QuoteInput = z.infer<typeof quoteSchema>;
export const confirmSchema = z
  .object({
    payments: z
      .array(
        z
          .object({
            methodId: uuid,
            amount,
            /** Número de operación, si el método lo exige. */
            reference: z.string().trim().min(3).max(60).optional(),
          })
          .strict(),
      )
      .max(10),
    /** Lo que no cubran los pagos queda como deuda del cliente de la venta. */
    credit: z.boolean().optional(),
    /** Cuánto del saldo de puntos del cliente se usa en esta venta. */
    rewards: amount.optional(),
    /** Tarjeta de regalo (por su código) y cuánto de su saldo se usa en esta venta. */
    giftCard: z
      .object({ code: z.string().trim().min(4).max(24), amount })
      .strict()
      .optional(),
    /** Separado que se entrega con esta venta: su adelanto cuenta como pago. */
    layawayId: uuid.optional(),
    /** Propina que deja el cliente; se paga en el momento y no cuenta como venta. */
    tip: amount.optional(),
    /** Total mostrado al cobrar; si el calculado difiere, no se confirma. */
    expectedTotal: amount.optional(),
  })
  .strict()
  .refine(
    (v) =>
      v.credit ||
      v.giftCard ||
      (v.rewards && Number(v.rewards) > 0) ||
      v.payments.length > 0,
    'Indica al menos un pago',
  );
export const returnSchema = z
  .object({
    methodId: uuid,
    cashSessionId: uuid.optional(),
    reason,
    approvalPin: approvalPin.optional(),
    lines: z
      .array(
        z.object({ lineId: uuid, quantity, restock: z.boolean() }).strict(),
      )
      .min(1)
      .max(100),
  })
  .strict();
export const cancelSchema = z
  .object({
    reason,
    methodId: uuid.optional(),
    cashSessionId: uuid.optional(),
    restock: z.boolean().optional(),
    approvalPin: approvalPin.optional(),
  })
  .strict();
export type SaleInput = z.infer<typeof saleSchema>;
export type ConfirmInput = z.infer<typeof confirmSchema>;
export type ReturnInput = z.infer<typeof returnSchema>;
export type CancelInput = z.infer<typeof cancelSchema>;
