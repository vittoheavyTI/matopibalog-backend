'use strict';

// 2026-12-14 — GET /fretes do super-admin sem empresa_id é visão global
// (Todas as empresas em Relatórios/Histórico); antes caía na empresa da
// conta do super-admin. Cliente/motorista não mudam.

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

const controllerPath = require.resolve('../controllers/fretesController');

function criarController() {
  const chamadas = [];
  const query = {
    select() { return this; },
    in(...args) { chamadas.push(['in', ...args]); return this; },
    eq(...args) { chamadas.push(['eq', ...args]); return this; },
    gte(...args) { chamadas.push(['gte', ...args]); return this; },
    lt(...args) { chamadas.push(['lt', ...args]); return this; },
    or(...args) { chamadas.push(['or', ...args]); return this; },
    async order(...args) {
      chamadas.push(['order', ...args]);
      return { data: [], error: null };
    },
  };
  const supabaseMock = { from() { return query; } };
  const originalLoad = Module._load;
  delete require.cache[controllerPath];
  try {
    Module._load = function (request, parent, isMain) {
      if (request === '../config/supabase') return supabaseMock;
      if (request === '../services/notificacaoService') return {};
      return originalLoad.call(this, request, parent, isMain);
    };
    return { controller: require(controllerPath), chamadas };
  } finally {
    Module._load = originalLoad;
  }
}

test('super-admin sem empresa_id: sem recorte de empresa nem de motoristas', async () => {
  const { controller, chamadas } = criarController();
  let status = null; let body = null;
  await controller.getAll(
    {
      query: { data_inicio: '2026-12-01', data_fim: '2026-12-31' },
      headers: {},
      user: { role: 'admin', uid: 'super-1', is_super_admin: true },
      empresa_id: 'empresa-da-conta-do-super',
    },
    { status(c) { status = c; return { json(b) { body = b; } }; } },
  );
  assert.equal(status, 200);
  assert.deepEqual(body, []);
  assert.ok(!chamadas.some(([m, col]) => m === 'eq' && col === 'empresa_id'), 'sem eq empresa_id');
  assert.ok(!chamadas.some(([m, col]) => m === 'in' && col === 'motorista_id'), 'sem recorte por motoristas de uma empresa');
  assert.ok(chamadas.some(([m, col]) => m === 'gte' && col === 'data'), 'período continua filtrando');
});

test('motorista continua só com os próprios fretes', async () => {
  const { controller, chamadas } = criarController();
  let status = null;
  await controller.getAll(
    {
      query: {},
      headers: {},
      user: { role: 'motorista', uid: 'mot-1', is_super_admin: false },
      empresa_id: 'empresa-1',
    },
    { status(c) { status = c; return { json() {} }; } },
  );
  assert.equal(status, 200);
  assert.ok(chamadas.some(([m, col, v]) => m === 'in' && col === 'motorista_id' && v[0] === 'mot-1'));
});
