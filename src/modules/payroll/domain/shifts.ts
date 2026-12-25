/** Turno de un día: hora de entrada y, si se sabe, de salida (HH:MM, hora de la sede). */
export interface Shift {
  start: string;
  end?: string;
}

export interface ShiftPlan {
  /** Turnos por día de la semana (0 = domingo); los días que faltan son de descanso. */
  shifts: unknown;
  /** Entrada única de las fichas antiguas: aplica todos los días y no tiene salida. */
  shiftStart: string | null;
  lateToleranceMin: number;
}

const minutesOf = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number) as [number, number];
  return h * 60 + m;
};

/** Día de la semana (0 = domingo) de una fecha AAAA-MM-DD. */
export const weekdayOf = (day: string) =>
  new Date(`${day}T12:00:00Z`).getUTCDay();

const isShifts = (value: unknown): value is Record<string, Shift> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/** Turno que le toca ese día; `null` si descansa o no tiene turno. */
export function shiftOf(plan: ShiftPlan, weekday: number): Shift | null {
  if (isShifts(plan.shifts)) return plan.shifts[String(weekday)] ?? null;
  return plan.shiftStart ? { start: plan.shiftStart } : null;
}

/** Minutos de retraso: solo cuentan si pasan la tolerancia; sin turno nunca hay tardanza. */
export function lateMinutes(
  plan: ShiftPlan,
  weekday: number,
  checkInMinutes: number | null,
): number {
  const shift = shiftOf(plan, weekday);
  if (!shift || checkInMinutes === null) return 0;
  const delay = checkInMinutes - minutesOf(shift.start);
  return delay > plan.lateToleranceMin ? delay : 0;
}

/**
 * Minutos extra: lo trabajado después de la hora de salida del turno (si pasa la tolerancia),
 * o todo el día trabajado cuando el horario dice que descansaba. Sin salida marcada no hay extra.
 * `checkOutMinutes` puede pasar de 1440 si salió después de medianoche.
 */
export function overtimeMinutes(
  plan: ShiftPlan,
  weekday: number,
  checkInMinutes: number | null,
  checkOutMinutes: number | null,
): number {
  if (checkOutMinutes === null) return 0;
  const shift = shiftOf(plan, weekday);
  if (!shift) {
    // Con un horario definido, un día sin turno es de descanso: todo lo trabajado es extra.
    return isShifts(plan.shifts) && checkInMinutes !== null
      ? Math.max(0, checkOutMinutes - checkInMinutes)
      : 0;
  }
  if (!shift.end) return 0;
  const extra = checkOutMinutes - minutesOf(shift.end);
  return extra > plan.lateToleranceMin ? extra : 0;
}
