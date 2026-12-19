import { z } from 'zod';
import { uuid } from '../../../common/domain/input';

/** Pedido que arma un visitante del catálogo: solo productos y cantidades, nunca precios. */
export const publicOrderSchema = z
  .object({
    customerName: z.string().trim().min(2).max(120),
    phone: z
      .string()
      .trim()
      .regex(/^[+\d(][\d\s().-]{6,39}$/, 'Teléfono no válido'),
    note: z.string().trim().max(300).optional(),
    items: z
      .array(
        z
          .object({
            productId: uuid,
            quantity: z.number().int().min(1).max(99),
          })
          .strict(),
      )
      .min(1)
      .max(30),
  })
  .strict()
  .refine(
    (order) =>
      new Set(order.items.map((i) => i.productId)).size === order.items.length,
    'Un producto no puede repetirse',
  );
export type PublicOrderInput = z.infer<typeof publicOrderSchema>;
