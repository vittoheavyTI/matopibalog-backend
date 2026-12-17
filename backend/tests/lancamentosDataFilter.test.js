'use strict';

// Divergência de validação 2026-12-17: Centro de Relatórios somava
// abastecimentos/vales de QUALQUER data porque os controllers ignoravam
// data_inicio/data_fim (despesas já filtrava). Histórico só contava os
// vinculados a frete finalizado do período — daí a diferença.

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

function carregarController(nome) {
  const chamadas = [];
  const query = {
    select() { return this; },
    in(...args) { chamadas.push(['in', ...args]); return this; },
    eq(...args) { chamadas.push(['eq', ...args]); return this; },
    gte(...args) { chamadas.push(['gte', ...args]); return this; },
    lte(...args) { chamadas.push(['lte', ...args]); return this; },
    async order(...args) {
      chamadas.push(['order', ...args]);
      return { data: [], error: null };
    },
  };
  const mocks = {
    '../config/supabase': { from: () => query },
    '../services/notificacaoService': {},
    '../services/freteService': { resolverFreteParaLancamento: async () => ({ ok: true }) },
    '../services/lancamentoWorkflow': {},
    '../services/realtimeBus': {},
    './lancamentoAcoesController': { executarTransicao: async () => {} },
    '../services/lancamentoGuard': { motoristaNoTenant: () => true, validarPatchLancamento: () => null },
    '../services/lancamentoEscopo': {
      resolverEscopoLancamentos: async () => ({ scope: null }),
      filtrarLancamentosNoEscopo: async (_supabase, data) => data,
      negarLancamentoForaDoEscopo: async () => false,
    },
    '../services/comprovanteAssinado': { assinarLinhas: async (_supabase, data) => data },
    '../utils/tipoConta': { resolverTipoConta: () => 'empresa', podePegarVale: () => true, temAdministradorAtivo: async () => true },
  };
  const caminho = require.resolve(`../controllers/${nome}`);
  delete require.cache[caminho];
  const originalLoad = Module._load;
  try {
    Module._load = function (request, parent, isMain) {
      if (Object.prototype.hasOwnProperty.call(mocks, request)) return mocks[request];
      return originalLoad.call(this, request, parent, isMain);
    };
    return { controller: require(caminho), chamadas };
  } finally {
    Module._load = originalLoad;
  }
}

async function executar(nome, query) {
  const { controller, chamadas } = carregarController(nome);
  let resposta = null;
  await controller.getAll(
    {
      query,
      headers: {},
      user: { role: 'admin', uid: 'super-1', is_super_admin: true },
      empresa_id: null,
    },
    {
      status(code) {
        return { json(body) { resposta = { code, body }; } };
      },
    },
  );
  assert.equal(resposta.code, 200, nome);
  return chamadas;
}

for (const nome of ['abastecimentosController', 'valesController', 'despesasController']) {
  test(`${nome}: data_inicio/data_fim recortam o período do relatório`, async () => {
    const chamadas = await executar(nome, {
      data_inicio: '2026-12-01T03:00:00.000Z',
      data_fim: '2026-12-31T23:59:59.999Z',
    });
    assert.deepEqual(
      chamadas.find(([metodo]) => metodo === 'gte'),
      ['gte', 'data', '2026-12-01T03:00:00.000Z'],
    );
    assert.deepEqual(
      chamadas.find(([metodo]) => metodo === 'lte'),
      ['lte', 'data', '2026-12-31T23:59:59.999Z'],
    );
  });

  test(`${nome}: sem período não aplica filtro de data`, async () => {
    const chamadas = await executar(nome, {});
    assert.equal(chamadas.some(([metodo]) => metodo === 'gte' || metodo === 'lte'), false);
  });
}
