import { z } from 'zod';
import { amount, quantity } from '../../../common/domain/input';

export const variantSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    sku: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z0-9][A-Z0-9._-]{0,63}$/),
    barcode: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .regex(/^\S+$/)
      .nullable()
      .optional(),
    price: amount,
    cost: amount,
    /** Precio por unidad a partir de `wholesaleMinQty`; ambos o ninguno. */
    wholesalePrice: amount.nullable().optional(),
    wholesaleMinQty: quantity.nullable().optional(),
    /** "`promoQty` unidades por `promoPrice`"; ambos o ninguno. */
    promoPrice: amount.nullable().optional(),
    promoQty: quantity
      .refine((v) => Number(v) > 1, 'La promoción es desde 2 unidades')
      .nullable()
      .optional(),
  })
  .strict();
export const variantPatch = variantSchema
  .partial()
  .extend({
    archived: z.boolean().optional(),
    favorite: z.boolean().optional(),
  })
  .refine((v) => Object.keys(v).length > 0);

export type VariantInput = z.infer<typeof variantSchema>;
export type VariantPatch = z.infer<typeof variantPatch>;
export const presentationSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    /** Unidades de la variante que contiene (p. ej. 12). */
    factor: z.string().regex(/^(0|[1-9]\d{0,8})(\.\d{1,3})?$/),
    price: amount,
    barcode: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .regex(/^\S+$/)
      .nullable()
      .optional(),
  })
  .strict();
/** El factor no cambia: las ventas hechas lo usan para devolver el stock. */
export const presentationPatch = presentationSchema
  .omit({ factor: true })
  .partial()
  .extend({ archived: z.boolean().optional() })
  .refine((v) => Object.keys(v).length > 0);
export type PresentationInput = z.infer<typeof presentationSchema>;
export type PresentationPatch = z.infer<typeof presentationPatch>;
