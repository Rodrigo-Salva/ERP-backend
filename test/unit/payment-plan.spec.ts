import { Prisma } from '../../src/generated/prisma/client';
import {
  installmentStatus,
  planSchema,
} from '../../src/modules/customers/dto/payment-plan.input';

const plan = [
  { dueOn: '2026-12-01', amount: '10' },
  { dueOn: '2026-12-15', amount: '10' },
  { dueOn: '2027-01-01', amount: '10' },
];
const D = (v: string) => new Prisma.Decimal(v);

describe('Cuotas', () => {
  it('sin abonos, vence lo que ya pasó y lo demás queda pendiente', () => {
    expect(
      installmentStatus(plan, D('0'), '2026-12-10').map((i) => i.status),
    ).toEqual(['OVERDUE', 'PENDING', 'PENDING']);
  });

  it('lo abonado cubre las cuotas en orden', () => {
    expect(
      installmentStatus(plan, D('10'), '2026-12-20').map((i) => i.status),
    ).toEqual(['PAID', 'OVERDUE', 'PENDING']);
    expect(
      installmentStatus(plan, D('25'), '2026-12-20').map((i) => i.status),
    ).toEqual(['PAID', 'PAID', 'PENDING']);
    expect(
      installmentStatus(plan, D('30'), '2026-12-20').every(
        (i) => i.status === 'PAID',
      ),
    ).toBe(true);
  });

  it('un abono parcial no cubre la cuota siguiente', () => {
    expect(installmentStatus(plan, D('9.99'), '2026-11-01')[0]!.status).toBe(
      'PENDING',
    );
  });

  it('valida fechas en orden, importes y cantidad', () => {
    const ok = { installments: [plan[0], plan[1]] };
    expect(planSchema.safeParse(ok).success).toBe(true);
    expect(
      planSchema.safeParse({ installments: [plan[1], plan[0]] }).success,
    ).toBe(false);
    expect(
      planSchema.safeParse({ installments: [plan[0], plan[0]] }).success,
    ).toBe(false);
    expect(
      planSchema.safeParse({
        installments: [{ dueOn: '2026-12-01', amount: '0' }],
      }).success,
    ).toBe(false);
    expect(planSchema.safeParse({ installments: [] }).success).toBe(false);
  });
});
