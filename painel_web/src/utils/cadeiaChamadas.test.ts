import { describe, expect, it } from 'vitest';
import { agruparCadeiasChamadas } from './cadeiaChamadas';

const tentativa = (n: number, status: string, extra: Record<string, unknown> = {}) => ({
  id: `c${n}`, origem: 'LEM', destino: 'Salvador', status, status_efetivo: status,
  caminhoes_necessarios: 1, confirmados: 0,
  pendentes: status === 'aberta' ? 2 : 0, recusadas: status === 'cancelada' ? 1 : 0,
  created_at: `2026-12-22T0${n}:00:00Z`,
  pode_rechamar: status !== 'aberta',
  ...(n > 1 ? {
    observacao_lancamento:
      `[rechamada tentativa:${n} anterior:c${n - 1} resultado_anterior:${n === 4 ? 'cancelada' : 'expirada'}] Re-chamada`,
  } : {}),
  ...extra,
});

describe('agruparCadeiasChamadas — um card por cadeia', () => {
  it('tentativas 2, 3 e 4 separadas viram um card da vigente com histórico', () => {
    const cards = agruparCadeiasChamadas([
      tentativa(4, 'aberta'), tentativa(3, 'cancelada'),
      tentativa(2, 'expirada'), tentativa(1, 'expirada'),
    ]) as any[];
    expect(cards).toHaveLength(1);
    expect(cards[0].id).toBe('c4');
    expect(cards[0].status_efetivo).toBe('aberta');
    expect(cards[0].total_tentativas).toBe(4);
    expect(cards[0].historico_tentativas.map((t: any) => t.tentativa_numero)).toEqual([1, 2, 3, 4]);
    expect(cards[0].tentativas_expiradas_sem_resposta).toBe(2);
    // Ação é a da vigente (aberta), não a das anteriores encerradas.
    expect(cards[0].pode_rechamar).toBe(false);
  });

  it('coluna da 145 e histórico do backend também unem; total preservado', () => {
    const cards = agruparCadeiasChamadas([
      { id: 'c2', status: 'aberta', status_efetivo: 'aberta', caminhoes_necessarios: 1,
        confirmados: 0, tentativa_numero: 2, chamada_anterior_id: 'c1',
        created_at: '2026-12-22T02:00:00Z' },
      { id: 'c1', status: 'expirada', status_efetivo: 'expirada', caminhoes_necessarios: 1,
        confirmados: 0, tentativa_numero: 1, created_at: '2026-12-22T01:00:00Z' },
      // Backend já agrupou outra cadeia: reagrupar não perde a contagem.
      { id: 'y4', status: 'aberta', status_efetivo: 'aberta', caminhoes_necessarios: 1,
        confirmados: 0, tentativa_numero: 4, total_tentativas: 4,
        created_at: '2026-12-22T03:00:00Z',
        historico_tentativas: [{ id: 'y4', tentativa_numero: 4, status_efetivo: 'aberta',
          confirmados: 0, necessarios: 1 }] },
    ]) as any[];
    expect(cards).toHaveLength(2);
    expect(cards[0].total_tentativas).toBe(2);
    expect(cards[1].total_tentativas).toBe(4);
  });

  it('ehChamada protege frete de inserção manual no acompanhamento', () => {
    const cards = agruparCadeiasChamadas([
      { tipo: 'chamada', ...tentativa(2, 'aberta') },
      { tipo: 'chamada', ...tentativa(1, 'expirada') },
      { tipo: 'frete', id: 'f1', status_efetivo: 'ativo', caminhoes_necessarios: 1,
        confirmados: 1, created_at: '2026-12-22T03:00:00Z' },
    ], { ehChamada: (item: any) => item.tipo === 'chamada' }) as any[];
    expect(cards).toHaveLength(2);
    expect(cards[0].id).toBe('c2');
    expect(cards[1].id).toBe('f1');
    expect(cards[1].total_tentativas).toBeUndefined();
  });
});
