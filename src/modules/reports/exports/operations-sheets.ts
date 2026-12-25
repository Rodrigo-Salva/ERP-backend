import type { Sheet } from './report-workbook';

const num = (value: unknown): number | null =>
  value === null || value === undefined
    ? null
    : Number((value as { toString(): string }).toString());

export interface PayrollSheetInput {
  month: string;
  items: Array<{
    name: string;
    position: string | null;
    baseSalary: unknown;
    presentDays: number;
    justifiedDays: number;
    absentDays: number;
    lateDays: number;
    lateMinutes: number;
    absenceDiscount: unknown;
    bonuses: unknown;
    commission: unknown;
    overtimeMinutes: number;
    overtime: unknown;
    advances: unknown;
    deductions: unknown;
    net: unknown;
    paidAt: Date | null;
  }>;
}

/** Planilla del mes: una fila por persona, con lo que se le paga o se le pagó. */
export function payrollSheets(sheet: PayrollSheetInput): Sheet[] {
  const money = (header: string, key: string) =>
    ({ header, key, width: 15, kind: 'money' }) as const;
  const int = (header: string, key: string) =>
    ({ header, key, width: 11, kind: 'int' }) as const;
  return [
    {
      name: 'Planilla',
      title: `Planilla de sueldos ${sheet.month}`,
      columns: [
        { header: 'Persona', key: 'name', width: 30, kind: 'text' },
        { header: 'Cargo', key: 'position', width: 20, kind: 'text' },
        money('Sueldo base', 'baseSalary'),
        int('Presentes', 'presentDays'),
        int('Justificados', 'justifiedDays'),
        int('Faltas', 'absentDays'),
        int('Tardanzas', 'lateDays'),
        int('Min. tarde', 'lateMinutes'),
        money('Descuento faltas', 'absenceDiscount'),
        money('Bonos', 'bonuses'),
        money('Comisión', 'commission'),
        int('Min. extra', 'overtimeMinutes'),
        money('Pago horas extra', 'overtime'),
        money('Adelantos', 'advances'),
        money('Otros descuentos', 'deductions'),
        money('A pagar', 'net'),
        { header: 'Pagado', key: 'paidAt', width: 18, kind: 'datetime' },
      ],
      rows: sheet.items.map((i) => ({
        name: i.name,
        position: i.position ?? '',
        baseSalary: num(i.baseSalary),
        presentDays: i.presentDays,
        justifiedDays: i.justifiedDays,
        absentDays: i.absentDays,
        lateDays: i.lateDays,
        lateMinutes: i.lateMinutes,
        absenceDiscount: num(i.absenceDiscount),
        bonuses: num(i.bonuses),
        commission: num(i.commission),
        overtimeMinutes: i.overtimeMinutes,
        overtime: num(i.overtime),
        advances: num(i.advances),
        deductions: num(i.deductions),
        net: num(i.net),
        paidAt: i.paidAt,
      })),
      totals: {
        baseSalary: sum(sheet.items, 'baseSalary'),
        absenceDiscount: sum(sheet.items, 'absenceDiscount'),
        bonuses: sum(sheet.items, 'bonuses'),
        commission: sum(sheet.items, 'commission'),
        overtime: sum(sheet.items, 'overtime'),
        advances: sum(sheet.items, 'advances'),
        deductions: sum(sheet.items, 'deductions'),
        net: sum(sheet.items, 'net'),
      },
    },
  ];
}

function sum(
  items: PayrollSheetInput['items'],
  key:
    | 'baseSalary'
    | 'absenceDiscount'
    | 'bonuses'
    | 'commission'
    | 'overtime'
    | 'advances'
    | 'deductions'
    | 'net',
) {
  return items.reduce((total, i) => total + (num(i[key]) ?? 0), 0);
}

const STATUS: Record<string, string> = {
  SCHEDULED: 'Agendada',
  CONFIRMED: 'Confirmada',
  COMPLETED: 'Atendida',
  CANCELLED: 'Cancelada',
  NO_SHOW: 'No asistió',
};

export interface AppointmentRow {
  startsAt: Date;
  endsAt: Date;
  customerName: string;
  customerPhone: string | null;
  professionalName: string;
  serviceName: string;
  status: string;
  price: unknown;
  paidAmount: unknown;
  paymentMethodName: string | null;
  cancelReason: string | null;
}

/** Citas del rango y cuánto cobró cada profesional por las atendidas. */
export function appointmentSheets(items: AppointmentRow[]): Sheet[] {
  const byProfessional = new Map<
    string,
    { done: number; charged: number; cancelled: number; noShow: number }
  >();
  for (const a of items) {
    const line = byProfessional.get(a.professionalName) ?? {
      done: 0,
      charged: 0,
      cancelled: 0,
      noShow: 0,
    };
    if (a.status === 'COMPLETED') line.done += 1;
    if (a.status === 'CANCELLED') line.cancelled += 1;
    if (a.status === 'NO_SHOW') line.noShow += 1;
    line.charged += num(a.paidAmount) ?? 0;
    byProfessional.set(a.professionalName, line);
  }
  return [
    {
      name: 'Citas',
      title: 'Reporte de citas',
      columns: [
        { header: 'Inicio', key: 'startsAt', width: 18, kind: 'datetime' },
        { header: 'Fin', key: 'endsAt', width: 18, kind: 'datetime' },
        { header: 'Cliente', key: 'customerName', width: 28, kind: 'text' },
        { header: 'Teléfono', key: 'customerPhone', width: 16, kind: 'text' },
        {
          header: 'Profesional',
          key: 'professionalName',
          width: 24,
          kind: 'text',
        },
        { header: 'Servicio', key: 'serviceName', width: 26, kind: 'text' },
        { header: 'Estado', key: 'status', width: 13, kind: 'text' },
        { header: 'Precio', key: 'price', width: 14, kind: 'money' },
        { header: 'Cobrado', key: 'paidAmount', width: 14, kind: 'money' },
        { header: 'Medio de pago', key: 'method', width: 18, kind: 'text' },
        {
          header: 'Motivo de cancelación',
          key: 'cancelReason',
          width: 30,
          kind: 'text',
        },
      ],
      rows: items.map((a) => ({
        startsAt: a.startsAt,
        endsAt: a.endsAt,
        customerName: a.customerName,
        customerPhone: a.customerPhone ?? '',
        professionalName: a.professionalName,
        serviceName: a.serviceName,
        status: STATUS[a.status] ?? a.status,
        price: num(a.price),
        paidAmount: num(a.paidAmount),
        method: a.paymentMethodName ?? '',
        cancelReason: a.cancelReason ?? '',
      })),
      totals: {
        price: items.reduce(
          (t, a) => t + (a.status === 'COMPLETED' ? (num(a.price) ?? 0) : 0),
          0,
        ),
        paidAmount: items.reduce((t, a) => t + (num(a.paidAmount) ?? 0), 0),
      },
      totalsLabel: 'Total (precio solo de atendidas)',
    },
    {
      name: 'Por profesional',
      title: 'Citas por profesional',
      columns: [
        { header: 'Profesional', key: 'name', width: 28, kind: 'text' },
        { header: 'Atendidas', key: 'done', width: 12, kind: 'int' },
        { header: 'Canceladas', key: 'cancelled', width: 12, kind: 'int' },
        { header: 'No asistió', key: 'noShow', width: 12, kind: 'int' },
        { header: 'Cobrado', key: 'charged', width: 16, kind: 'money' },
      ],
      rows: [...byProfessional.entries()]
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([name, line]) => ({ name, ...line })),
    },
  ];
}
