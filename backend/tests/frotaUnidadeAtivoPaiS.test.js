'use strict';

// Frente S (sala de guerra 2026-12-19) — unidade do ativo pai em eventos
// de frota: item filho sem unidade resolve a do pai (composição/ativo),
// recortando a notificação à filial com escopo enforced. Sem FK, pai sem
// unidade, outra empresa ou erro = null (empresa inteira, atual).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

const servicePath = require.resolve('../services/notificacaoService');
const { TEMPLATE_BASELINE_ALLOW } = require('../services/permissions/permissionRegistry');

const carregarService = (usuariosData, { mode = 'enforced', memberships = [] } = {}) => {
  const usuariosQuery = {
    _id: null,
    select() { return this; },
    eq(col, val) { if (col === 'id') this._id = val; return this; },
    neq() { return this; },
    maybeSingle() {
      return Promise.resolve({
        data: {
          id: this._id, tipo: 'admin', empresa_id: 'empresa-1',
          permission_template_id: 'tpl-administrador',
          empresas: { tipo: 'transportadora' },
        },
        error: null,
      });
    },
    then(resolve) { resolve({ data: usuariosData, error: null }); },
  };

  const generica = (tabela) => {
    const b = {
      _eq: {},
      select() { return b; },
      eq(col, val) { b._eq[col] = val; return b; },
      in() { return b; },
      maybeSingle() {
        if (tabela === 'empresas') {
          return Promise.resolve({
            data: { id: 'empresa-1', plano_id: 'plano-1', config_empresa: {}, operational_scope_mode: mode },
            error: null,
          });
        }
        const stable = String(b._eq.id || '').replace('tpl-', '');
        return Promise.resolve({
          data: { id: b._eq.id, stable_key: stable, display_name: stable, driver_financial_visibility_mode: null },
          error: null,
        });
      },
      then(resolve) {
        if (tabela === 'usuario_operacional_memberships') return resolve({ data: memberships, error: null });
        if (tabela === 'regiao_operacional_unidades') return resolve({ data: [], error: null });
        if (tabela === 'permission_template_permissions') {
          const stable = String(b._eq.template_id || '').replace('tpl-', '');
          const chaves = TEMPLATE_BASELINE_ALLOW[stable] || [];
          return resolve({ data: chaves.map((k) => ({ permission_key: k, allowed: true })), error: null });
        }
        if (tabela === 'funcionalidades') {
          return resolve({ data: [{ id: 'func-fleet', codigo: 'fleet', ativo: true, status_ciclo_vida: 'disponivel' }], error: null });
        }
        if (tabela === 'plano_funcionalidades') {
          return resolve({ data: [{ funcionalidade_id: 'func-fleet', disponibilidade: 'incluida' }], error: null });
        }
        return resolve({ data: [], error: null });
      },
    };
    return b;
  };

  const inserts = [];
  const notificacoesMock = {
    select() { return this; },
    eq() { return this; },
    maybeSingle() { return Promise.resolve({ data: null, error: null }); },
    insert(payload) { inserts.push(payload); return this; },
    single() { return Promise.resolve({ data: { id: `notif-${inserts.length}` }, error: null }); },
  };

  const supabaseMock = {
    from(tabela) {
      if (tabela === 'usuarios') return usuariosQuery;
      if (tabela === 'notificacoes') return notificacoesMock;
      return generica(tabela);
    },
  };

  const originalLoad = Module._load;
  delete require.cache[servicePath];
  try {
    Module._load = function (request, parent, isMain) {
      if (request === '../config/supabase') return supabaseMock;
      return originalLoad.call(this, request, parent, isMain);
    };
    return { service: require(servicePath), inserts };
  } finally {
    Module._load = originalLoad;
  }
};

const USUARIOS = [
  { id: 'gerente-mesma' }, { id: 'gerente-outra' }, { id: 'gerente-global' }, { id: 'sem-membership' },
];
const MEMBERSHIPS = [
  { usuario_id: 'gerente-mesma', scope_level: 'LOCAL', unidade_operacional_id: 'uni-1', status: 'ativo' },
  { usuario_id: 'gerente-outra', scope_level: 'LOCAL', unidade_operacional_id: 'uni-2', status: 'ativo' },
  { usuario_id: 'gerente-global', scope_level: 'GLOBAL', unidade_operacional_id: null, status: 'ativo' },
];

const { resolverUnidadeAtivoPai } = require('../services/fleet/unidadeAtivoPai');

// Mock do pai: registra tabela/filtros; linha só existe se empresa bater.
const mockPai = ({ unidade = 'uni-1', empresa = 'empresa-1', error = null, explode = false } = {}) => {
  const chamadas = [];
  return {
    chamadas,
    from(tabela) {
      if (explode) throw new Error('boom');
      const q = { tabela, eqs: {} };
      chamadas.push(q);
      const b = {
        select() { return b; },
        eq(col, val) { q.eqs[col] = val; return b; },
        maybeSingle() {
          if (error) return Promise.resolve({ data: null, error });
          const achou = q.eqs.empresa_id === empresa;
          return Promise.resolve({ data: achou ? { unidade_operacional_id: unidade } : null, error: null });
        },
      };
      return b;
    },
  };
};

