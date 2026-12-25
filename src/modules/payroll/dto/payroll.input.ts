import { z } from 'zod';
import { amount, rate, uuid } from '../../../common/domain/input';

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Hora HH:MM');
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Mes AAAA-MM');
const note = z.string().trim().max(300);
/** Turnos por día de la semana (0 = domingo); los días que faltan son de descanso. */
const shifts = z
  .partialRecord(
    z.enum(['0', '1', '2', '3', '4', '5', '6']),
    z
      .object({ start: hhmm, end: hhmm.optional() })
      .strict()
      .refine(
        (s) => !s.end || s.start < s.end,
        'La salida debe ser posterior a la entrada',
      ),
  )
  .refine((s) => Object.keys(s).length > 0, 'Indica al menos un día');
/** Multiplicador de la hora extra (1.25 = 25 % más); 0 = no se pagan. */
const multiplier = z
  .string()
  .regex(/^\d{1,2}(\.\d{1,2})?$/)
  .refine((v) => Number(v) <= 10, 'Máximo 10');
const dailyHours = z
  .string()
  .regex(/^\d{1,2}(\.\d{1,2})?$/)
  .refine((v) => Number(v) >= 1 && Number(v) <= 24, 'Entre 1 y 24 horas');

export const employeeSchema = z
  .object({
    branchId: uuid,
    name: z.string().trim().min(1).max(160),
    phone: z.string().trim().max(40).nullable().optional(),
    position: z.string().trim().max(80).nullable().optional(),
    /** Sueldo mensual base. */
    baseSalary: amount,
    /** Hora de entrada del turno; con ella se miden las tardanzas. */
    shiftStart: hhmm.nullable().optional(),
    lateToleranceMin: z.number().int().min(0).max(120).optional(),
    /** % de comisión sobre lo que atiende o vende (0 = sin comisión). */
    /** Turnos por día; si se indica, reemplaza a la hora de entrada única. */
    shifts: shifts.nullable().optional(),
    overtimeMultiplier: multiplier.optional(),
    dailyHours: dailyHours.optional(),
    commissionRate: rate.optional(),
    /** Profesional de la agenda: cobra comisión por las citas que atiende. */
    professionalId: uuid.nullable().optional(),
    /** Usuario del sistema: cobra comisión por las ventas que registra. */
    userId: uuid.nullable().optional(),
  })
  .strict();
export const employeePatch = z
  .object({
    name: z.string().trim().min(1).max(160).optional(),
    phone: z.string().trim().max(40).nullable().optional(),
    position: z.string().trim().max(80).nullable().optional(),
    baseSalary: amount.optional(),
    shiftStart: hhmm.nullable().optional(),
    lateToleranceMin: z.number().int().min(0).max(120).optional(),
    shifts: shifts.nullable().optional(),
    overtimeMultiplier: multiplier.optional(),
    dailyHours: dailyHours.optional(),
    commissionRate: rate.optional(),
    professionalId: uuid.nullable().optional(),
    userId: uuid.nullable().optional(),
    archived: z.boolean().optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0);

export const dayQuery = z.object({ day: z.iso.date().optional() }).strict();
export const clockSchema = z.object({ employeeId: uuid }).strict();
export const markSchema = z
  .object({
    employeeId: uuid,
    day: z.iso.date(),
    status: z.enum(['PRESENT', 'ABSENT', 'JUSTIFIED']),
    /** Solo para "presente": horas locales de la sede. */
    checkIn: hhmm.optional(),
    checkOut: hhmm.optional(),
    note: note.optional(),
  })
  .strict()
  .refine(
    (m) => m.status === 'PRESENT' || (m.checkIn === undefined && !m.checkOut),
    'Solo una asistencia lleva horas',
  )
  .refine(
    (m) => !m.checkIn || !m.checkOut || m.checkIn < m.checkOut,
    'La salida debe ser posterior a la entrada',
  )
  .refine((m) => !m.checkOut || m.checkIn, 'Indica también la entrada');

export const monthQuery = z.object({ month }).strict();
export const adjustmentSchema = z
  .object({
    employeeId: uuid,
    month,
    kind: z.enum(['BONUS', 'ADVANCE', 'DEDUCTION']),
    amount: amount.refine((a) => /[1-9]/.test(a), 'Debe ser mayor que cero'),
    note: note.optional(),
  })
  .strict();
export const paySchema = z.object({ employeeId: uuid, month }).strict();

export type EmployeeInput = z.infer<typeof employeeSchema>;
export type EmployeePatch = z.infer<typeof employeePatch>;
export type DayQuery = z.infer<typeof dayQuery>;
export type ClockInput = z.infer<typeof clockSchema>;
export type MarkInput = z.infer<typeof markSchema>;
export type MonthQuery = z.infer<typeof monthQuery>;
export type AdjustmentInput = z.infer<typeof adjustmentSchema>;
export type PayInput = z.infer<typeof paySchema>;
