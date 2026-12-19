'use strict';

// Frente J (sala de guerra, 2026-12-19) — guarda de membership/escopo em
// alterarPerfilDeAcesso e resetSenhaUsuario, continuação da Frente I
// (PR #799). Ator em escopo enforced restrito não troca perfil nem reseta
// senha de usuário fora do seu recorte: 403 antes de autorizar/gravar/tocar
// o Auth. Super-admin, sem restrição (global/legado), próprio ator e Sênior
// de Suporte (superfície Júnior/Pleno) preservados. Só mocks — nenhuma
// senha real é tocada.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

const { usuarioAlcancavelNoRecorte } = require('../services/operationalScopeDomainService');

const EMP = 'emp-1';
const limitado = (units, extra = {}) => ({
  mode: 'LIMITED', allowed_unit_ids: units, effective_filter_unit_ids: [],
  include_legacy_unscoped: false, ...extra,
});
const u = (id, tipo = 'admin', extra = {}) => ({
  id, nome: id, tipo, status: 'ativo', empresa_id: EMP,
  is_super_admin: false, permission_template_id: null, ...extra,
});
const USUARIOS = [
  u('ator'), u('colega'), u('outra'), u('sem-membership'),
  u('mot-colega', 'motorista'), u('mot-outra', 'motorista'), u('mot-sem', 'motorista'),
  u('junior', 'admin', { permission_template_id: 'tpl-junior' }),
];
const mLocal = (usuario_id, unidade) => ({
  usuario_id, empresa_id: EMP, grupo_id: null, scope_level: 'LOCAL',
  unidade_operacional_id: unidade, regiao_operacional_id: null, status: 'ativo',
});
const MEMBERSHIPS = [
  mLocal('ator', 'uni-1'), mLocal('colega', 'uni-1'), mLocal('outra', 'uni-2'),
  mLocal('mot-colega', 'uni-1'), mLocal('mot-outra', 'uni-2'),
];
const TEMPLATES = [{ id: 'tpl-junior', empresa_id: EMP, stable_key: 'analista_junior_suporte_ti' }];

function makeSupabase(escritas) {
  const tabelas = {
    usuarios: USUARIOS,
    usuario_operacional_memberships: MEMBERSHIPS,
    regiao_operacional_unidades: [],
    permission_templates: TEMPLATES,
    user_permission_overrides: [],
  };
  function builder(table) {
    const filtros = [];
    let operacao = 'select';
    const b = {
      select() { return b; },
      eq(col, val) { filtros.push((r) => r[col] === val); return b; },
      in(col, vals) { filtros.push((r) => vals.includes(r[col])); return b; },
      update(payload) { operacao = 'update'; escritas.push({ table, operacao, payload }); return b; },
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
        updateUserById: async (id, payload) => {
          escritas.push({ authUpdate: id, temSenha: Boolean(payload?.password) });
          return { data: { user: { id } }, error: null };
        },
      },
    },
  };
}

