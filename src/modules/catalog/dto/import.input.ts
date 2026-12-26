import { z } from 'zod';
import { rate, uuid } from '../../../common/domain/input';
import { MONEY_PATTERN, QUANTITY_PATTERN } from './catalog.input';

/** Máximo por archivo: cabe en el límite de la petición y en una sola transacción. */
export const MAX_IMPORT_ROWS = 300;

const money = z.string().regex(MONEY_PATTERN);
const quantity = z.string().regex(QUANTITY_PATTERN);

export const importRowSchema = z
  .object({
    name: z.string().trim().min(1).max(160),
    sku: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z0-9][A-Z0-9._-]{0,63}$/),
    barcode: z.string().trim().min(1).max(64).regex(/^\S+$/).optional(),
    category: z.string().trim().min(1).max(120).optional(),
    unit: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z0-9][A-Z0-9_-]{0,19}$/)
      .default('UND'),
    cost: money,
    price: money,
    lowStockThreshold: quantity.default('0'),
    initialStock: quantity.default('0'),
    /** Impuesto propio en %; sin valor usa el general de la tienda. */
    taxRate: rate.optional(),
  })
  .strict();

export const importSchema = z
  .object({
    /** Obligatorio si alguna fila trae stock inicial. */
    warehouseId: uuid.optional(),
    rows: z.array(importRowSchema).min(1).max(MAX_IMPORT_ROWS),
  })
  .strict();

export const bulkPriceSchema = z
  .object({
    categoryId: uuid.optional(),
    /** Porcentaje con signo: 5 sube un 5 %, -10 baja un 10 %. */
    percent: z
      .string()
      .regex(/^-?(0|[1-9]\d{0,2})(\.\d{1,2})?$/)
      .refine((v) => Number(v) >= -90 && Number(v) <= 500, 'Entre -90 y 500'),
    /** Múltiplo al que se redondea cada precio. */
    step: z.enum(['0.01', '0.10', '0.50', '1']).default('0.01'),
    preview: z.boolean().default(false),
  })
  .strict();
export type BulkPriceInput = z.infer<typeof bulkPriceSchema>;
export type ImportInput = z.infer<typeof importSchema>;
