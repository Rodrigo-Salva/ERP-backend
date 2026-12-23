import { localClock, zonedTime } from '../../src/common/domain/time';

describe('Hora local de una sucursal', () => {
  it('lee día, minutos y día de la semana de un instante en su zona', () => {
    // 03:30 UTC del lunes 4 de enero es todavía el domingo 3, 22:30 en Lima (UTC-5).
    expect(
      localClock(new Date('2027-01-04T03:30:00Z'), 'America/Lima'),
    ).toEqual({ day: '2027-01-03', minutes: 22 * 60 + 30, weekday: 0 });
    expect(
      localClock(new Date('2027-01-04T15:05:00Z'), 'America/Lima'),
    ).toEqual({ day: '2027-01-04', minutes: 10 * 60 + 5, weekday: 1 });
  });

  it('convierte una hora local en su instante UTC y vuelve igual', () => {
    const at = zonedTime('America/Lima', '2027-01-06', '09:15');
    expect(at.toISOString()).toBe('2027-01-06T14:15:00.000Z');
    expect(localClock(at, 'America/Lima')).toEqual({
      day: '2027-01-06',
      minutes: 9 * 60 + 15,
      weekday: 3,
    });
  });

  it('respeta zonas con horario de verano', () => {
    // En enero Nueva York está en UTC-5; en julio, en UTC-4.
    expect(
      zonedTime('America/New_York', '2027-01-15', '09:00').toISOString(),
    ).toBe('2027-01-15T14:00:00.000Z');
    expect(
      zonedTime('America/New_York', '2027-07-15', '09:00').toISOString(),
    ).toBe('2027-07-15T13:00:00.000Z');
  });
});
