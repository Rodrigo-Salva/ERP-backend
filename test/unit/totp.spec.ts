import {
  base32Decode,
  base32Encode,
  codeAt,
  matchStep,
  stepOf,
} from '../../src/modules/auth/services/totp';

// Secreto de los vectores de la RFC 6238 ("12345678901234567890" en ASCII).
const SECRET = base32Encode(Buffer.from('12345678901234567890'));

describe('TOTP', () => {
  it('coincide con los vectores de la RFC 6238 (6 dígitos)', () => {
    expect(SECRET).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    expect(codeAt(SECRET, stepOf(new Date(59_000)))).toBe('287082');
    expect(codeAt(SECRET, stepOf(new Date(1_111_111_109_000)))).toBe('081804');
    expect(codeAt(SECRET, stepOf(new Date(2_000_000_000_000)))).toBe('279037');
  });

  it('codifica y decodifica base32', () => {
    const bytes = Buffer.from([0, 1, 2, 250, 251, 252, 253, 254, 255]);
    expect(base32Decode(base32Encode(bytes))).toEqual(bytes);
    expect(() => base32Decode('1!')).toThrow();
  });

  it('acepta un paso de tolerancia y rechaza el resto', () => {
    const now = new Date(1_700_000_000_000);
    const step = stepOf(now);
    expect(matchStep(SECRET, codeAt(SECRET, step), now, null)).toBe(step);
    expect(matchStep(SECRET, codeAt(SECRET, step - 1), now, null)).toBe(
      step - 1,
    );
    expect(matchStep(SECRET, codeAt(SECRET, step - 2), now, null)).toBeNull();
    expect(matchStep(SECRET, codeAt(SECRET, step + 2), now, null)).toBeNull();
  });

  it('no deja reutilizar un paso ya usado', () => {
    const now = new Date(1_700_000_000_000);
    const step = stepOf(now);
    const code = codeAt(SECRET, step);
    expect(matchStep(SECRET, code, now, step)).toBeNull();
    expect(matchStep(SECRET, code, now, step - 1)).toBe(step);
  });

  it('rechaza lo que no es un código de 6 dígitos', () => {
    const now = new Date(1_700_000_000_000);
    for (const bad of ['', '12345', '1234567', 'abcdef', '12 345'])
      expect(matchStep(SECRET, bad, now, null)).toBeNull();
  });
});
