'use strict';

// Lote 2 (2026-12-14) — Auditoria de Operadores: offset/total real, filtro de
// resultado, `ate` inclusivo, CSV com BOM/aviso de truncamento e recorte
// operacional do gerente (audit.view sem permissions.manage).

const test = require('node:test');
const assert = require('node:assert/strict');

// Mock do supabase ANTES de carregar o controller: builder encadeável que
// registra filtros e devolve página + count configuráveis por teste.
let cenario = { data: [], count: 0, error: null };
let filtros = [];
function builder() {
  const b = {};
  for (const metodo of ['select', 'eq', 'in', 'gte', 'lte', 'order', 'range']) {
    b[metodo] = (...args) => { filtros.push([metodo, ...args]); return b; };
  }
  b.then = (resolve) => resolve({ data: cenario.data, count: cenario.count, error: cenario.error });
  return b;
}
const supabasePath = require.resolve('../config/supabase');
const originalCache = require.cache[supabasePath];
require.cache[supabasePath] = {
  id: supabasePath, filename: supabasePath, loaded: true,
  exports: { from: () => builder() },
};
const ctrl = require('../controllers/auditoriaController');
if (originalCache) require.cache[supabasePath] = originalCache;
else delete require.cache[supabasePath];

function fakeRes() {
  return {
    statusCode: 200, body: null, headers: {},
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
    setHeader(k, v) { this.headers[k] = v; },
    send(b) { this.body = b; return this; },
  };
}

function reqGerente(query = {}) {
  return {
    empresa_id: '11111111-1111-1111-1111-111111111111', query, user: { uid: 'u1' },
    _effectivePermissions: { permissions: { 'audit.view': true } },
  };
}
function reqAdmin(query = {}) {
  return {
    empresa_id: '11111111-1111-1111-1111-111111111111', query, user: { uid: 'u2' },
    _effectivePermissions: { permissions: { 'audit.view': true, 'permissions.manage': true } },
  };
}

test('ate só-data é inclusivo (fim do dia) e de vira início do dia', () => {
  assert.equal(ctrl.normalizarAte('2026-12-14'), '2026-12-14T23:59:59.999');
  assert.equal(ctrl.normalizarDe('2026-12-14'), '2026-12-14T00:00:00.000');
  assert.equal(ctrl.normalizarAte(''), null);
  assert.equal(ctrl.normalizarAte('nao-e-data'), undefined);
});

test('gerente: recorte operacional + resultado + offset/total real', async () => {
  filtros = [];
  cenario = { data: [{ id: 'e1' }], count: 137, error: null };
  const res = fakeRes();
  await ctrl.getAuditoriaOperadores(reqGerente({ resultado: 'falha', offset: '50', limite: '25', ate: '2026-12-14' }), res);
  assert.equal(res.body.total, 137);
  assert.equal(res.body.offset, 50);
  assert.equal(res.body.limite, 25);
  assert.equal(res.body.truncado, true);
  assert.equal(res.body.escopo, 'operacional');
  assert.ok(filtros.some(([m, col]) => m === 'in' && col === 'module'), 'filtra módulos operacionais');
  assert.ok(filtros.some(([m, col, v]) => m === 'eq' && col === 'success' && v === false));
  assert.ok(filtros.some(([m, col, v]) => m === 'lte' && col === 'created_at' && v === '2026-12-14T23:59:59.999'));
  assert.ok(filtros.some(([m, a, b]) => m === 'range' && a === 50 && b === 74));
});

test('administrador/gestor: sem recorte de módulo, escopo completo', async () => {
  filtros = [];
  cenario = { data: [], count: 0, error: null };
  const res = fakeRes();
  await ctrl.getAuditoriaOperadores(reqAdmin({}), res);
  assert.equal(res.body.escopo, 'completo');
  assert.ok(!filtros.some(([m]) => m === 'in'));
});

test('CSV: BOM, resultado e aviso de truncamento', async () => {
  filtros = [];
  const evento = {
    created_at: '2026-12-14T10:00:00Z', actor_name: 'Ana', actor_role: 'gerente_frota',
    action: 'update', module: 'fretes', entity_type: 'fretes', entity_id: 'f1',
    method: 'PATCH', path: '/fretes/f1', status_code: 200, success: true,
    reason: null, ip: '10.0.0.1', before_snapshot: null, after_snapshot: null,
  };
  cenario = { data: [evento], count: 900, error: null };
  const res = fakeRes();
  await ctrl.getAuditoriaOperadores(reqAdmin({ formato: 'csv' }), res);
  assert.ok(String(res.body).startsWith('\uFEFF'), 'BOM presente');
  assert.match(String(res.body), /resultado/);
  assert.match(String(res.body), /sucesso/);
  assert.match(String(res.body), /AVISO: exportação truncada em 1 de 900/);
  assert.ok(filtros.some(([m, a, b]) => m === 'range' && a === 0 && b === 499), 'CSV até o teto de 500');
});

test('validações: sem empresa, período invertido e resultado inválido = 400 pt-BR', async () => {
  let res = fakeRes();
  await ctrl.getAuditoriaOperadores({ empresa_id: null, query: {}, user: { is_super_admin: true } }, res);
  assert.equal(res.statusCode, 400);
  assert.match(res.body.message, /Selecione uma empresa/);

  res = fakeRes();
  await ctrl.getAuditoriaOperadores(reqAdmin({ de: '2026-12-15', ate: '2026-12-14' }), res);
  assert.equal(res.statusCode, 400);

  res = fakeRes();
  await ctrl.getAuditoriaOperadores(reqAdmin({ resultado: 'talvez' }), res);
  assert.equal(res.statusCode, 400);
});

test('super-admin empresa_id=todas: sem recorte de empresa (todas as empresas)', async () => {
  filtros = [];
  cenario = { data: [{ id: 'e1', empresa_id: '22222222-2222-4222-8222-222222222222' }], count: 1, error: null };
  const res = fakeRes();
  await ctrl.getAuditoriaOperadores(
    { empresa_id: 'todas', query: { empresa_id: 'todas' }, user: { uid: 's1', is_super_admin: true } }, res);
  assert.equal(res.statusCode, 200);
  assert.ok(!filtros.some(([m, col]) => m === 'eq' && col === 'empresa_id'), 'não filtra empresa');
});

test('cliente com empresa_id=todas continua preso à empresa dele', async () => {
  filtros = [];
  cenario = { data: [], count: 0, error: null };
  const res = fakeRes();
  await ctrl.getAuditoriaOperadores(reqAdmin({ empresa_id: 'todas' }), res);
  assert.equal(res.statusCode, 200);
  assert.ok(
    filtros.some(([m, col, v]) => m === 'eq' && col === 'empresa_id' && v === '11111111-1111-1111-1111-111111111111'),
    'filtra pela empresa do token, nunca todas');
});
