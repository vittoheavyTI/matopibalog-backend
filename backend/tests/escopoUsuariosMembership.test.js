'use strict';

// Frente I (sala de guerra, 2026-12-19) — escopo por membership em Usuários:
// getUsuarios/updateUsuario/deleteUsuario. Em escopo enforced restrito
// (filial/regional), usuário sem membership alcançável fica fora da lista e
// update/delete respondem 403 antes de qualquer escrita/exclusão, salvo o
// próprio ator. Super-admin, empresa inteira/global e legado intactos.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

const {
  usuarioAlcancavelNoRecorte,
  precisaRecorteUnidade,
  podeAcessarUnidadeNoRecorte,
} = require('../services/operationalScopeDomainService');

const EMP = 'emp-1';
const limitado = (units, extra = {}) => ({
  mode: 'LIMITED', allowed_unit_ids: units, effective_filter_unit_ids: [],
  include_legacy_unscoped: false, ...extra,
});
const local = (unidade) => ({
  usuario_id: 'alvo', empresa_id: EMP, scope_level: 'LOCAL',
  unidade_operacional_id: unidade, status: 'ativo',
});

test('I puro: restrito alcança LOCAL própria/GLOBAL/REGIONAL que contém a unidade', () => {
  const scope = limitado(['uni-1']);
  const regioes = [
    { regiao_id: 'reg-1', unidade_operacional_id: 'uni-1', status: 'ativo' },
    { regiao_id: 'reg-2', unidade_operacional_id: 'uni-2', status: 'ativo' },
  ];
  const alc = (memberships, extra = {}) => usuarioAlcancavelNoRecorte(
    scope, memberships, regioes, { atorId: 'ator', alvoId: 'alvo', empresaId: EMP, ...extra },
  );
  assert.equal(alc([local('uni-1')]), true);
  assert.equal(alc([local('uni-2')]), false, 'outra unidade fora');
  assert.equal(alc([]), false, 'sem membership fora');
  assert.equal(alc([{ empresa_id: EMP, scope_level: 'GLOBAL', status: 'ativo' }]), true);
  assert.equal(alc([{ empresa_id: null, grupo_id: 'grp-1', scope_level: 'GLOBAL', status: 'ativo' }]), true, 'global corporativo');
  assert.equal(alc([{ empresa_id: EMP, scope_level: 'REGIONAL', regiao_operacional_id: 'reg-1', status: 'ativo' }]), true);
  assert.equal(alc([{ empresa_id: EMP, scope_level: 'REGIONAL', regiao_operacional_id: 'reg-2', status: 'ativo' }]), false);
  assert.equal(alc([{ ...local('uni-1'), status: 'inativo' }]), false, 'membership inativa não alcança');
  assert.equal(alc([{ ...local('uni-1'), empresa_id: 'emp-2' }]), false, 'membership de outra empresa não alcança');
  // Sem membership = legado sem unidade: só com include_legacy_unscoped.
  const legado = limitado(['uni-1'], { include_legacy_unscoped: true });
  assert.equal(usuarioAlcancavelNoRecorte(legado, [], [], { atorId: 'a', alvoId: 'b', empresaId: EMP }), true);
  assert.equal(
    usuarioAlcancavelNoRecorte(legado, [local('uni-2')], [], { atorId: 'a', alvoId: 'b', empresaId: EMP }),
    false, 'com membership de outra unidade, include_legacy não libera',
  );
});

test('I puro: próprio ator sempre; pleno/global/legado alcançam todos; NO_ACCESS só o ator', () => {
  assert.equal(
    usuarioAlcancavelNoRecorte(limitado(['uni-1']), [], [], { atorId: 'ator', alvoId: 'ator', empresaId: EMP }),
    true, 'próprio ator sem membership alcançável',
  );
  for (const mode of ['SUPER_ADMIN', 'GLOBAL', 'GLOBAL_CORPORATE', 'LEGACY_COMPANY']) {
    assert.equal(
      usuarioAlcancavelNoRecorte({ mode, effective_filter_unit_ids: [] }, [], [], { atorId: 'a', alvoId: 'b', empresaId: EMP }),
      true, mode,
    );
  }
  assert.equal(
    usuarioAlcancavelNoRecorte({ mode: 'NO_ACCESS', allowed_unit_ids: [] }, [local('uni-1')], [], { atorId: 'a', alvoId: 'b', empresaId: EMP }),
    false,
  );
  assert.equal(
    usuarioAlcancavelNoRecorte({ mode: 'NO_ACCESS', allowed_unit_ids: [] }, [], [], { atorId: 'a', alvoId: 'a', empresaId: EMP }),
    true, 'NO_ACCESS ainda alcança a si mesmo',
  );
});

