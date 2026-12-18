// Regra oficial (decisão A) de agregação financeira de fretes no PAINEL — espelha
// o backend (backend/utils/agregacaoFinanceiraFretes.js, PR #294).
//
//   * Receita / total financeiro REALIZADO = SOMENTE fretes com status 'finalizado'.
//   * Fretes 'ativo'/'pendente' = EM ANDAMENTO / previsto → nunca somados como receita.
//   * Fretes 'cancelado' NUNCA entram em nenhum agregado.
//
// Usado pelas telas de relatório/dashboard para não misturar realizado com em
// andamento. Funções puras, sem dependência de framework.

type FreteLike = { status?: string | null } | null | undefined;

const statusDe = (f: FreteLike): string => (f && f.status != null ? String(f.status) : '');

// Conta como RECEITA REALIZADA? Só 'finalizado'.
export const freteContaComoReceitaRealizada = (f: FreteLike): boolean =>
  statusDe(f) === 'finalizado';

// Está EM ANDAMENTO (ativo/pendente)? Valor previsto, não realizado.
export const freteEstaEmAndamento = (f: FreteLike): boolean => {
  const s = statusDe(f);
  return s === 'ativo' || s === 'pendente';
};

// Está CANCELADO? Fora de todo agregado.
export const freteEstaCancelado = (f: FreteLike): boolean => statusDe(f) === 'cancelado';

// ── PR G/H (2026-12-17): espelho completo da regra canônica do backend ──────
// (backend/utils/agregacaoFinanceiraFretes.js + backend/utils/comissao.js).
// Antes o painel só espelhava o status do frete; lançamento efetivado,
// vínculo com frete cancelado, quem_pagou e comissão por tipo de empresa
// eram recalculados à mão em cada tela e divergiam (inventário PR-G-H, G4).

type LancamentoLike = {
  status?: string | null;
  frete_id?: string | null;
  quemPagou?: string | null;
  quem_pagou?: string | null;
  valor?: number | string | null;
  valorTotal?: number | string | null;
} | null | undefined;

// Lançamento EFETIVADO = 'aprovado' | 'finalizado'. Pendente/cancelado/
// rejeitado nunca compõem agregado realizado.
export const lancamentoEfetivado = (l: LancamentoLike): boolean => {
  const st = l && l.status != null ? String(l.status) : '';
  return st === 'aprovado' || st === 'finalizado';
};

// Lançamento vinculado a frete cancelado fica FORA de qualquer agregado —
// mesmo que o frete cancelado seja de OUTRO período (o conjunto de ids tem
// de vir sem filtro de data, como o dashboard backend já faz). Solto
// (sem frete_id) é preservado.
export const lancamentoVinculadoAFreteCancelado = (
  l: LancamentoLike,
  idsFretesCancelados: Set<string>,
): boolean => {
  const fid = l ? l.frete_id : undefined;
  if (fid === null || fid === undefined || fid === '') return false;
  return idsFretesCancelados.has(fid);
};

// Comissão canônica (espelha backend/utils/comissao.js): só comissiona
// empresa de tipo CONHECIDO e diferente de 'autonomo', com
// paga_comissao !== false. Tipo desconhecido/ausente → 0 (nunca assume %).
export const calcularComissaoCanonica = (
  valorFrete: number | string | null | undefined,
  percentualComissao: number | string | null | undefined,
  empresaTipo: string | null | undefined,
  pagaComissao: boolean | null | undefined,
): number => {
  if (pagaComissao === false) return 0;
  if (typeof empresaTipo !== 'string' || empresaTipo.trim() === '' || empresaTipo === 'autonomo') return 0;
  const valor = Number(valorFrete);
  const percentual = Number(percentualComissao);
  if (!Number.isFinite(valor) || !Number.isFinite(percentual)) return 0;
  return valor * (percentual / 100);
};

const valorLancamento = (l: LancamentoLike): number => {
  const n = Number.parseFloat(String(l?.valor ?? l?.valorTotal ?? 0));
  return Number.isFinite(n) ? n : 0;
};
const quemPagouDe = (l: LancamentoLike): string =>
  String(l?.quemPagou ?? l?.quem_pagou ?? '');

// Total de gastos que compõe o saldo, por quem_pagou (G4):
//   * VINCULADO: deduz da comissão só o que o PROPRIETÁRIO pagou — é a
//     dedução do dashboard backend (dashboardController) e o vale do
//     acerto. Despesa/abastecimento pagos pelo motorista NÃO são dedução
//     (no acerto são crédito/reembolso, nunca gasto contra a comissão).
//   * AUTÔNOMO: gasto é gasto, pague quem pagar (proprietário ou o
//     próprio motorista) — mesmo critério de gastos_autonomos do backend.
// Lançamento sem quem_pagou: vinculado → fora da dedução (incompleto, como
// no acerto); autônomo → entra (gasto registrado do negócio).
export const totalGastosCanonico = (
  lancamentos: LancamentoLike[],
  opts: { isAutonomo: boolean },
): number =>
  (lancamentos || []).reduce((acc, l) => {
    if (!opts.isAutonomo && quemPagouDe(l) !== 'proprietario') return acc;
    return acc + valorLancamento(l);
  }, 0);
