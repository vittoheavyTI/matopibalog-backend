'use strict';

// Escopo operacional (unidade) dos lançamentos — Frente B.
//
// Lançamento não tem coluna de unidade: a unidade autoritativa é a do FRETE
// vinculado (mesma que governa a visibilidade do frete). Sem frete, vale a
// unidade atual do motorista. Antes, listar/aprovar/rejeitar/cancelar só
// conferiam empresa + permissão: um gerente de filial enxergava e resolvia
// lançamentos de outra unidade da mesma empresa.
//
// Regras espelham o frete (operationalScopeDomainService):
//  - seleção explícita de unidade (effective_filter_unit_ids) restringe;
//  - LIMITED/NO_ACCESS restringem às unidades permitidas (+ legado sem
//    unidade só quando include_legacy_unscoped, igual ao frete);
//  - LEGACY_COMPANY/GLOBAL/SUPER_ADMIN sem seleção não restringem;
//  - motorista (contexto próprio) não passa por escopo de unidade.

const { canAccessUnit } = require('./operationalScopeDomainService');
const { resolverEscopoOperacional } = require('./operationalScopeService');

function unidadePermitidaNoEscopo(scope, unidadeId) {
  if (!scope) return true;
  const filtro = scope.effective_filter_unit_ids || [];
  if (filtro.length) {
    return unidadeId != null && filtro.map(String).includes(String(unidadeId));
  }
  if (scope.mode === 'SUPER_ADMIN' || scope.mode === 'LEGACY_COMPANY') return true;
  return canAccessUnit(scope, unidadeId || null);
}

function escopoRestringeUnidade(scope) {
  if (!scope) return false;
  if ((scope.effective_filter_unit_ids || []).length) return true;
  return scope.mode === 'LIMITED' || scope.mode === 'NO_ACCESS';
}

// Resolve o escopo aplicável ao ator. Retorna { scope } (scope null = sem
// restrição de unidade) ou { erro: { status, message } }.
async function resolverEscopoLancamentos(req, { empresaId = null, resolver = null, supabase = null } = {}) {
  const isSuperAdmin = req.user?.is_super_admin === true;
  const isInterno = req.user?.role === 'admin';
  if (!isSuperAdmin && !isInterno) return { scope: null }; // motorista: próprio contexto
  const selecao = req.headers?.['x-operational-unit-id'] || req.query?.unidade_operacional_id || null;
  if (isSuperAdmin && !empresaId && !selecao) return { scope: null }; // visão global da plataforma
  const resolverEscopo = resolver || resolverEscopoOperacional;
  const scope = await resolverEscopo(req, { empresaId, supabase });
  if (scope.mode === 'NO_ACCESS') {
    return { erro: { status: 403, message: 'Escopo operacional não autorizado.' } };
  }
  if (scope.invalid_selected_unit_id) {
    return { erro: { status: 403, message: 'Unidade operacional selecionada fora do seu escopo.' } };
  }
  return { scope };
}

// Mapa id do lançamento -> unidade (frete vinculado; sem frete, motorista).
async function mapaUnidadesLancamentos(supabase, rows) {
  const lista = rows || [];
  const freteIds = [...new Set(lista.map((r) => r.frete_id).filter(Boolean))];
  const motoristaIds = [...new Set(lista.filter((r) => !r.frete_id).map((r) => r.motorista_id).filter(Boolean))];
  const unidadePorFrete = new Map();
  const unidadePorMotorista = new Map();
  const [fretesResult, motoristasResult] = await Promise.all([
    freteIds.length
      ? supabase.from('fretes').select('id, unidade_operacional_id').in('id', freteIds)
      : Promise.resolve(null),
    motoristaIds.length
      ? supabase.from('motoristas').select('id, unidade_operacional_id').in('id', motoristaIds)
      : Promise.resolve(null),
  ]);
  if (fretesResult) {
    if (fretesResult.error) throw fretesResult.error;
    for (const f of fretesResult.data || []) unidadePorFrete.set(f.id, f.unidade_operacional_id || null);
  }
  if (motoristasResult) {
    if (motoristasResult.error) throw motoristasResult.error;
    for (const m of motoristasResult.data || []) unidadePorMotorista.set(m.id, m.unidade_operacional_id || null);
  }
  const mapa = new Map();
  for (const row of lista) {
    mapa.set(row, row.frete_id
      ? (unidadePorFrete.get(row.frete_id) ?? null)
      : (unidadePorMotorista.get(row.motorista_id) ?? null));
  }
  return mapa;
}

async function filtrarLancamentosNoEscopo(supabase, rows, scope) {
  if (!escopoRestringeUnidade(scope) || !rows?.length) return rows || [];
  const mapa = await mapaUnidadesLancamentos(supabase, rows);
  return rows.filter((row) => unidadePermitidaNoEscopo(scope, mapa.get(row)));
}

async function lancamentoNoEscopo(supabase, row, scope) {
  if (!escopoRestringeUnidade(scope)) return true;
  const mapa = await mapaUnidadesLancamentos(supabase, [row]);
  return unidadePermitidaNoEscopo(scope, mapa.get(row));
}

// Atalho para controllers: resolve escopo e confere UM lançamento.
// Retorna null se pode, ou { status, message } para responder.
async function negarLancamentoForaDoEscopo(supabase, req, row) {
  const { scope, erro } = await resolverEscopoLancamentos(req, { empresaId: row?.empresa_id || req.empresa_id || null, supabase });
  if (erro) return erro;
  if (!(await lancamentoNoEscopo(supabase, row, scope))) {
    return { status: 403, message: 'Acesso negado.' };
  }
  return null;
}

module.exports = {
  unidadePermitidaNoEscopo,
  escopoRestringeUnidade,
  resolverEscopoLancamentos,
  mapaUnidadesLancamentos,
  filtrarLancamentosNoEscopo,
  lancamentoNoEscopo,
  negarLancamentoForaDoEscopo,
};
