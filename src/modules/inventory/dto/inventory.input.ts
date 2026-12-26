import { z } from 'zod';
import { amount, quantity, reason, uuid } from '../../../common/domain/input';
export const adjustmentSchema = z
  .object({
    warehouseId: uuid,
    variantId: uuid,
    delta: z.string().regex(/^-?(0|[1-9]\d{0,11})(\.\d{1,3})?$/),
    unitCost: amount.optional(),
    reason,
  })
  .strict();
export const transferSchema = z
  .object({
    sourceWarehouseId: uuid,
    targetWarehouseId: uuid,
    reason,
    lines: z
      .array(z.object({ variantId: uuid, quantity }).strict())
      .min(1)
      .max(100),
  })
  .strict();
/** Recepción: si no se indican líneas se recibe todo lo enviado. */
export const receiveSchema = z
  .object({
    lines: z
      .array(
        z
          .object({
            variantId: uuid,
            /** Unidades que llegaron (0 si no llegó nada); no puede pasar de lo enviado. */
            received: z.string().regex(/^(0|[1-9]\d{0,11})(\.\d{1,3})?$/),
          })
          .strict(),
      )
      .max(100)
      .optional(),
  })
  .strict();
export type ReceiveInput = z.infer<typeof receiveSchema>;
const counted = z.string().regex(/^(0|[1-9]\d{0,11})(\.\d{1,3})?$/);
export const countSchema = z
  .object({
    warehouseId: uuid,
    reason,
    lines: z
      .array(
        z
          .object({
            variantId: uuid,
            /** Existencias que se veían al contar. */
            expected: z.string().regex(/^-?(0|[1-9]\d{0,11})(\.\d{1,3})?$/),
            counted,
          })
          .strict(),
      )
      .min(1)
      .max(200),
  })
  .strict();
export type CountInput = z.infer<typeof countSchema>;
export const restockSchema = z
  .object({
    warehouseId: uuid,
    /** Ventas de cuántos días se quieren cubrir. */
    days: z.coerce.number().int().min(1).max(180).default(30),
  })
  .strict();
export const expiringSchema = z
  .object({
    days: z.coerce.number().int().min(0).max(365).default(30),
    branchId: uuid.optional(),
  })
  .strict();
export const expirySchema = z
  .object({
    warehouseId: uuid,
    variantId: uuid,
    quantity,
    expiresOn: z.iso.date(),
  })
  .strict();
export const writeOffSchema = z
  .object({ reason: z.string().trim().min(3).max(200).optional() })
  .strict();
export type WriteOffInput = z.infer<typeof writeOffSchema>;
export type ExpiringQuery = z.infer<typeof expiringSchema>;
export type ExpiryInput = z.infer<typeof expirySchema>;
export type RestockQuery = z.infer<typeof restockSchema>;
export type AdjustmentInput = z.infer<typeof adjustmentSchema>;
export type TransferInput = z.infer<typeof transferSchema>;
export interface TransferLine {
  variantId: string;
  quantity: string;
  unitCost?: string;
  /** Solo tras recibir: lo que llegó y lo que faltó (vuelve al almacén de origen). */
  received?: string;
  missing?: string;
}
