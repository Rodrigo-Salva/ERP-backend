import { z } from 'zod';
import { amount, rate, uuid } from '../../../common/domain/input';

const name = z.string().trim().min(1).max(120);
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Hora HH:MM');
const note = z.string().trim().max(300);
const instant = z.iso.datetime({ offset: true });

export const serviceSchema = z
  .object({
    name,
    /** Minutos que dura; define cuánto bloquea la agenda. */
    durationMin: z.number().int().min(5).max(480),
    price: amount,
  })
  .strict();
export const servicePatch = serviceSchema
  .partial()
  .extend({ archived: z.boolean().optional() })
  .strict()
  .refine((v) => Object.keys(v).length > 0);

const workDays = z
  .array(z.number().int().min(0).max(6))
  .min(1)
  .max(7)
  .refine((d) => new Set(d).size === d.length, 'Días repetidos');
export const professionalSchema = z
  .object({
    branchId: uuid,
    name,
    phone: z.string().trim().max(40).nullable().optional(),
    workStart: hhmm.default('09:00'),
    workEnd: hhmm.default('18:00'),
    workDays: workDays.default([1, 2, 3, 4, 5, 6]),
  })
  .strict()
  .refine(
    (p) => p.workStart < p.workEnd,
    'La hora de salida debe ser posterior',
  );
export const professionalPatch = z
  .object({
    name: name.optional(),
    phone: z.string().trim().max(40).nullable().optional(),
    workStart: hhmm.optional(),
    workEnd: hhmm.optional(),
    workDays: workDays.optional(),
    archived: z.boolean().optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0);

export const appointmentSchema = z
  .object({
    customerId: uuid,
    professionalId: uuid,
    serviceId: uuid,
    startsAt: instant,
    note: note.optional(),
  })
  .strict();
export const rescheduleSchema = z
  .object({ startsAt: instant, professionalId: uuid.optional() })
  .strict();
export const cancelSchema = z.object({ reason: note.optional() }).strict();

export const appointmentQuery = z
  .object({
    branchId: uuid.optional(),
    professionalId: uuid.optional(),
    status: z
      .enum(['SCHEDULED', 'CONFIRMED', 'COMPLETED', 'CANCELLED', 'NO_SHOW'])
      .optional(),
    fromDay: z.iso.date(),
    toDay: z.iso.date(),
  })
  .strict()
  .refine((q) => q.fromDay <= q.toDay, 'El rango de días es inválido');
export const availabilityQuery = z
  .object({
    professionalId: uuid,
    serviceId: uuid,
    day: z.iso.date(),
    /** Al reprogramar, la cita que se mueve no bloquea su propio horario. */
    exceptId: uuid.optional(),
  })
  .strict();
export const chargeSchema = z
  .object({
    methodId: uuid,
    /** Monto recibido; por defecto, el total de la venta (en efectivo puede ser mayor y da vuelto). */
    amount: amount.optional(),
    /** Descuento en porcentaje sobre el servicio (se limita como en el punto de venta). */
    discountRate: rate.default('0'),
    /** Número de operación, si el medio de pago lo exige. */
    reference: z.string().trim().min(3).max(60).optional(),
    /** Caja abierta en la que se registra la venta. */
    cashSessionId: uuid,
  })
  .strict();
export const remindSchema = z.object({ day: z.iso.date().optional() }).strict();

export type ServiceInput = z.infer<typeof serviceSchema>;
export type ServicePatch = z.infer<typeof servicePatch>;
export type ProfessionalInput = z.infer<typeof professionalSchema>;
export type ProfessionalPatch = z.infer<typeof professionalPatch>;
export type AppointmentInput = z.infer<typeof appointmentSchema>;
export type RescheduleInput = z.infer<typeof rescheduleSchema>;
export type CancelInput = z.infer<typeof cancelSchema>;
export type AppointmentQuery = z.infer<typeof appointmentQuery>;
export type AvailabilityQuery = z.infer<typeof availabilityQuery>;
export type ChargeInput = z.infer<typeof chargeSchema>;
export type RemindInput = z.infer<typeof remindSchema>;
