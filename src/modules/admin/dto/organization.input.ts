import { z } from 'zod';
import { amount, label, rate, uuid } from '../../../common/domain/input';

/** Código corto en mayúsculas (sucursales, almacenes y métodos de pago). */
export const code = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9][A-Z0-9_-]{0,19}$/);

export const organizationSchema = z
  .object({
    name: label,
    currency: z.string().regex(/^[A-Z]{3}$/),
    locale: z.string().min(2).max(35),
    timeZone: z.string().min(1).max(80),
  })
  .strict();
export const settingsSchema = organizationSchema
  .partial()
  .extend({
    moneyPrecision: z.number().int().min(0).max(4).optional(),
    taxRate: rate.optional(),
    taxIncluded: z.boolean().optional(),
    discountLimit: rate.optional(),
    /** % de lo que compra el cliente que le queda como saldo; 0 = apagado. */
    loyaltyRate: rate.optional(),
    /** Niveles de fidelización: al gastar `minSpent` el cliente gana `rate` % en vez de la tasa base. */
    loyaltyTiers: z
      .array(z.object({ name: label, minSpent: amount, rate }).strict())
      .max(5)
      .refine(
        (tiers) =>
          new Set(tiers.map((t) => Number(t.minSpent))).size === tiers.length,
        'Dos niveles no pueden pedir el mismo gasto',
      )
      .optional(),
    /** Meta de ventas por día; null la quita. */
    /** Enlace del catálogo público (minúsculas, números y guiones); null lo apaga. */
    catalogSlug: z
      .string()
      .regex(/^[a-z0-9][a-z0-9-]{2,39}$/)
      .nullable()
      .optional(),
    dailyGoal: amount
      .refine((value) => Number(value) > 0)
      .nullable()
      .optional(),
    /** Meta de ventas del mes; null la quita. */
    monthlyGoal: amount
      .refine((value) => Number(value) > 0)
      .nullable()
      .optional(),
    /** Avisar al cliente por WhatsApp cuando su pedido sale (si él lo aceptó). */
    whatsappOrderUpdates: z.boolean().optional(),
    /** Permitir enviar recordatorios de deuda por WhatsApp. */
    whatsappDebtReminders: z.boolean().optional(),
    /** Enviar la boleta por WhatsApp a quien compra (si aceptó los avisos). */
    whatsappReceipts: z.boolean().optional(),
    /** Avisar al dueño por WhatsApp (caja con diferencia, stock bajo). */
    whatsappOwnerAlerts: z.boolean().optional(),
    whatsappOwnerPhone: z.string().trim().min(8).max(40).nullable().optional(),
    allowNegativeStock: z.boolean().optional(),
    /** Rechazar la venta de un artículo con unidades vencidas sin dar de baja. */
    blockExpiredSales: z.boolean().optional(),
    receiptPrefix: code.refine((value) => value.length <= 12).optional(),
  })
  .refine((v) => Object.keys(v).length > 0);
export const branchSchema = z
  .object({
    name: label,
    code,
    address: z.string().max(300).nullable().optional(),
    timeZone: z.string().min(1).max(80),
  })
  .strict();
export const branchPatch = branchSchema
  .partial()
  .extend({ archived: z.boolean().optional() })
  .refine((v) => Object.keys(v).length > 0);
export const warehouseSchema = z
  .object({ branchId: uuid, name: label, code })
  .strict();

export type OrganizationInput = z.infer<typeof organizationSchema>;
export type SettingsInput = z.infer<typeof settingsSchema>;
export type BranchInput = z.infer<typeof branchSchema>;
export type BranchPatch = z.infer<typeof branchPatch>;
export type WarehouseInput = z.infer<typeof warehouseSchema>;
