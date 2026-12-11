import { describe, test, expect } from 'vitest';
import { decidirSessao } from './sessionActivity';

const AGORA = 1_000_000_000;

describe('decidirSessao (atividade do operador)', () => {
  test('preenchendo formulário (teclado/mouse recente) renova antes de expirar', () => {
    expect(decidirSessao({ agora: AGORA, expiraEm: AGORA + 60_000, ultimaAtividade: AGORA - 5_000 }))
      .toBe('renovar');
  });

  test('sem atividade recente avisa antes de expirar, sem renovar', () => {
    expect(decidirSessao({ agora: AGORA, expiraEm: AGORA + 60_000, ultimaAtividade: AGORA - 10 * 60_000 }))
      .toBe('avisar');
  });

  test('longe da expiração apenas aguarda', () => {
    expect(decidirSessao({ agora: AGORA, expiraEm: AGORA + 9 * 60_000, ultimaAtividade: AGORA }))
      .toBe('aguardar');
  });

  test('expirada e sem exp são tratadas', () => {
    expect(decidirSessao({ agora: AGORA, expiraEm: AGORA - 1, ultimaAtividade: AGORA })).toBe('expirada');
    expect(decidirSessao({ agora: AGORA, expiraEm: null, ultimaAtividade: AGORA })).toBe('aguardar');
  });
});
