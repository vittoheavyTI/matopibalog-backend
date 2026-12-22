import { describe, expect, it } from 'vitest';
import { senhaValida } from './senha';
describe('senha padrão', () => {
  it('alfanumérica mínimo 8 sem símbolo/maiúscula obrigatórios', () => {
    expect(senhaValida('abc12345')).toBe(true);
    expect(senhaValida('abcdefgh')).toBe(false);
    expect(senhaValida('12345678')).toBe(false);
    expect(senhaValida('abc123')).toBe(false);
  });
});
