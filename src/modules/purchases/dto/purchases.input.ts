import { z } from 'zod';
import {
  amount,
  label,
  quantity,
  reason,
  uuid,
} from '../../../common/domain/input';
export const supplierSchema = z
  .object({
    name: label,
    email: z.email().max(254).nullable().optional(),
    phone: z.string().max(40).nullable().optional(),
    address: z.string().max(300).nullable().optional(),
    /** Días de plazo que da el proveedor para pagar una compra al crédito. */
    paymentTermDays: z.number().int().min(0).max(365).optional(),
  })
  .strict();
export const supplierPatch = supplierSchema
  .partial()
  .extend({ archived: z.boolean().optional() })
  .refine((v) => Object.keys(v).length > 0);
export const purchaseSchema = z
  .object({
    warehouseId: uuid,
    supplierId: uuid,
    notes: z.string().max(2000).optional(),
    lines: z
      .array(
        z
          .object({
            variantId: uuid,
            /** Si se compra por caja: cantidad y costo son por presentación. */
            presentationId: uuid.optional(),
            quantity,
            unitCost: amount,
          })
          .strict(),
      )
      .min(1)
      .max(100),
  })
  .strict();
export const receiptSchema = z
  .object({
    /** La mercadería queda debiéndose al proveedor. */
    credit: z.boolean().optional(),
    /** Fecha límite de pago; si falta, hoy más el plazo del proveedor. */
    dueOn: z.iso.date().optional(),
    lines: z
      .array(
        z
          .object({
            lineId: uuid,
            quantity,
            unitCost: amount,
            /** Fecha de vencimiento de lo recibido, si el producto vence. */
            expiresOn: z.iso.date().optional(),
          })
          .strict(),
      )
      .min(1)
      .max(100),
  })
  .strict();
export const supplierPaymentSchema = z
  .object({
    amount,
    /** Si el dinero sale de una caja abierta. */
    cashSessionId: uuid.optional(),
    note: z.string().trim().max(300).optional(),
  })
  .strict();
export const voidSupplierPaymentSchema = z
  .object({ cashSessionId: uuid.optional(), reason })
  .strict();
export const purchaseReturnSchema = z
  .object({
    reason,
    /** Caja donde entra el reembolso, si la devolución supera lo que se debe. */
    cashSessionId: uuid.optional(),
    lines: z
      .array(z.object({ lineId: uuid, quantity, unitCost: amount }).strict())
      .min(1)
      .max(100),
  })
  .strict();
export type PurchaseReturnInput = z.infer<typeof purchaseReturnSchema>;
export type SupplierPaymentInput = z.infer<typeof supplierPaymentSchema>;
export type VoidSupplierPaymentInput = z.infer<
  typeof voidSupplierPaymentSchema
>;
export type SupplierInput = z.infer<typeof supplierSchema>;
export type SupplierPatch = z.infer<typeof supplierPatch>;
export type PurchaseInput = z.infer<typeof purchaseSchema>;
export type ReceiptInput = z.infer<typeof receiptSchema>;
