import { describe, expect, test } from 'vitest';
import {
  formatarDuracaoSla,
  minutosDeValorUnidade,
  unidadeExataSla,
  valorInteiroNaUnidade,
} from './ticketSlaTempo';

describe('SLA sem fração (números fechados)', () => {
  test('exibe minutos, horas e dias inteiros conforme a magnitude', () => {
    expect(formatarDuracaoSla(0)).toBe('0 min');
    expect(formatarDuracaoSla(15)).toBe('15 min');
    expect(formatarDuracaoSla(42)).toBe('42 min');
    expect(formatarDuracaoSla(90)).toBe('1 h e 30 min');
    expect(formatarDuracaoSla(240)).toBe('4 h'); // antes: resolução 0,17 dia
    expect(formatarDuracaoSla(720)).toBe('12 h');
    expect(formatarDuracaoSla(1440)).toBe('1 dia');
    expect(formatarDuracaoSla(2880)).toBe('2 dias');
    expect(formatarDuracaoSla(4147)).toBe('2 dias e 21 h'); // antes: 2,88 dias
    expect(formatarDuracaoSla(4320)).toBe('3 dias');
    expect(formatarDuracaoSla(10080)).toBe('7 dias');
    expect(formatarDuracaoSla(-1500)).toBe('1 dia e 1 h');
    for (const min of [1, 59, 61, 119, 1439, 1441, 10000]) {
      expect(formatarDuracaoSla(min)).not.toMatch(/[.,]\d/);
    }
  });

  test('unidade padrão é a maior que divide exatamente', () => {
    expect(unidadeExataSla(15)).toBe('minutos');
    expect(unidadeExataSla(90)).toBe('minutos');
    expect(unidadeExataSla(120)).toBe('horas');
    expect(unidadeExataSla(240)).toBe('horas');
    expect(unidadeExataSla(1500)).toBe('horas');
    expect(unidadeExataSla(1440)).toBe('dias');
    expect(unidadeExataSla(4320)).toBe('dias');
    expect(valorInteiroNaUnidade(240, 'horas')).toBe(4);
    expect(valorInteiroNaUnidade(240, 'dias')).toBeNull();
  });

  test('entrada administrativa converte valor inteiro + unidade exatamente', () => {
    expect(minutosDeValorUnidade('15', 'minutos')).toBe(15);
    expect(minutosDeValorUnidade('4', 'horas')).toBe(240);
    expect(minutosDeValorUnidade('2', 'dias')).toBe(2880);
    expect(minutosDeValorUnidade('0,17', 'dias')).toBeNull();
    expect(minutosDeValorUnidade('1.5', 'horas')).toBeNull();
    expect(minutosDeValorUnidade('0', 'horas')).toBeNull();
    expect(minutosDeValorUnidade('', 'horas')).toBeNull();
  });
});