// ─── Controller com Supabase fake em memória ────────────────────────────────
const USUARIOS = [
  { id: 'ator', nome: 'Ator', tipo: 'admin', status: 'ativo', empresa_id: EMP, is_super_admin: false, permission_template_id: null, email: 'ator@e.test', empresas: { tipo: 'transportadora' } },
  { id: 'colega', nome: 'Colega', tipo: 'admin', status: 'ativo', empresa_id: EMP, is_super_admin: false, permission_template_id: null, email: 'colega@e.test', empresas: { tipo: 'transportadora' } },
  { id: 'outra', nome: 'Outra Filial', tipo: 'admin', status: 'ativo', empresa_id: EMP, is_super_admin: false, permission_template_id: null, email: 'outra@e.test', empresas: { tipo: 'transportadora' } },
  { id: 'sem-membership', nome: 'Sem Membership', tipo: 'admin', status: 'ativo', empresa_id: EMP, is_super_admin: false, permission_template_id: null, email: 'sem@e.test', empresas: { tipo: 'transportadora' } },
  { id: 'global', nome: 'Global', tipo: 'admin', status: 'ativo', empresa_id: EMP, is_super_admin: false, permission_template_id: null, email: 'global@e.test', empresas: { tipo: 'transportadora' } },
];
const MEMBERSHIPS = [
  { usuario_id: 'ator', empresa_id: EMP, grupo_id: null, scope_level: 'LOCAL', unidade_operacional_id: 'uni-1', regiao_operacional_id: null, status: 'ativo' },
  { usuario_id: 'colega', empresa_id: EMP, grupo_id: null, scope_level: 'LOCAL', unidade_operacional_id: 'uni-1', regiao_operacional_id: null, status: 'ativo' },
  { usuario_id: 'outra', empresa_id: EMP, grupo_id: null, scope_level: 'LOCAL', unidade_operacional_id: 'uni-2', regiao_operacional_id: null, status: 'ativo' },
  { usuario_id: 'global', empresa_id: EMP, grupo_id: null, scope_level: 'GLOBAL', unidade_operacional_id: null, regiao_operacional_id: null, status: 'ativo' },
];

function makeSupabase(escritas) {
  const tabelas = {
    usuarios: USUARIOS,
    usuario_operacional_memberships: MEMBERSHIPS,
    regiao_operacional_unidades: [],
    permission_templates: [],
    user_permission_overrides: [],
    motoristas: [],
  };
  function builder(table) {
    const filtros = [];
    let operacao = 'select';
    const b = {
      select() { return b; },
      eq(col, val) { filtros.push((r) => r[col] === val); return b; },
      neq(col, val) { filtros.push((r) => r[col] !== val); return b; },
      in(col, vals) { filtros.push((r) => vals.includes(r[col])); return b; },
      order() { return b; },
      update(payload) { operacao = 'update'; escritas.push({ table, operacao, payload }); return b; },
      delete() { operacao = 'delete'; escritas.push({ table, operacao }); return b; },
      single() {
        const rows = (tabelas[table] || []).filter((r) => filtros.every((f) => f(r)));
        return Promise.resolve(rows.length
          ? { data: rows[0], error: null }
          : { data: null, error: { message: 'not found' } });
      },
      maybeSingle() {
        const rows = (tabelas[table] || []).filter((r) => filtros.every((f) => f(r)));
        return Promise.resolve({ data: rows[0] || null, error: null });
      },
      then(resolve, reject) {
        const data = operacao === 'select'
          ? (tabelas[table] || []).filter((r) => filtros.every((f) => f(r)))
          : null;
        return Promise.resolve({ data, error: null }).then(resolve, reject);
      },
    };
    return b;
  }
  return {
    from: (t) => builder(t),
    rpc: async (nome, args) => { escritas.push({ rpc: nome, args }); return { data: null, error: null }; },
    auth: {
      admin: {
        listUsers: async () => ({ data: { users: [] } }),
        deleteUser: async (id) => { escritas.push({ authDelete: id }); return { error: null }; },
      },
    },
  };
}

function carregarAdmin(escritas) {
  const p = require.resolve('../controllers/adminController');
  const originalLoad = Module._load;
  delete require.cache[p];
  Module._load = function (request, parent, isMain) {
    if (request === '../config/supabase') return makeSupabase(escritas);
    if (request === '../services/auth/sessionRevocationEvents') {
      return { revogarSessoesDoUsuarioSeSec1: async () => {}, responderErroRevogacao: () => {} };
    }
    if (request === '../middlewares/requirePermission') {
      return { ensureEffective: async () => ({ permissions: { 'users.manage': true } }) };
    }
    if (request === '../services/notificacaoService') {
      return { criarParaEmpresa: async () => {}, criarParaUsuario: async () => {} };
    }
    if (request === '../services/planoLimiteService') {
      return { avaliarLimiteMotoristas: async () => ({ ok: true }), montarErroLimiteMotoristas: () => ({}) };
    }
    if (request === '../services/operationalScopeService') {
      return {
        resolverEscopoOperacional: async (req) => req.__scope,
        precisaRecorteUnidade,
        podeAcessarUnidadeNoRecorte,
        usuarioAlcancavelNoRecorte,
      };
    }
    return originalLoad.call(this, request, parent, isMain);
  };
  const controller = require(p);
  Module._load = originalLoad;
  delete require.cache[p];
  return controller;
}

