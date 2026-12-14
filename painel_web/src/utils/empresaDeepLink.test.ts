import { describe, expect, test } from 'vitest';
import { comContextoEmpresa, empresaDoDeepLink, modoTrabalhoAtivo } from './empresaDeepLink';

const ID = '123e4567-e89b-12d3-a456-426614174000';

describe('empresaDoDeepLink', () => {
  test('super-admin com ?empresa= válido trava naquela empresa', () => {
    expect(empresaDoDeepLink(`?empresa=${ID}`, true)).toBe(ID);
  });
  test('cliente ignora ?empresa= de outra conta (empresa é a do token)', () => {
    expect(empresaDoDeepLink(`?empresa=${ID}`, false)).toBeNull();
  });
  test('valor malformado não trava nem quebra a tela', () => {
    expect(empresaDoDeepLink('?empresa=abc', true)).toBeNull();
    expect(empresaDoDeepLink('?empresa=', true)).toBeNull();
    expect(empresaDoDeepLink('', true)).toBeNull();
  });
});

describe('modoTrabalhoAtivo', () => {
  test('só super-admin entra em modo de trabalho', () => {
    expect(modoTrabalhoAtivo('?modo=trabalho', true)).toBe(true);
    expect(modoTrabalhoAtivo('?modo=trabalho', false)).toBe(false);
    expect(modoTrabalhoAtivo('?modo=outro', true)).toBe(false);
  });
});

describe('comContextoEmpresa', () => {
  test('anexa empresa e modo preservando query existente', () => {
    expect(comContextoEmpresa('/relatorios/resumo', ID)).toBe(`/relatorios/resumo?empresa=${ID}`);
    expect(comContextoEmpresa('/relatorios/resumo?x=1', ID, true)).toBe(`/relatorios/resumo?x=1&empresa=${ID}&modo=trabalho`);
  });
});
