import { z } from 'zod';
import { amount, label, rate, uuid } from '../../../common/domain/input';

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

export const promotionSchema = z
  .object({
    name: label.max(80),
    kind: z.enum(['PERCENT', 'BUY_X_PAY_Y', 'PRICE']),
    /** % de descuento (PERCENT). */
    percent: rate.optional(),
    /** «Lleva X, paga Y» (BUY_X_PAY_Y): X artículos al precio de Y. */
    buyQty: z.number().int().min(2).max(100).optional(),
    payQty: z.number().int().min(0).max(99).optional(),
    /** Precio especial por unidad (PRICE). */
    specialPrice: amount.optional(),
    validFrom: z.iso.date().optional(),
    validUntil: z.iso.date().optional(),
    /** Días de la semana (0 = domingo); vacío = todos. */
    weekdays: z.array(z.number().int().min(0).max(6)).max(7).default([]),
    startTime: hhmm.optional(),
    endTime: hhmm.optional(),
    variantIds: z.array(uuid).min(1).max(50),
  })
  .strict()
  .superRefine((v, ctx) => {
    const fail = (path: string, message: string) =>
      ctx.addIssue({ code: 'custom', path: [path], message });
    if (v.kind === 'PERCENT') {
      if (!v.percent || Number(v.percent) <= 0)
        fail('percent', 'Indica el porcentaje de descuento');
      if (v.buyQty !== undefined || v.payQty !== undefined || v.specialPrice)
        fail(
          'kind',
          'Un descuento en % no lleva cantidades ni precio especial',
        );
    }
    if (v.kind === 'BUY_X_PAY_Y') {
      if (v.buyQty === undefined || v.payQty === undefined)
        fail('buyQty', 'Indica cuántos lleva y cuántos paga');
      else if (v.payQty >= v.buyQty)
        fail('payQty', 'Debe pagar menos de los que lleva');
      if (v.percent || v.specialPrice)
        fail('kind', 'Lleva X paga Y no lleva porcentaje ni precio especial');
    }
    if (v.kind === 'PRICE') {
      if (v.specialPrice === undefined)
        fail('specialPrice', 'Indica el precio especial');
      if (v.percent || v.buyQty !== undefined || v.payQty !== undefined)
        fail('kind', 'Un precio especial no lleva porcentaje ni cantidades');
    }
    if (v.validFrom && v.validUntil && v.validFrom > v.validUntil)
      fail('validUntil', 'La fecha final es anterior a la inicial');
    if (!!v.startTime !== !!v.endTime)
      fail('startTime', 'Indica la hora de inicio y la de fin');
    if (new Set(v.variantIds).size !== v.variantIds.length)
      fail('variantIds', 'Un artículo no puede repetirse');
  });
export type PromotionInput = z.infer<typeof promotionSchema>;