const resMock = () => ({
  statusCode: 200, body: null,
  status(code) { this.statusCode = code; return this; },
  json(body) { this.body = body; return this; },
});
const reqBase = (scope, extra = {}) => ({
  user: { uid: 'ator', is_super_admin: false },
  empresa_id: EMP, query: {}, params: {}, body: {}, __scope: scope, ...extra,
});

test('I controller: lista restrita não traz outra unidade nem sem membership', async () => {
  const controller = carregarAdmin([]);
  const res = resMock();
  await controller.getUsuarios(reqBase(limitado(['uni-1'])), res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body.map((u) => u.id).sort(), ['ator', 'colega', 'global']);
});

test('I controller: update/delete de outra unidade e sem membership = 403 sem escrever', async () => {
  for (const alvo of ['outra', 'sem-membership']) {
    const escritas = [];
    const controller = carregarAdmin(escritas);
    let res = resMock();
    await controller.updateUsuario(
      reqBase(limitado(['uni-1']), { params: { id: alvo }, body: { nome: 'Novo Nome' } }), res,
    );
    assert.equal(res.statusCode, 403, `update ${alvo}`);
    assert.deepEqual(escritas, [], `update ${alvo} não escreveu`);

    res = resMock();
    await controller.deleteUsuario(
      reqBase(limitado(['uni-1']), { params: { id: alvo } }), res,
    );
    assert.equal(res.statusCode, 403, `delete ${alvo}`);
    assert.deepEqual(escritas, [], `delete ${alvo} não excluiu nada`);
  }
});

test('I controller: próprio ator e colega da unidade seguem editáveis no restrito', async () => {
  const escritas = [];
  const controller = carregarAdmin(escritas);
  let res = resMock();
  await controller.updateUsuario(
    reqBase(limitado(['uni-1']), { params: { id: 'ator' }, body: { nome: 'Ator Editado' } }), res,
  );
  assert.equal(res.statusCode, 200, 'próprio ator');
  res = resMock();
  await controller.updateUsuario(
    reqBase(limitado(['uni-1']), { params: { id: 'colega' }, body: { nome: 'Colega Editado' } }), res,
  );
  assert.equal(res.statusCode, 200, 'colega da unidade');
  assert.equal(escritas.filter((e) => e.rpc === 'atualizar_usuario_guardando_ultimo_admin').length, 2);
});

test('I controller: global e legado intactos (lista completa, update de outra unidade ok)', async () => {
  for (const scope of [
    { mode: 'GLOBAL', allowed_unit_ids: ['uni-1', 'uni-2'], effective_filter_unit_ids: [], include_legacy_unscoped: true },
    { mode: 'LEGACY_COMPANY', allowed_unit_ids: ['uni-1', 'uni-2'], effective_filter_unit_ids: [], include_legacy_unscoped: true },
  ]) {
    const escritas = [];
    const controller = carregarAdmin(escritas);
    let res = resMock();
    await controller.getUsuarios(reqBase(scope), res);
    assert.equal(res.statusCode, 200, scope.mode);
    assert.equal(res.body.length, USUARIOS.length, `${scope.mode} lista todos`);
    res = resMock();
    await controller.updateUsuario(
      reqBase(scope, { params: { id: 'outra' }, body: { nome: 'Editada' } }), res,
    );
    assert.equal(res.statusCode, 200, `${scope.mode} update outra unidade`);
  }
});

// Fiação: guardas antes das escritas/exclusões (regressão de remoção).
test('I fiação: guarda de escopo antes de RPC/delete em update/delete', () => {
  const admin = fs.readFileSync(path.join(__dirname, '..', 'controllers/adminController.js'), 'utf8');
  const guardas = [...admin.matchAll(/usuário fora do seu escopo de unidade/g)];
  // Frente J somou perfil de acesso + reset de senha às guardas da Frente I.
  assert.equal(guardas.length, 4, 'perfil + reset + update + delete com a guarda');
  const guardaUpdate = admin.indexOf('usuário fora do seu escopo de unidade', admin.indexOf('exports.updateUsuario'));
  assert.ok(guardaUpdate < admin.indexOf("rpc('atualizar_usuario_guardando_ultimo_admin'"));
  const guardaDelete = admin.indexOf('usuário fora do seu escopo de unidade', admin.indexOf('exports.deleteUsuario'));
  assert.ok(guardaDelete < admin.indexOf("from('despesas').delete()", guardaDelete));
  assert.match(admin, /filtrarUsuariosPorEscopo\(req, usuariosDb, empresaAlvo\)/);
});
