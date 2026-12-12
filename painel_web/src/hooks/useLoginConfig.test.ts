import { beforeEach, describe, expect, it } from 'vitest';
import {
  configLoginEfetiva, normalizarLoginDispositivos, readBaseFromLS, readFromLS, writeToLS,
} from './useLoginConfig';

describe('login independente por aparelho', () => {
  beforeEach(() => localStorage.clear());

  it('celular/tablet herdam a base e só sobrescrevem as diferenças', () => {
    writeToLS({
      loginTemplate: 'moderno',
      cardOffsetX: 40,
      loginDispositivos: {
        celular: { loginTemplate: 'minimalista', cardOpacity: 80 },
        tablet: { cardOffsetX: -20 },
      },
    });
    const base = readBaseFromLS();
    expect(base.loginTemplate).toBe('moderno');
    expect(configLoginEfetiva(base, 'desktop').loginTemplate).toBe('moderno');
    const celular = readFromLS('celular');
    expect(celular.loginTemplate).toBe('minimalista');
    expect(celular.cardOpacity).toBe(80);
    expect(celular.cardOffsetX).toBe(40); // herdado do Computador
    const tablet = readFromLS('tablet');
    expect(tablet.cardOffsetX).toBe(-20);
    expect(tablet.loginTemplate).toBe('moderno'); // herdado
  });

  it('normalização descarta imagens, campos desconhecidos e objetos', () => {
    expect(normalizarLoginDispositivos({
      celular: { loginLogo: 'data:image/png;base64,x', loginBg: 'x', foo: 1, cardOpacity: { a: 1 }, footerText: 'Oi' },
      desktop: { cardOpacity: 10 },
    })).toEqual({ celular: { footerText: 'Oi' } });
    expect(normalizarLoginDispositivos(null)).toEqual({});
    expect(normalizarLoginDispositivos('lixo')).toEqual({});
  });

  it('sem diferenças salvas, todo aparelho usa a base (config antiga intacta)', () => {
    writeToLS({ loginTemplate: 'bold' });
    expect(readFromLS('celular').loginTemplate).toBe('bold');
    expect(readFromLS('tablet').loginTemplate).toBe('bold');
  });
});
