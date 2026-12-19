import { detectIntent } from '../../src/modules/whatsapp/services/whatsapp-inbound.service';

describe('detectIntent', () => {
  it.each([
    ['¿Cuánto debo?', 'DEBT'],
    ['mi saldo pendiente', 'DEBT'],
    ['CUANTO TENGO QUE PAGAR', 'DEBT'],
    ['cuál es mi deuda', 'DEBT'],
    ['mis puntos', 'POINTS'],
    ['Cuántos puntos tengo', 'POINTS'],
    ['ayuda', 'HELP'],
    ['Menú', 'HELP'],
  ])('«%s» es %s', (text, intent) => {
    expect(detectIntent(text)).toBe(intent);
  });

  it.each([
    'hola',
    'gracias!',
    'quiero 2 panes para mañana',
    'ok',
    'ayuda con mi pedido de ayer por favor',
  ])('«%s» no se responde', (text) => {
    expect(detectIntent(text)).toBeNull();
  });
});
