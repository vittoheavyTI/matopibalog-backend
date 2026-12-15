'use strict';

// Frente B item 1 — escopo de unidade em lançamentos/dashboard e redação
// financeira interna em GET /fretes. Serviço puro + stub de supabase.

// Stub config/supabase antes de carregar o serviço: createClient real quebra
// no Node 20 do CI (sem WebSocket nativo) e o client real nunca é usado aqui
// (resolver recebe stub via options).
const Module = require('node:module');
const loadOriginal = Module._load;
Module._load = function (request, ...rest) {
  if (request === '../config/supabase' || /[\\/]config[\\/]supabase$/.test(request)) {
    return { from: () => ({ select: () => ({}) }) };
  }
  return loadOriginal.call(this, request, ...rest);
};
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
  unidadePermitidaNoEscopo,
  escopoRestringeUnidade,
  resolverEscopoLancamentos,
  filtrarLancamentosNoEscopo,
  lancamentoNoEscopo,
} = require('../services/lancamentoEscopo');

const LIMITADO_A = {
  mode: 'LIMITED', allowed_unit_ids: ['uni-a'], effective_filter_unit_ids: [],
  include_legacy_unscoped: false,
};
const LIMITADO_A_LEGADO = { ...LIMITADO_A, include_legacy_unscoped: true };
const GLOBAL = { mode: 'GLOBAL', allowed_unit_ids: ['uni-a', 'uni-b'], effective_filter_unit_ids: [], include_legacy_unscoped: true };
const SELECIONADA_B = { ...GLOBAL, effective_filter_unit_ids: ['uni-b'] };

function stubSupabase({ fretes = [], motoristas = [] } = {}) {
  return {
    from(tabela) {
      const rows = tabela === 'fretes' ? fretes : motoristas;
      const b = {
        select: () => b,
        in: (col, vals) => Promise.resolve({ data: rows.filter((r) => vals.includes(r[col])), error: null }),
      };
      return b;
    },
  };
}

test('escopo limitado: só a própria unidade; legado sem unidade só com include_legacy', () => {
  assert.equal(unidadePermitidaNoEscopo(LIMITADO_A, 'uni-a'), true);
  assert.equal(unidadePermitidaNoEscopo(LIMITADO_A, 'uni-b'), false);
  assert.equal(unidadePermitidaNoEscopo(LIMITADO_A, null), false);
  assert.equal(unidadePermitidaNoEscopo(LIMITADO_A_LEGADO, null), true);
  assert.equal(escopoRestringeUnidade(LIMITADO_A), true);
  assert.equal(escopoRestringeUnidade(GLOBAL), false);
  assert.equal(escopoRestringeUnidade(null), false);
});

test('seleção explícita de unidade restringe mesmo escopo global', () => {
  assert.equal(unidadePermitidaNoEscopo(SELECIONADA_B, 'uni-b'), true);
  assert.equal(unidadePermitidaNoEscopo(SELECIONADA_B, 'uni-a'), false);
  assert.equal(unidadePermitidaNoEscopo(SELECIONADA_B, null), false);
  assert.equal(escopoRestringeUnidade(SELECIONADA_B), true);
});

test('filtrar lançamentos: unidade vem do frete; sem frete, do motorista', async () => {
  const supabase = stubSupabase({
    fretes: [
      { id: 'f-a', unidade_operacional_id: 'uni-a' },
      { id: 'f-b', unidade_operacional_id: 'uni-b' },
    ],
    motoristas: [
      { id: 'm-a', unidade_operacional_id: 'uni-a' },
      { id: 'm-b', unidade_operacional_id: 'uni-b' },
    ],
  });
  const rows = [
    { id: 'l1', frete_id: 'f-a', motorista_id: 'm-b' }, // frete manda
    { id: 'l2', frete_id: 'f-b', motorista_id: 'm-a' },
    { id: 'l3', frete_id: null, motorista_id: 'm-a' },
    { id: 'l4', frete_id: null, motorista_id: 'm-b' },
  ];
  const filtrados = await filtrarLancamentosNoEscopo(supabase, rows, LIMITADO_A);
  assert.deepEqual(filtrados.map((r) => r.id), ['l1', 'l3']);
  assert.equal(await lancamentoNoEscopo(supabase, rows[1], LIMITADO_A), false);
  // sem restrição: devolve tudo sem consultar unidade
  assert.equal((await filtrarLancamentosNoEscopo(supabase, rows, GLOBAL)).length, 4);
  assert.equal((await filtrarLancamentosNoEscopo(supabase, rows, null)).length, 4);
});

