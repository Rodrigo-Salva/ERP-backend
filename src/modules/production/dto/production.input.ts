import { z } from 'zod';
import { quantity, uuid } from '../../../common/domain/input';

const note = z.string().trim().max(300);

const ingredient = z.object({ variantId: uuid, quantity }).strict();
const ingredients = z
  .array(ingredient)
  .min(1)
  .max(50)
  .refine(
    (list) => new Set(list.map((i) => i.variantId)).size === list.length,
    'Un insumo no puede repetirse en la receta',
  );

export const recipeSchema = z
  .object({
    outputVariantId: uuid,
    /** Unidades del producto terminado que rinde una tanda. */
    yield: quantity,
    note: note.nullable().optional(),
    ingredients,
  })
  .strict()
  .refine(
    (r) => r.ingredients.every((i) => i.variantId !== r.outputVariantId),
    'El producto terminado no puede ser su propio insumo',
  );

export const recipePatch = z
  .object({
    yield: quantity.optional(),
    note: note.nullable().optional(),
    ingredients: ingredients.optional(),
    archived: z.boolean().optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0);

export const produceSchema = z
  .object({
    recipeId: uuid,
    warehouseId: uuid,
    /** Cuántas tandas de la receta se producen. */
    batches: quantity,
    note: note.optional(),
  })
  .strict();

export type RecipeInput = z.infer<typeof recipeSchema>;
export type RecipePatch = z.infer<typeof recipePatch>;
export type ProduceInput = z.infer<typeof produceSchema>;
