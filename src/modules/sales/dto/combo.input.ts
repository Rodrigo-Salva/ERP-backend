import { z } from 'zod';
import { amount, label, quantity, uuid } from '../../../common/domain/input';

export const comboSchema = z
  .object({
    name: label,
    /** Lo que cuesta el conjunto completo. */
    price: amount,
    items: z
      .array(z.object({ variantId: uuid, quantity }).strict())
      .min(2)
      .max(10),
  })
  .strict()
  .refine(
    (v) => new Set(v.items.map((i) => i.variantId)).size === v.items.length,
    'Un artículo no puede repetirse en el combo',
  );
export type ComboInput = z.infer<typeof comboSchema>;
