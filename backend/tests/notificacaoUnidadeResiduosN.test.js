'use strict';

// Frente N (sala de guerra 2026-12-19) — resíduos de recorte por unidade:
// lancamento_decidido, comissão alterada, frota e conta vinculada por código
// notificavam a empresa sem unidade (gerente de outra filial recebia com
// escopo enforced). Prova: com unidade recorta; sem unidade ou legado,
// fan-out atual; fiação dos 4 chamadores.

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

test('N lancamento_decidido com unidade e enforced recorta e motorista avisado', async () => {
  const { service, inserts } = carregarService(USUARIOS, { memberships: MEMBERSHIPS });
  await service.notificarEventoOperacional({
    empresa_id: 'empresa-1', actor_id: 'autor-1', motorista_id: 'mot-1',
    tipo: 'lancamento_decidido', titulo: 'Lançamento aprovado', mensagem: 'msg',
    entidade_tipo: 'despesa', entidade_id: 'lanc-1',
    event_key: 'lancamento_decidido:despesa:lanc-1:aprovado:2',
    link: '/relatorios/viagens', unidade_operacional_id: 'uni-1',
  });
  assert.deepEqual(inserts.map((i) => i.usuario_id).sort(), ['gerente-global', 'gerente-mesma', 'mot-1']);
});

test('N comissão alterada com unidade recorta drivers.manage', async () => {
  const { service, inserts } = carregarService(USUARIOS, { memberships: MEMBERSHIPS });
  await service.criarParaEmpresa('empresa-1',
    { tipo: 'motorista_comissao_alterada', titulo: 't', mensagem: 'm', dedupe_key: 'k-n-comissao' },
    { permissao: 'drivers.manage', excluir_usuario_id: 'autor-1', unidade_operacional_id: 'uni-2' });
  assert.deepEqual(inserts.map((i) => i.usuario_id).sort(), ['gerente-global', 'gerente-outra']);
});

test('N conta vinculada por código com unidade recorta drivers.view', async () => {
  const { service, inserts } = carregarService(USUARIOS, { memberships: MEMBERSHIPS });
  await service.criarParaEmpresa('empresa-1',
    { tipo: 'conta_vinculada', titulo: 't', mensagem: 'm', dedupe_key: 'k-n-conta' },
    { permissao: 'drivers.view', excluir_usuario_id: 'mot-1', unidade_operacional_id: 'uni-1' });
  assert.deepEqual(inserts.map((i) => i.usuario_id).sort(), ['gerente-global', 'gerente-mesma']);
});

test('N evento de frota com unidade recorta e motorista segue avisado', async () => {
  const { service, inserts } = carregarService(USUARIOS, { memberships: MEMBERSHIPS });
  await service.notificarEventoOperacional({
    empresa_id: 'empresa-1', actor_id: 'autor-1', motorista_id: 'mot-1',
    tipo: 'frota_ativo_atualizado', titulo: 't', mensagem: 'm',
    entidade_tipo: 'ativo', entidade_id: 'ativo-1', event_key: 'frota:ativo-1:v2',
    unidade_operacional_id: 'uni-2',
  });
  assert.deepEqual(inserts.map((i) => i.usuario_id).sort(), ['gerente-global', 'gerente-outra', 'mot-1']);
});

test('N sem unidade e modo legado preservam fan-out atual', async () => {
  const sem = carregarService(USUARIOS, { memberships: MEMBERSHIPS });
  await sem.service.criarParaEmpresa('empresa-1',
    { tipo: 'conta_vinculada', titulo: 't', mensagem: 'm', dedupe_key: 'k-n-sem' },
    { permissao: 'drivers.view', unidade_operacional_id: null });
  assert.equal(sem.inserts.length, 4);
  const legado = carregarService(USUARIOS, { mode: 'legacy', memberships: MEMBERSHIPS });
  await legado.service.criarParaEmpresa('empresa-1',
    { tipo: 'motorista_comissao_alterada', titulo: 't', mensagem: 'm', dedupe_key: 'k-n-legado' },
    { permissao: 'drivers.manage', unidade_operacional_id: 'uni-1' });
  assert.equal(legado.inserts.length, 4);
});

test('N fiação: os 4 chamadores passam a unidade que já têm em mãos', () => {
  const ler = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

  const lanc = ler('controllers/lancamentoAcoesController.js');
  assert.match(lanc, /mapaUnidadesLancamentos/);
  assert.match(lanc, /select\('motorista_id, version, frete_id'\)/);
  assert.match(lanc, /unidade_operacional_id: unidade,/);

  const admin = ler('controllers/adminController.js');
  assert.match(admin, /select\('percentual_comissao, paga_comissao, empresa_id, unidade_operacional_id, empresas!left\(tipo\)'\)/);
  assert.match(admin, /select\('percentual_comissao, empresa_id, unidade_operacional_id, empresas!left\(tipo\)'\)/);
  assert.match(admin, /unidade_operacional_id: atual\.unidade_operacional_id \|\| null/);
  assert.match(admin, /excluir_usuario_id: actorId, unidade_operacional_id/);

  const frota = ler('controllers/fleetController.js');
  assert.match(frota, /resolverUnidadeAtivoPai\(supabase, req\.empresa_id, item\)/); // Frente S: unidade do pai
  assert.match(frota, /unidade_operacional_id: unidade,/);

  const codigo = ler('services/motoristaCodigoService.js');
  assert.match(codigo, /select\('id, empresa_id, cpf, status_cadastro, unidade_operacional_id'\)/);
  assert.match(codigo, /unidade_operacional_id: motorista\.unidade_operacional_id \|\| null/);
});
