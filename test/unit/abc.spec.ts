import { classifyAbc } from '../../src/common/domain/abc';
import { Prisma } from '../../src/generated/prisma/client';

const item = (id: string, revenue: number) => ({
  id,
  revenue: new Prisma.Decimal(revenue),
});

describe('Clasificación ABC', () => {
  it('pone en A lo que hace el 80 %, en B el siguiente 15 % y en C el resto', () => {
    // Total 100: 60 + 25 → el segundo empieza en 60 % (A); 10 empieza en 85 % (B); 5 en 95 % (C).
    const result = classifyAbc([
      item('d', 5),
      item('a', 60),
      item('c', 10),
      item('b', 25),
    ]);
    expect(result.map((r) => [r.id, r.abc])).toEqual([
      ['a', 'A'],
      ['b', 'A'],
      ['c', 'B'],
      ['d', 'C'],
    ]);
    expect(result.map((r) => r.share.toString())).toEqual([
      '60',
      '25',
      '10',
      '5',
    ]);
  });

  it('el artículo que cruza el 80 % sigue siendo A', () => {
    const result = classifyAbc([item('a', 90), item('b', 10)]);
    expect(result.map((r) => r.abc)).toEqual(['A', 'B']);
  });

  it('ignora lo que no vendió y no falla sin datos', () => {
    expect(classifyAbc([item('x', 0)])).toEqual([]);
    expect(classifyAbc([])).toEqual([]);
  });
});
