import { describe, expect, it } from 'vitest';
import {
  calcularComissaoCanonica,
  freteContaComoReceitaRealizada,
  lancamentoEfetivado,
  lancamentoVinculadoAFreteCancelado,
  totalGastosCanonico,
} from './fretesFinanceiro';

// PR G/H (inventário 2026-12-17, G4): o painel tem de obedecer à mesma
// regra canônica do backend (agregacaoFinanceiraFretes.js + comissao.js).
describe('regra canônica de relatórios (PR G/H)', () => {
  it('receita realizada é só frete finalizado', () => {
    expect(freteContaComoReceitaRealizada({ status: 'finalizado' })).toBe(true);
    expect(freteContaComoReceitaRealizada({ status: 'ativo' })).toBe(false);
    expect(freteContaComoReceitaRealizada({ status: 'pendente' })).toBe(false);
    expect(freteContaComoReceitaRealizada({ status: 'cancelado' })).toBe(false);
  });

  it('lançamento efetivado é aprovado ou finalizado', () => {
    expect(lancamentoEfetivado({ status: 'aprovado' })).toBe(true);
    expect(lancamentoEfetivado({ status: 'finalizado' })).toBe(true);
    expect(lancamentoEfetivado({ status: 'pendente' })).toBe(false);
    expect(lancamentoEfetivado({ status: 'cancelado' })).toBe(false);
    expect(lancamentoEfetivado({ status: 'rejeitado' })).toBe(false);
    expect(lancamentoEfetivado(null)).toBe(false);
  });

  it('lançamento de frete cancelado de OUTRO período fica fora; solto entra', () => {
    // Conjunto global (sem filtro de data), como o loadReportData busca.
    const canceladosGlobais = new Set(['frete-cancelado-mes-passado']);
    expect(lancamentoVinculadoAFreteCancelado(
      { frete_id: 'frete-cancelado-mes-passado', valor: 500 }, canceladosGlobais,
    )).toBe(true);
    expect(lancamentoVinculadoAFreteCancelado(
      { frete_id: 'frete-finalizado', valor: 500 }, canceladosGlobais,
    )).toBe(false);
    expect(lancamentoVinculadoAFreteCancelado(
      { frete_id: null, valor: 500 }, canceladosGlobais,
    )).toBe(false);
  });

  it('comissão: tipo desconhecido/autônomo/paga_comissao=false → 0', () => {
    expect(calcularComissaoCanonica(10000, 12, 'transportadora', true)).toBe(1200);
    expect(calcularComissaoCanonica(10000, 12, 'transportadora', undefined)).toBe(1200);
    expect(calcularComissaoCanonica(10000, 12, 'autonomo', true)).toBe(0);
    expect(calcularComissaoCanonica(10000, 12, null, true)).toBe(0);
    expect(calcularComissaoCanonica(10000, 12, '', true)).toBe(0);
    expect(calcularComissaoCanonica(10000, 12, undefined, true)).toBe(0);
    expect(calcularComissaoCanonica(10000, 12, 'transportadora', false)).toBe(0);
    expect(calcularComissaoCanonica('lixo', 12, 'transportadora', true)).toBe(0);
  });

  it('quem_pagou: vinculado deduz só proprietário; autônomo soma tudo', () => {
    const lancamentos = [
      { valor: 100, quemPagou: 'proprietario' },
      { valorTotal: 200, quemPagou: 'motorista' },
      { valor: 50, quem_pagou: 'proprietario' },
      { valor: 30, quemPagou: null },
    ];
    expect(totalGastosCanonico(lancamentos, { isAutonomo: false })).toBe(150);
    expect(totalGastosCanonico(lancamentos, { isAutonomo: true })).toBe(380);
    expect(totalGastosCanonico([], { isAutonomo: false })).toBe(0);
    expect(totalGastosCanonico(
      [{ valor: 'lixo', quemPagou: 'proprietario' }], { isAutonomo: false },
    )).toBe(0);
  });

  it('reconciliação do fixture G4: saldo do vinculado bate com dashboard/acerto', () => {
    // Frete finalizado 10.000, comissão 12% = 1.200. Vale do proprietário
    // 300 deduz; despesa paga pelo motorista 200 NÃO deduz da comissão
    // (no acerto é crédito). Saldo = 900, não 700 (regra antiga do painel).
    const comissao = calcularComissaoCanonica(10000, 12, 'transportadora', true);
    const gastos = totalGastosCanonico([
      { valor: 300, quemPagou: 'proprietario' },
      { valor: 200, quemPagou: 'motorista' },
    ], { isAutonomo: false });
    expect(comissao - gastos).toBe(900);
  });
});