function carregarAdmin(escritas, { permissoes = { 'users.manage': true }, autorizacoes = [] } = {}) {
  // alterarPerfilDeAcesso faz require preguiçoso de assignableTemplates na
  // chamada (não no load): o mock precisa morar no cache de módulos.
  const assignablePath = require.resolve('../services/permissions/assignableTemplates');
  require.cache[assignablePath] = {
    exports: {
      autorizarAtribuicao: async (_supabase, args) => {
        autorizacoes.push(args);
        return { ok: true, membership: null, escopo_rotulo: null };
      },
      listarPerfisAtribuiveis: async () => ({ itens: [], matriz: null }),
    },
  };
  const p = require.resolve('../controllers/adminController');
  const originalLoad = Module._load;
  delete require.cache[p];
  Module._load = function (request, parent, isMain) {
    if (request === '../config/supabase') return makeSupabase(escritas);
    if (request === '../services/auth/sessionRevocationEvents') {
      return { revogarSessoesDoUsuarioSeSec1: async () => {}, responderErroRevogacao: () => {} };
    }
    if (request === '../middlewares/requirePermission') {
      return { ensureEffective: async () => ({ permissions: permissoes }) };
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
        precisaRecorteUnidade: () => false,
        podeAcessarUnidadeNoRecorte: () => true,
        usuarioAlcancavelNoRecorte,
      };
    }
    if (request === '../services/permissions/assignableTemplates') {
      return {
        autorizarAtribuicao: async (_supabase, args) => {
          autorizacoes.push(args);
          return { ok: true, membership: null, escopo_rotulo: null };
        },
        listarPerfisAtribuiveis: async () => ({ itens: [], matriz: null }),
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
const trocarPerfil = (controller, scope, alvo, extra = {}) => {
  const res = resMock();
  return controller.alterarPerfilDeAcesso(reqBase(scope, {
    params: { id: alvo },
    body: { perfil_acesso_id: 'tpl-novo', escopo: { unidade_operacional_id: 'uni-1' } },
    ...extra,
  }), res).then(() => res);
};
const resetarSenha = (controller, scope, alvo, extra = {}) => {
  const res = resMock();
  return controller.resetSenhaUsuario(reqBase(scope, {
    params: { id: alvo }, body: { nova_senha: 'senha-de-teste' }, ...extra,
  }), res).then(() => res);
};

test('J controller: restrito não troca perfil de outra unidade/sem membership (403, zero escrita)', async () => {
  for (const alvo of ['outra', 'sem-membership']) {
    const escritas = [];
    const autorizacoes = [];
    const controller = carregarAdmin(escritas, { autorizacoes });
    const res = await trocarPerfil(controller, limitado(['uni-1']), alvo);
    assert.equal(res.statusCode, 403, alvo);
    assert.deepEqual(escritas, [], `${alvo}: nenhuma RPC/escrita`);
    assert.deepEqual(autorizacoes, [], `${alvo}: nem autorizou a atribuição`);
  }
});

test('J controller: restrito não reseta senha de motorista de outra unidade/sem membership', async () => {
  for (const alvo of ['mot-outra', 'mot-sem']) {
    const escritas = [];
    const controller = carregarAdmin(escritas);
    const res = await resetarSenha(controller, limitado(['uni-1']), alvo);
    assert.equal(res.statusCode, 403, alvo);
    assert.deepEqual(escritas, [], `${alvo}: Auth e banco intocados`);
  }
});

test('J controller: colega da unidade e próprio ator seguem no restrito; escopo do corpo chega à autorização', async () => {
  const escritas = [];
  const autorizacoes = [];
  const controller = carregarAdmin(escritas, { autorizacoes });
  let res = await trocarPerfil(controller, limitado(['uni-1']), 'colega');
  assert.equal(res.statusCode, 200, 'colega da unidade');
  // Regressão do sombreamento: o escopo pedido pela tela, não { super, senior }.
  assert.deepEqual(autorizacoes[0].escopo, { unidade_operacional_id: 'uni-1' });
  res = await trocarPerfil(controller, limitado(['uni-1']), 'ator');
  assert.equal(res.statusCode, 200, 'próprio ator');
  res = await resetarSenha(controller, limitado(['uni-1']), 'mot-colega');
  assert.equal(res.statusCode, 200, 'motorista da unidade');
  assert.equal(escritas.filter((e) => e.authUpdate === 'mot-colega').length, 1);
});

test('J controller: global, legado e super-admin intactos', async () => {
  for (const scope of [
    { mode: 'GLOBAL', allowed_unit_ids: ['uni-1', 'uni-2'], effective_filter_unit_ids: [], include_legacy_unscoped: true },
    { mode: 'LEGACY_COMPANY', allowed_unit_ids: ['uni-1', 'uni-2'], effective_filter_unit_ids: [], include_legacy_unscoped: true },
  ]) {
    const escritas = [];
    const controller = carregarAdmin(escritas);
    assert.equal((await trocarPerfil(controller, scope, 'outra')).statusCode, 200, `${scope.mode} perfil`);
    assert.equal((await resetarSenha(controller, scope, 'mot-outra')).statusCode, 200, `${scope.mode} senha`);
  }
  // Super-admin: nem a guarda nem o recorte de motorista/empresa se aplicam.
  const escritas = [];
  const controller = carregarAdmin(escritas);
  const superReq = { user: { uid: 'super', is_super_admin: true } };
  assert.equal((await trocarPerfil(controller, limitado(['uni-1']), 'outra', superReq)).statusCode, 200, 'super perfil');
  assert.equal((await resetarSenha(controller, limitado(['uni-1']), 'mot-outra', superReq)).statusCode, 200, 'super senha');
});

test('J controller: Sênior de Suporte segue gerenciando Júnior fora do recorte', async () => {
  const escritas = [];
  const controller = carregarAdmin(escritas, {
    permissoes: { 'support.team.manage': true },
  });
  const res = await trocarPerfil(controller, limitado(['uni-1']), 'junior');
  assert.equal(res.statusCode, 200, 'superfície Júnior/Pleno preservada');
});

test('J fiação: guardas antes da RPC de perfil e do updateUserById', () => {
  const admin = fs.readFileSync(path.join(__dirname, '..', 'controllers/adminController.js'), 'utf8');
  const trechoPerfil = admin.slice(admin.indexOf('exports.alterarPerfilDeAcesso'), admin.indexOf('exports.getPerfisAtribuiveis'));
  assert.ok(trechoPerfil.indexOf('usuarioForaDoEscopo') < trechoPerfil.indexOf("rpc('atribuir_template_guardando_ultimo_admin'"));
  assert.match(trechoPerfil, /escopo: escopo \|\| \{\}/, 'escopo do corpo, sem sombreamento');
  const trechoReset = admin.slice(admin.indexOf('exports.resetSenhaUsuario'), admin.indexOf('exports.updateUsuario'));
  assert.ok(trechoReset.indexOf('usuarioForaDoEscopo') < trechoReset.indexOf('auth.admin.updateUserById'));
});
