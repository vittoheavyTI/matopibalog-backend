import { describe, expect, it } from 'vitest';
import { resolverPeriodoRelatorio } from './periodoRelatorio';

// Auditoria PR #633 (2026-12-31): data inexistente não pode transbordar
// para o mês seguinte em silêncio (2026-02-30 virava 02/03).

describe('resolverPeriodoRelatorio — datas inexistentes', () => {
  it.each(['2026-02-30', '2026-13-01', '2026-00-10', '2026-01-00', '2026-04-31', '2026-02-29'])(
    'personalizado rejeita %s',
    (invalida) => {
      const r = resolverPeriodoRelatorio({
        tipo: 'personalizado', selectedDate: '', startDate: invalida, endDate: '2026-12-31',
      });
      expect(r.ok).toBe(false);
      const r2 = resolverPeriodoRelatorio({
        tipo: 'personalizado', selectedDate: '', startDate: '2026-01-01', endDate: invalida,
      });
      expect(r2.ok).toBe(false);
    },
  );

  it.each(['2026/02/28', '2026-2-28', '28/02/2026', 'lixo', ''])(
    'personalizado rejeita formato inválido %s',
    (invalida) => {
      const r = resolverPeriodoRelatorio({
        tipo: 'personalizado', selectedDate: '', startDate: invalida, endDate: '2026-12-31',
      });
      expect(r.ok).toBe(false);
    },
  );

  it('personalizado aceita bissexto e limites do ano', () => {
    const r = resolverPeriodoRelatorio({
      tipo: 'personalizado', selectedDate: '', startDate: '2024-02-29', endDate: '2024-12-31',
    });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.periodoTexto).toBe('29/02/2024 até 31/12/2024');
  });

  it.each(['2026-13', '2026-00', '2026-2', 'lixo', ''])('mensal rejeita %s', (invalida) => {
    const r = resolverPeriodoRelatorio({
      tipo: 'mensal', selectedDate: invalida, startDate: '', endDate: '',
    });
    expect(r.ok).toBe(false);
  });

  it('mensal aceita janeiro, dezembro e fevereiro bissexto', () => {
    for (const [mes, texto] of [
      ['2026-01', '01/01/2026 até 31/01/2026'],
      ['2026-12', '01/12/2026 até 31/12/2026'],
      ['2024-02', '01/02/2024 até 29/02/2024'],
      ['2026-02', '01/02/2026 até 28/02/2026'],
    ] as const) {
      const r = resolverPeriodoRelatorio({
        tipo: 'mensal', selectedDate: mes, startDate: '', endDate: '',
      });
      expect(r.ok).toBe(true);
      if (r.ok) expect(r.periodoTexto).toBe(texto);
    }
  });

  it.each(['2026-13', '2026-00', '1999-01', '2101-01', 'lixo', '2026lixo'])(
    'anual rejeita %s',
    (invalida) => {
      const r = resolverPeriodoRelatorio({
        tipo: 'anual', selectedDate: invalida, startDate: '', endDate: '',
      });
      expect(r.ok).toBe(false);
    },
  );

  it('anual aceita limites 2000 e 2100', () => {
    for (const ano of ['2000-01', '2100-01', '2026']) {
      const r = resolverPeriodoRelatorio({
        tipo: 'anual', selectedDate: ano, startDate: '', endDate: '',
      });
      expect(r.ok).toBe(true);
    }
  });

  it('período invertido continua rejeitado', () => {
    const r = resolverPeriodoRelatorio({
      tipo: 'personalizado', selectedDate: '', startDate: '2026-12-15', endDate: '2026-12-14',
    });
    expect(r.ok).toBe(false);
  });
});