test('resolver: motorista sem escopo; super global sem empresa/seleção sem escopo; NO_ACCESS nega', async () => {
  const resolver = async () => ({ mode: 'NO_ACCESS', allowed_unit_ids: [], effective_filter_unit_ids: [] });
  assert.deepEqual(
    await resolverEscopoLancamentos({ user: { role: 'motorista' }, headers: {}, query: {} }, { empresaId: 'e1', resolver }),
    { scope: null },
  );
  assert.deepEqual(
    await resolverEscopoLancamentos({ user: { role: 'admin', is_super_admin: true }, headers: {}, query: {} }, { empresaId: null, resolver }),
    { scope: null },
  );
  const negado = await resolverEscopoLancamentos(
    { user: { role: 'admin' }, headers: {}, query: {} }, { empresaId: 'e1', resolver },
  );
  assert.equal(negado.erro.status, 403);
  const invalida = await resolverEscopoLancamentos(
    { user: { role: 'admin' }, headers: { 'x-operational-unit-id': 'uni-x' }, query: {} },
    { empresaId: 'e1', resolver: async () => ({ mode: 'LIMITED', invalid_selected_unit_id: 'uni-x', allowed_unit_ids: [], effective_filter_unit_ids: [] }) },
  );
  assert.equal(invalida.erro.status, 403);
});

test('controllers ligam o escopo: listar/detalhe/editar/transições/dashboard', () => {
  const ler = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
  for (const c of ['despesasController', 'abastecimentosController', 'valesController']) {
    const src = ler(`controllers/${c}.js`);
    assert.match(src, /filtrarLancamentosNoEscopo\(supabase, data, escopoLanc\.scope\)/, c);
    assert.match(src, /negarLancamentoForaDoEscopo\(supabase, req, data\)/, c);
    assert.match(src, /negarLancamentoForaDoEscopo\(supabase, req, checkData\)/, c);
  }
  const acoes = ler('controllers/lancamentoAcoesController.js');
  assert.match(acoes, /negarForaDoEscopo\(req, tabela, id\)/);
  assert.match(acoes, /historico: true/);
  const dash = ler('controllers/dashboardController.js');
  assert.match(dash, /resolverEscopoLancamentos\(req, \{ empresaId: empresaAlvo, supabase \}\)/);
  assert.match(dash, /filtrarLancamentosNoEscopo\(supabase, \(despesasRaw/);
});

test('GET /fretes: interno sem finance.operational.view tem financeiro redigido (lista e detalhe)', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'controllers/fretesController.js'), 'utf8');
  assert.match(src, /effInterno\.permissions\['finance\.operational\.view'\]/);
  assert.match(src, /payload = data\.map\(\(f\) => redactInternalFinancialFields\(f\)\)/);
  assert.match(src, /return redactInternalFinancialFields\(frete\)/);
  // super-admin continua sem redação; motorista mantém visibility policy
  assert.match(src, /redactFretesForDriver/);
});

test('latência <2s: escopo e ids em paralelo nos 3 lançamentos; mapa de unidades em paralelo', () => {
  const ler = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
  for (const c of ['despesasController', 'abastecimentosController', 'valesController']) {
    const src = ler(`controllers/${c}.js`);
    assert.match(src, /Promise\.all\(\[\s*resolverEscopoLancamentos/, c);
    assert.match(src, /idsPromise/, c);
    // precedência: 403 de escopo antes de lançar erro da consulta de ids
    assert.ok(src.indexOf('escopoLanc.erro') < src.indexOf('idsResult.error'), c);
  }
  const escopo = ler('services/lancamentoEscopo.js');
  assert.match(escopo, /Promise\.all\(\[\s*freteIds\.length/);
});

test('latência <2s: cache de escopo vale com client padrão injetado, não com mock', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'services/operationalScopeService.js'), 'utf8');
  assert.match(src, /options\.supabase === supabasePadrao/);
});
