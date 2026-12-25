import {
  lateMinutes,
  overtimeMinutes,
  shiftOf,
  weekdayOf,
  type ShiftPlan,
} from '../../src/modules/payroll/domain/shifts';

const plan = (extra: Partial<ShiftPlan> = {}): ShiftPlan => ({
  shifts: {
    '1': { start: '08:00', end: '17:00' },
    '6': { start: '09:00', end: '13:00' },
  },
  shiftStart: null,
  lateToleranceMin: 10,
  ...extra,
});
const at = (h: number, m = 0) => h * 60 + m;

describe('turnos por día', () => {
  it('calcula el día de la semana de una fecha', () => {
    expect(weekdayOf('2026-12-28')).toBe(1); // lunes
    expect(weekdayOf('2026-12-27')).toBe(0); // domingo
  });

  it('cada día tiene su turno y los que faltan son de descanso', () => {
    expect(shiftOf(plan(), 1)).toEqual({ start: '08:00', end: '17:00' });
    expect(shiftOf(plan(), 6)).toEqual({ start: '09:00', end: '13:00' });
    expect(shiftOf(plan(), 3)).toBeNull();
  });

  it('una ficha antigua con solo entrada aplica todos los días y sin salida', () => {
    const legacy = plan({ shifts: null, shiftStart: '07:30' });
    expect(shiftOf(legacy, 0)).toEqual({ start: '07:30' });
    expect(shiftOf(legacy, 4)).toEqual({ start: '07:30' });
    expect(shiftOf(plan({ shifts: null, shiftStart: null }), 1)).toBeNull();
  });

  it('la tardanza se mide contra el turno de ese día y respeta la tolerancia', () => {
    expect(lateMinutes(plan(), 1, at(8, 10))).toBe(0); // justo en la tolerancia
    expect(lateMinutes(plan(), 1, at(8, 25))).toBe(25);
    expect(lateMinutes(plan(), 6, at(9, 25))).toBe(25); // sábado entra a las 9
    expect(lateMinutes(plan(), 6, at(8, 59))).toBe(0);
    expect(lateMinutes(plan(), 3, at(11))).toBe(0); // descansa: no hay tardanza
    expect(lateMinutes(plan(), 1, null)).toBe(0);
  });

  it('la hora extra cuenta lo que pasa de la salida, más allá de la tolerancia', () => {
    expect(overtimeMinutes(plan(), 1, at(8), at(17, 10))).toBe(0);
    expect(overtimeMinutes(plan(), 1, at(8), at(17, 45))).toBe(45);
    expect(overtimeMinutes(plan(), 1, at(8), at(16))).toBe(0); // salió antes
    expect(overtimeMinutes(plan(), 1, at(8), at(24 + 1, 30))).toBe(8 * 60 + 30); // pasó la medianoche
    expect(overtimeMinutes(plan(), 1, at(8), null)).toBe(0); // sin salida marcada
  });

  it('trabajar un día de descanso es todo extra, pero solo si hay horario definido', () => {
    expect(overtimeMinutes(plan(), 3, at(9), at(14))).toBe(300);
    expect(overtimeMinutes(plan(), 3, null, at(14))).toBe(0);
    const legacy = plan({ shifts: null, shiftStart: '08:00' });
    expect(overtimeMinutes(legacy, 1, at(8), at(20))).toBe(0); // sin hora de salida no se sabe
    expect(
      overtimeMinutes(
        plan({ shifts: null, shiftStart: null }),
        3,
        at(9),
        at(14),
      ),
    ).toBe(0);
  });
});
