import { z } from 'zod';
import { amount, label, reason, uuid } from '../../../common/domain/input';

export const registerSchema = z
  .object({ branchId: uuid, name: label })
  .strict();
export const openCashSchema = z
  .object({ cashRegisterId: uuid, opening: amount })
  .strict();
export const closeCashSchema = z
  .object({
    counted: amount,
    /** Cuántos billetes o monedas de cada valor: `{ "20": 3, "0.5": 4 }`. */
    denominations: z
      .record(
        z.string().regex(/^(0|[1-9]\d{0,5})(\.\d{1,2})?$/),
        z.number().int().min(0).max(100000),
      )
      .optional(),
  })
  .strict();
export const cashMovementSchema = z
  .object({ direction: z.enum(['IN', 'OUT']), amount, reason })
  .strict();
export const expenseSchema = z
  .object({
    branchId: uuid,
    categoryId: uuid,
    cashSessionId: uuid.optional(),
    amount,
    description: reason,
    occurredAt: z.iso.datetime({ offset: true }),
  })
  .strict();

export const recurringExpenseSchema = z
  .object({
    branchId: uuid,
    categoryId: uuid,
    description: reason,
    amount,
    dayOfMonth: z.number().int().min(1).max(31),
  })
  .strict();
export const registerRecurringSchema = z
  .object({ cashSessionId: uuid.optional() })
  .strict();
export type RecurringExpenseInput = z.infer<typeof recurringExpenseSchema>;
export type RegisterRecurringInput = z.infer<typeof registerRecurringSchema>;

export type RegisterInput = z.infer<typeof registerSchema>;
export type OpenCashInput = z.infer<typeof openCashSchema>;
export type CloseCashInput = z.infer<typeof closeCashSchema>;
export type CashMovementInput = z.infer<typeof cashMovementSchema>;
export type ExpenseInput = z.infer<typeof expenseSchema>;
