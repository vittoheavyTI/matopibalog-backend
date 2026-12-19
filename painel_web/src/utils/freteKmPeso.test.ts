import { describe, expect, test } from 'vitest';
import { exibicaoKmFrete, seloPesoFrete } from './freteKmPeso';

describe('exibicaoKmFrete (coluna KM do Gerenciamento)', () => {
  test('odômetro válido mostra o rodado', () => {
    expect(exibicaoKmFrete({ km_inicial: 1000, km_final: 1350 })).toEqual({
      tipo: 'odometro', texto: '350 km',
    });
  });

  test('sem odômetro, estimativa da Mesa aparece rotulada como estimativa', () => {
    expect(exibicaoKmFrete({
      km_inicial: null, km_final: null,
      rota_estimativa: { distance_km: 123.4 },
    })).toEqual({ tipo: 'estimativa', texto: '≈ 123 km (estimativa)' });
  });

  test('odômetro inválido (final <= inicial) não vira distância; cai na estimativa', () => {
    expect(exibicaoKmFrete({
      km_inicial: 1000, km_final: 900,
      rota_estimativa: { distance_km: 80 },
    }).tipo).toBe('estimativa');
    expect(exibicaoKmFrete({ km_inicial: 1000, km_final: 1000 }).texto).toBe('—');
  });

  test('sem odômetro nem estimativa: — honesto, nunca "Em curso"', () => {
    const exibicao = exibicaoKmFrete({ km_inicial: null, km_final: null, rota_estimativa: null });
    expect(exibicao).toEqual({ tipo: 'nenhum', texto: '—' });
    expect(exibicao.texto).not.toContain('Em curso');
  });
});

describe('seloPesoFrete', () => {
  test('valor fixo com peso mostra o selo (35 t do aceite)', () => {
    expect(seloPesoFrete({ modalidade_calculo: 'valor_fixo', toneladas: 35 })).toBe('35 t');
  });

  test('Ton/km mantém rótulo próprio com peso', () => {
    expect(seloPesoFrete({ modalidade_calculo: 'tonelada_km', toneladas: 35 })).toBe('Ton/km · 35t');
    expect(seloPesoFrete({ modalidade_calculo: 'tonelada_km', toneladas: null })).toBe('Ton/km');
  });

  test('sem peso positivo não há selo', () => {
    expect(seloPesoFrete({ modalidade_calculo: 'valor_fixo', toneladas: null })).toBeNull();
    expect(seloPesoFrete({ modalidade_calculo: 'valor_fixo', toneladas: 0 })).toBeNull();
  });
});
