import { z } from 'zod';
import { amount, uuid } from '../../../common/domain/input';
import { saleSchema } from './sales.input';

export const layawaySchema = z
  .object({
    warehouseId: uuid,
    /** Caja abierta donde entra el adelanto. */
    cashSessionId: uuid,
    customerId: uuid,
    note: z.string().trim().max(300).optional(),
    /** Día en que se espera que lo recoja (AAAA-MM-DD). */
    dueDate: z.iso.date().optional(),
    /** Pedido a domicilio: dirección de entrega. */
    delivery: z
      .object({ address: z.string().trim().min(5).max(300) })
      .strict()
      .optional(),
    lines: saleSchema.shape.lines,
    deposit: z.object({ methodId: uuid, amount }).strict().optional(),
  })
  .strict();
export const layawayDepositSchema = z
  .object({ methodId: uuid, amount, cashSessionId: uuid })
  .strict();
/** Al cancelar se devuelve lo adelantado: indica por qué medio y desde qué caja. */
export const layawayCancelSchema = z
  .object({ methodId: uuid.optional(), cashSessionId: uuid.optional() })
  .strict();
export type LayawayInput = z.infer<typeof layawaySchema>;
export type LayawayDepositInput = z.infer<typeof layawayDepositSchema>;
export type LayawayCancelInput = z.infer<typeof layawayCancelSchema>;
