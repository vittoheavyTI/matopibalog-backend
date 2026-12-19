import { describe, expect, test } from 'vitest';
import {
  CHAVE_EMPRESA_MESA_SUPER_ADMIN,
  comContextoEmpresa,
  empresaDoDeepLink,
  empresaMesaExisteNaLista,
  empresaMesaInicial,
  lerEmpresaMesaPersistida,
  modoTrabalhoAtivo,
  persistirEmpresaMesa,
  type StorageEmpresaMesa,
} from './empresaDeepLink';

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

const ID2 = '223e4567-e89b-12d3-a456-426614174000';

function storageFalso(inicial: Record<string, string> = {}): StorageEmpresaMesa & { dados: Map<string, string> } {
  const dados = new Map(Object.entries(inicial));
  return {
    dados,
    getItem: (chave) => dados.get(chave) ?? null,
    setItem: (chave, valor) => { dados.set(chave, valor); },
    removeItem: (chave) => { dados.delete(chave); },
  };
}

describe('empresa da Mesa persistida (Frente F)', () => {
  test('sem ?empresa=, restaura a persistida do super-admin', () => {
    const storage = storageFalso({ [CHAVE_EMPRESA_MESA_SUPER_ADMIN]: ID });
    expect(empresaMesaInicial('', true, storage)).toBe(ID);
  });

  test('deep-link ?empresa= vence a persistida e grava', () => {
    const storage = storageFalso({ [CHAVE_EMPRESA_MESA_SUPER_ADMIN]: ID });
    expect(empresaMesaInicial(`?empresa=${ID2}`, true, storage)).toBe(ID2);
    expect(storage.dados.get(CHAVE_EMPRESA_MESA_SUPER_ADMIN)).toBe(ID2);
  });

  test('cliente nunca lê nem grava (empresa é a do token)', () => {
    const storage = storageFalso({ [CHAVE_EMPRESA_MESA_SUPER_ADMIN]: ID });
    expect(empresaMesaInicial(`?empresa=${ID2}`, false, storage)).toBe('');
    expect(lerEmpresaMesaPersistida(false, storage)).toBeNull();
    persistirEmpresaMesa(ID2, false, storage);
    expect(storage.dados.get(CHAVE_EMPRESA_MESA_SUPER_ADMIN)).toBe(ID);
  });

  test('trocar grava; "Minha empresa" limpa; inválido limpa', () => {
    const storage = storageFalso();
    persistirEmpresaMesa(ID, true, storage);
    expect(storage.dados.get(CHAVE_EMPRESA_MESA_SUPER_ADMIN)).toBe(ID);
    persistirEmpresaMesa('', true, storage);
    expect(storage.dados.has(CHAVE_EMPRESA_MESA_SUPER_ADMIN)).toBe(false);
    persistirEmpresaMesa('nao-uuid', true, storage);
    expect(storage.dados.has(CHAVE_EMPRESA_MESA_SUPER_ADMIN)).toBe(false);
  });

  test('valor persistido malformado é limpo e ignorado', () => {
    const storage = storageFalso({ [CHAVE_EMPRESA_MESA_SUPER_ADMIN]: 'abc' });
    expect(empresaMesaInicial('', true, storage)).toBe('');
    expect(storage.dados.has(CHAVE_EMPRESA_MESA_SUPER_ADMIN)).toBe(false);
  });

  test('id inexistente na lista carregada é detectado para limpar', () => {
    expect(empresaMesaExisteNaLista(ID, [{ id: ID }, { id: ID2 }])).toBe(true);
    expect(empresaMesaExisteNaLista(ID, [{ id: ID2 }])).toBe(false);
    expect(empresaMesaExisteNaLista('', [])).toBe(true);
  });
});
