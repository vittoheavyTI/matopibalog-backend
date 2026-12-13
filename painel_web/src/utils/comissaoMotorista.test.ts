import { describe, test, expect } from 'vitest';
import {
  percentualEfetivo, parsePercentualPtBr, erroComissao,
  pagaComissaoDe, motoristaCorrespondeBusca,
} from './comissaoMotorista';

describe('comissão do motorista (painel)', () => {
  test('Não paga → percentual efetivo 0, preservando cadastro', () => {
    expect(percentualEfetivo(12, false)).toBe(0);
    expect(percentualEfetivo(12, true)).toBe(12);
    expect(percentualEfetivo(12, null)).toBe(12);
  });
  test('percentual pt-BR', () => {
    expect(parsePercentualPtBr('12,5')).toBe(12.5);
    expect(parsePercentualPtBr('abc')).toBeNull();
  });
  test('validação Sim/Não', () => {
    expect(erroComissao(true, '12,5')).toBeNull();
    expect(erroComissao(true, '0')).toMatch(/maior que 0/);
    expect(erroComissao(false, '12')).toBeNull();
    expect(erroComissao(true, '101')).toMatch(/entre 0% e 100%/);
  });
  test('legado sem flag deriva do percentual', () => {
    expect(pagaComissaoDe({ percentual_comissao: 12 })).toBe(true);
    expect(pagaComissaoDe({ percentual_comissao: 0 })).toBe(false);
    expect(pagaComissaoDe({ paga_comissao: false, percentual_comissao: 12 })).toBe(false);
  });
  test('busca sem acento/caixa e por dígitos', () => {
    const m = { nomeCompleto: 'João da Silva', cpf: '123.456.789-00', telefone: '(77) 99999-1234', placaVeiculo: 'ABC1D23' };
    expect(motoristaCorrespondeBusca(m, 'joao')).toBe(true);
    expect(motoristaCorrespondeBusca(m, '456789')).toBe(true);
    expect(motoristaCorrespondeBusca(m, '99999')).toBe(true);
    expect(motoristaCorrespondeBusca(m, 'abc1d')).toBe(true);
    expect(motoristaCorrespondeBusca(m, 'maria')).toBe(false);
    expect(motoristaCorrespondeBusca(m, '')).toBe(true);
  });
});
