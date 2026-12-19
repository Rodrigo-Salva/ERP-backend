import { z } from 'zod';
import { Prisma } from '../../../generated/prisma/client';
import { amount } from '../../../common/domain/input';

export const planSchema = z
  .object({
    installments: z
      .array(
        z
          .object({
            dueOn: z.iso.date(),
            amount: amount.refine((v) => Number(v) > 0, 'Debe ser mayor que 0'),
          })
          .strict(),
      )
      .min(1)
      .max(36),
  })
  .strict()
  .refine(
    (p) =>
      p.installments.every(
        (item, i) => i === 0 || p.installments[i - 1]!.dueOn < item.dueOn,
      ),
    'Las fechas deben ir en orden y sin repetirse',
  );
export type PlanInput = z.infer<typeof planSchema>;

export interface InstallmentStatus {
  dueOn: string;
  amount: string;
  status: 'PAID' | 'PENDING' | 'OVERDUE';
}

/**
 * Cuotas del plan con su estado: lo abonado desde que se creó el plan cubre las cuotas en
 * orden. `today` es AAAA-MM-DD; una cuota impaga cuya fecha ya pasó está vencida.
 */
export function installmentStatus(
  installments: Array<{ dueOn: string; amount: string }>,
  paidSincePlan: Prisma.Decimal,
  today: string,
): InstallmentStatus[] {
  let covered = new Prisma.Decimal(paidSincePlan);
  return installments.map((item) => {
    const due = new Prisma.Decimal(item.amount);
    if (covered.gte(due)) {
      covered = covered.minus(due);
      return { ...item, status: 'PAID' };
    }
    covered = new Prisma.Decimal(0);
    return { ...item, status: item.dueOn < today ? 'OVERDUE' : 'PENDING' };
  });
}
