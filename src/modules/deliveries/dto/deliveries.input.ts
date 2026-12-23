import { z } from 'zod';
import { label, reason, uuid } from '../../../common/domain/input';

export const courierSchema = z
  .object({
    name: label,
    phone: z.string().trim().max(40).nullable().optional(),
  })
  .strict();
export const courierPatch = courierSchema
  .partial()
  .extend({ archived: z.boolean().optional() })
  .strict()
  .refine((v) => Object.keys(v).length > 0);

/** Pedidos a domicilio abiertos; se pueden filtrar por etapa, repartidor o sucursal. */
export const deliveryQuery = z
  .object({
    branchId: uuid.optional(),
    courierId: uuid.optional(),
    stage: z.enum(['PENDING', 'ASSIGNED', 'ON_THE_WAY']).optional(),
  })
  .strict();
export const assignSchema = z.object({ courierId: uuid }).strict();
export const failSchema = z.object({ reason }).strict();

export type CourierInput = z.infer<typeof courierSchema>;
export type CourierPatch = z.infer<typeof courierPatch>;
export type DeliveryQuery = z.infer<typeof deliveryQuery>;
export type AssignInput = z.infer<typeof assignSchema>;
export type FailInput = z.infer<typeof failSchema>;
