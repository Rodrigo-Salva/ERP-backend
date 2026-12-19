import type {
  CashProjectionResult,
  ProfitabilityResult,
} from '../services/profitability.service';
import type { Sheet } from './report-workbook';

const num = (value: unknown): number | null =>
  value === null || value === undefined
    ? null
    : Number((value as { toString(): string }).toString());

const columns = (first: string) =>
  [
    { header: first, key: 'name', width: 34, kind: 'text' },
    { header: 'Ventas', key: 'sales', width: 10, kind: 'int' },
    { header: 'Ingresos', key: 'revenue', width: 16, kind: 'money' },
    { header: 'Ganancia', key: 'profit', width: 16, kind: 'money' },
    { header: 'Margen %', key: 'margin', width: 12, kind: 'text' },
  ] as const;

type Line = {
  sales: number;
  revenue: unknown;
  profit: unknown;
  margin: unknown;
};
const row = (name: string, r: Line) => ({
  name,
  sales: r.sales,
  revenue: num(r.revenue),
  profit: num(r.profit),
  margin: `${Number(r.margin).toFixed(1)} %`,
});

/** Hojas de rentabilidad: una por categoría y otra por cliente. */
export function profitabilitySheets(result: ProfitabilityResult): Sheet[] {
  return [
    {
      name: 'Categorías',
      title: `Rentabilidad por categoría (últimos ${result.days} días)`,
      columns: [...columns('Categoría')],
      rows: result.categories.map((c) => row(c.category, c)),
    },
    {
      name: 'Clientes',
      title: `Rentabilidad por cliente (últimos ${result.days} días)`,
      columns: [...columns('Cliente')],
      rows: result.customers.map((c) => row(c.name, c)),
    },
  ];
}

/** Hoja de la proyección de caja a 30 días. */
export function projectionSheets(result: CashProjectionResult): Sheet[] {
  const line = (concepto: string, valor: unknown) => ({
    concepto,
    valor: num(valor),
  });
  return [
    {
      name: 'Proyección',
      title: 'Proyección de caja a 30 días (estimación, no descuenta compras)',
      columns: [
        { header: 'Concepto', key: 'concepto', width: 46, kind: 'text' },
        { header: 'Valor', key: 'valor', width: 20, kind: 'money' },
      ],
      rows: [
        line('En cajas abiertas', result.inOpenDrawers),
        line('Te deben los clientes', result.receivables),
        line('Gastos fijos por pagar este mes', result.fixedExpensesPending),
        line('Gastos fijos del mes', result.fixedExpensesMonthly),
        line('Venta diaria promedio', result.dailySalesAverage),
        line('Venta esperada en 30 días', result.expectedSales30d),
        line(
          'Venta esperada menos gastos fijos',
          result.expectedAfterFixedExpenses,
        ),
      ],
    },
  ];
}