test('S item com unidade retorna sem query', async () => {
  const mock = mockPai({ explode: true });
  assert.equal(await resolverUnidadeAtivoPai(mock, 'empresa-1', { unidade_operacional_id: 'uni-9', asset_id: 'a1' }), 'uni-9');
  assert.equal(mock.chamadas.length, 0);
});

test('S asset_id consulta fleet_assets filtrando empresa', async () => {
  const mock = mockPai();
  assert.equal(await resolverUnidadeAtivoPai(mock, 'empresa-1', { asset_id: 'ativo-1' }), 'uni-1');
  assert.deepEqual(mock.chamadas, [{ tabela: 'fleet_assets', eqs: { id: 'ativo-1', empresa_id: 'empresa-1' } }]);
});

test('S composition_id tem precedência sobre asset_id', async () => {
  const mock = mockPai({ unidade: 'uni-2' });
  assert.equal(await resolverUnidadeAtivoPai(mock, 'empresa-1', { composition_id: 'comp-1', asset_id: 'ativo-1' }), 'uni-2');
  assert.deepEqual(mock.chamadas.map((c) => c.tabela), ['vehicle_compositions']);
});

test('S current_asset_id (pneu legado) cai no fallback fleet_assets', async () => {
  const mock = mockPai();
  assert.equal(await resolverUnidadeAtivoPai(mock, 'empresa-1', { current_asset_id: 'ativo-7' }), 'uni-1');
  assert.equal(mock.chamadas[0].eqs.id, 'ativo-7');
});

test('S sem FK retorna null sem query', async () => {
  const mock = mockPai({ explode: true });
  assert.equal(await resolverUnidadeAtivoPai(mock, 'empresa-1', { id: 'x' }), null);
  assert.equal(await resolverUnidadeAtivoPai(mock, 'empresa-1', null), null);
});

test('S pai sem unidade, outra empresa, erro e exceção viram null', async () => {
  assert.equal(await resolverUnidadeAtivoPai(mockPai({ unidade: null }), 'empresa-1', { asset_id: 'a' }), null);
  assert.equal(await resolverUnidadeAtivoPai(mockPai(), 'empresa-2', { asset_id: 'a' }), null);
  assert.equal(await resolverUnidadeAtivoPai(mockPai({ error: { message: 'x' } }), 'empresa-1', { asset_id: 'a' }), null);
  assert.equal(await resolverUnidadeAtivoPai(mockPai({ explode: true }), 'empresa-1', { asset_id: 'a' }), null);
});

test('S fan-out: unidade resolvida recorta, autor fora, motorista avisado', async () => {
  const unidade = await resolverUnidadeAtivoPai(mockPai(), 'empresa-1', { asset_id: 'ativo-1' });
  const { service, inserts } = carregarService(USUARIOS, { memberships: MEMBERSHIPS });
  await service.notificarEventoOperacional({
    empresa_id: 'empresa-1', actor_id: 'autor-1', motorista_id: 'mot-1',
    tipo: 'frota_manutencao_criada', titulo: 't', mensagem: 'm',
    entidade_tipo: 'maintenance_event', entidade_id: 'man-1', event_key: 'frota:man-1:v1',
    unidade_operacional_id: unidade,
  });
  assert.deepEqual(inserts.map((i) => i.usuario_id).sort(), ['gerente-global', 'gerente-mesma', 'mot-1']);
});

test('S sem unidade e legado preservam fan-out atual', async () => {
  const sem = carregarService(USUARIOS, { memberships: MEMBERSHIPS });
  await sem.service.notificarEventoOperacional({
    empresa_id: 'empresa-1', actor_id: 'autor-1', tipo: 'frota_pneu_evento', titulo: 't', mensagem: 'm',
    entidade_tipo: 'tire_event', entidade_id: 'ev-1', event_key: 'frota:ev-1:v1', unidade_operacional_id: null,
  });
  assert.equal(sem.inserts.length, 4);
  const legado = carregarService(USUARIOS, { mode: 'legacy', memberships: MEMBERSHIPS });
  await legado.service.notificarEventoOperacional({
    empresa_id: 'empresa-1', actor_id: 'autor-1', tipo: 'frota_manutencao_criada', titulo: 't', mensagem: 'm',
    entidade_tipo: 'maintenance_event', entidade_id: 'man-2', event_key: 'frota:man-2:v1', unidade_operacional_id: 'uni-1',
  });
  assert.equal(legado.inserts.length, 4);
});

test('S fiação: controller resolve unidade do pai sem await nos handlers', () => {
  const frota = fs.readFileSync(path.join(__dirname, '..', 'controllers/fleetController.js'), 'utf8');
  assert.match(frota, /resolverUnidadeAtivoPai\(supabase, req\.empresa_id, item\)/);
  assert.match(frota, /unidade_operacional_id: unidade,/);
  assert.match(frota, /\}\)\(\)\.catch\(\(\) => \{\}\);/);
  assert.doesNotMatch(frota, /await notificarFrota/);
});
