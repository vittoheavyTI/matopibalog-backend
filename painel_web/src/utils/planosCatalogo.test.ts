import { describe, it, expect } from 'vitest';
import {
  capacidadeLabel, motoristaExtraLabel, implantacaoLabel, type PlanoPublico,
} from './planosCatalogo';

const base: PlanoPublico = {
  id: 'p1', nome: 'Empresa Start', descricao: '', preco_mensal: 149.9,
  modelo_cobranca: 'fixo', preco_por_motorista: null, limite_motoristas: 10,
  dias_trial: 7, recursos: [],
};

describe('capacidadeLabel', () => {
  it('anuncia a capacidade inclusa, não o teto legado', () => {
    expect(capacidadeLabel({ ...base, capacidade_inclusa: 5 })).toBe('5 motoristas incluídos');
    expect(capacidadeLabel({ ...base, capacidade_inclusa: 1 })).toBe('1 motorista incluído');
  });
  it('sem capacidade definida, cai para o limite', () => {
    expect(capacidadeLabel({ ...base, capacidade_inclusa: null })).toBe('Até 10 motoristas');
    expect(capacidadeLabel({ ...base, limite_motoristas: null })).toBe('Motoristas ilimitados');
  });
});

describe('motoristaExtraLabel', () => {
  it('mostra o preço do extra quando definido', () => {
    const s = motoristaExtraLabel({ ...base, preco_motorista_extra: 29.9 });
    expect(s?.replace(/\s/g, ' ')).toBe('+ R$ 29,90/mês por motorista extra');
  });
  it('null omite; zero explícito é sem custo', () => {
    expect(motoristaExtraLabel({ ...base, preco_motorista_extra: null })).toBeNull();
    expect(motoristaExtraLabel({ ...base })).toBeNull();
    expect(motoristaExtraLabel({ ...base, preco_motorista_extra: 0 }))
      .toBe('Motorista extra sem custo adicional');
  });
});

describe('implantacaoLabel', () => {
  it('null NÃO vira grátis (omite o rótulo)', () => {
    expect(implantacaoLabel({ ...base, valor_implantacao: null })).toBeNull();
    expect(implantacaoLabel({ ...base })).toBeNull();
  });
  it('zero explícito é grátis; valor positivo é anunciado', () => {
    expect(implantacaoLabel({ ...base, valor_implantacao: 0 })).toBe('Implantação grátis');
    expect(implantacaoLabel({ ...base, valor_implantacao: 499 })?.replace(/\s/g, ' '))
      .toBe('Implantação R$ 499,00');
  });
});
