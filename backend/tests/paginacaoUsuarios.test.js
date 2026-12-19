'use strict';

// Frente Q (sala de guerra, 2026-12-19) — paginação opt-in de Usuários,
// resíduo da Frente M. Sem parâmetros a resposta segue o array completo de
// sempre; com pagina/limite/busca/categoria/empresa_filtro vira envelope
// { dados, total, pagina, limite, total_paginas, contagem }, com busca,
// contadores e página no servidor DEPOIS do recorte por membership
// (Frente I), da invisibilidade de plataforma e dos órfãos do super-admin.

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

const {
  usuarioAlcancavelNoRecorte,
  precisaRecorteUnidade,
  podeAcessarUnidadeNoRecorte,
} = require('../services/operationalScopeDomainService');

const EMP = 'emp-1';
const EMP2 = 'emp-2';
const limitado = (units) => ({
  mode: 'LIMITED', allowed_unit_ids: units, effective_filter_unit_ids: [],
  include_legacy_unscoped: false,
});
const GLOBAL = { mode: 'GLOBAL', allowed_unit_ids: [], effective_filter_unit_ids: [] };

const linha = (id, nome, extra = {}) => ({
  id, nome, tipo: 'admin', status: 'ativo', empresa_id: EMP,
  is_super_admin: false, permission_template_id: null,
  email: `${id}@e.test`, empresas: { tipo: 'transportadora' }, ...extra,
});

// Ordem como o banco entrega (nome ascendente); órfão do Auth vai no fim.
const USUARIOS = [
  linha('ator', 'Ator'),
  linha('colega', 'Colega'),
  linha('jose', 'José Vinculado', { tipo: 'motorista' }),
  linha('outra', 'Outra Filial'),
  linha('plataforma', 'Suporte Plataforma', { is_super_admin: true }),
  linha('autonomo', 'Zé Autônomo', {
    tipo: 'motorista', empresa_id: EMP2, empresas: { tipo: 'autonomo' },
  }),
  linha('legado', 'Zuleica Legada', { tipo: 'operador' }),
];
const MEMBERSHIPS = [
  { usuario_id: 'ator', empresa_id: EMP, grupo_id: null, scope_level: 'LOCAL', unidade_operacional_id: 'uni-1', regiao_operacional_id: null, status: 'ativo' },
  { usuario_id: 'colega', empresa_id: EMP, grupo_id: null, scope_level: 'LOCAL', unidade_operacional_id: 'uni-1', regiao_operacional_id: null, status: 'ativo' },
  { usuario_id: 'jose', empresa_id: EMP, grupo_id: null, scope_level: 'LOCAL', unidade_operacional_id: 'uni-1', regiao_operacional_id: null, status: 'ativo' },
  { usuario_id: 'outra', empresa_id: EMP, grupo_id: null, scope_level: 'LOCAL', unidade_operacional_id: 'uni-2', regiao_operacional_id: null, status: 'ativo' },
  { usuario_id: 'legado', empresa_id: EMP, grupo_id: null, scope_level: 'LOCAL', unidade_operacional_id: 'uni-1', regiao_operacional_id: null, status: 'ativo' },
];

function makeSupabase() {
  const tabelas = {
    usuarios: USUARIOS,
    usuario_operacional_memberships: MEMBERSHIPS,
    regiao_operacional_unidades: [],
    permission_templates: [],
    permission_template_permissions: [],
    user_permission_overrides: [],
    empresas: [
      { id: EMP, tipo: 'transportadora', plano_id: null, operational_scope_mode: 'legacy', planos: null },
      { id: EMP2, tipo: 'autonomo', plano_id: null, operational_scope_mode: 'legacy', planos: null },
    ],
    funcionalidades: [],
    plano_funcionalidades: [],
    empresa_funcionalidades: [],
    unidades_operacionais: [],
    regioes_operacionais: [],
  };
  const estado = { listUsersChamadas: 0, consultas: [] };
  function builder(table) {
    const filtros = [];
    const b = {
      select() { return b; },
      eq(col, val) { filtros.push((r) => r[col] === val); return b; },
      neq(col, val) { filtros.push((r) => r[col] !== val); return b; },
      in(col, vals) { filtros.push((r) => vals.includes(r[col])); return b; },
      order() { return b; },
      maybeSingle() {
        estado.consultas.push(table);
        const data = (tabelas[table] || []).filter((r) => filtros.every((f) => f(r)));
        return Promise.resolve({ data: data[0] || null, error: null });
      },
      then(resolve, reject) {
        estado.consultas.push(table);
        const data = (tabelas[table] || []).filter((r) => filtros.every((f) => f(r)));
        return Promise.resolve({ data, error: null }).then(resolve, reject);
      },
    };
    return b;
  }
  const supabase = {
    from: (t) => builder(t),
    rpc: async () => ({ data: null, error: null }),
    auth: {
      admin: {
        listUsers: async () => {
          estado.listUsersChamadas += 1;
          return {
            data: {
              users: [
                { id: 'ator', email: 'ator@e.test', user_metadata: { nome: 'Ator' } },
                { id: 'orfao', email: 'orfao@e.test', user_metadata: { nome: 'Órfão' } },
              ],
            },
            error: null,
          };
        },
      },
    },
  };
  return { supabase, estado };
}

function carregarAdmin(supabase) {
  const p = require.resolve('../controllers/adminController');
  const originalLoad = Module._load;
  delete require.cache[p];
  Module._load = function (request, parent, isMain) {
    if (request === '../config/supabase') return supabase;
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
const reqBase = (scope, query = {}) => ({
  user: { uid: 'ator', is_super_admin: false },
  empresa_id: EMP, query, params: {}, body: {}, __scope: scope,
});
const reqSuper = (query = {}) => ({
  user: { uid: 'super', is_super_admin: true },
  empresa_id: EMP, query, params: {}, body: {}, __scope: GLOBAL,
});

test('Q: sem parâmetros a resposta continua o array completo (legado intacto)', async () => {
  const { supabase } = makeSupabase();
  const controller = carregarAdmin(supabase);
  const res = resMock();
  await controller.getUsuarios(reqBase(GLOBAL), res);
  assert.equal(res.statusCode, 200);
  assert.ok(Array.isArray(res.body), 'sem paginação = array, como os outros consumidores esperam');
  assert.deepEqual(res.body.map((u) => u.id), ['ator', 'colega', 'jose', 'outra', 'legado']);
});

test('Q: página/total/total_paginas e contadores sobre a busca', async () => {
  const { supabase } = makeSupabase();
  const controller = carregarAdmin(supabase);

  const p1 = resMock();
  await controller.getUsuarios(reqBase(GLOBAL, { pagina: '1', limite: '2' }), p1);
  assert.equal(p1.statusCode, 200);
  assert.deepEqual(p1.body.dados.map((u) => u.id), ['ator', 'colega']);
  assert.equal(p1.body.total, 5);
  assert.equal(p1.body.pagina, 1);
  assert.equal(p1.body.limite, 2);
  assert.equal(p1.body.total_paginas, 3);
  assert.deepEqual(p1.body.contagem, {
    todos: 5, admins: 3, vinculados: 1, autonomos: 0, superadmins: 0, outros: 1,
  });

  const p3 = resMock();
  await controller.getUsuarios(reqBase(GLOBAL, { pagina: '3', limite: '2' }), p3);
  assert.deepEqual(p3.body.dados.map((u) => u.id), ['legado']);

  // Página além do fim volta para a última válida, sem lista vazia enganosa.
  const alem = resMock();
  await controller.getUsuarios(reqBase(GLOBAL, { pagina: '99', limite: '2' }), alem);
  assert.equal(alem.body.pagina, 3);
  assert.deepEqual(alem.body.dados.map((u) => u.id), ['legado']);
});

test('Q: busca global sem acento/caixa e categoria no servidor', async () => {
  const { supabase } = makeSupabase();
  const controller = carregarAdmin(supabase);

  const busca = resMock();
  await controller.getUsuarios(reqBase(GLOBAL, { pagina: '1', limite: '25', busca: 'jose' }), busca);
  assert.deepEqual(busca.body.dados.map((u) => u.id), ['jose'], 'busca acha José sem acento');
  assert.equal(busca.body.total, 1);
  assert.equal(busca.body.contagem.todos, 1, 'contador reflete a busca');

  const categoria = resMock();
  await controller.getUsuarios(reqBase(GLOBAL, { pagina: '1', limite: '25', categoria: 'vinculados' }), categoria);
  assert.deepEqual(categoria.body.dados.map((u) => u.id), ['jose']);
  assert.equal(categoria.body.total, 1);
  assert.equal(categoria.body.contagem.todos, 5, 'contador é sobre a busca, não sobre a categoria');
  assert.equal(categoria.body.contagem.admins, 3);
});

test('Q: recorte por membership (Frente I) vale dentro da paginação', async () => {
  const { supabase } = makeSupabase();
  const controller = carregarAdmin(supabase);
  const res = resMock();
  await controller.getUsuarios(reqBase(limitado(['uni-1']), { pagina: '1', limite: '25' }), res);
  assert.deepEqual(
    res.body.dados.map((u) => u.id),
    ['ator', 'colega', 'jose', 'legado'],
    'outra filial e plataforma fora, mesmo paginando',
  );
  assert.equal(res.body.total, 4);
  assert.equal(res.body.contagem.todos, 4, 'contador não vaza quem está fora do recorte');

  // Buscar quem está fora do recorte não encontra.
  const busca = resMock();
  await controller.getUsuarios(
    reqBase(limitado(['uni-1']), { pagina: '1', limite: '25', busca: 'Outra' }), busca);
  assert.equal(busca.body.total, 0);
  assert.deepEqual(busca.body.dados, []);
});

test('Q: super-admin pagina com órfão no fim, empresa_filtro e categorias de plataforma', async () => {
  const { supabase, estado } = makeSupabase();
  const controller = carregarAdmin(supabase);

  const res = resMock();
  await controller.getUsuarios(reqSuper({ pagina: '1', limite: '100' }), res);
  assert.deepEqual(
    res.body.dados.map((u) => u.id),
    ['ator', 'colega', 'jose', 'outra', 'plataforma', 'autonomo', 'legado', 'orfao'],
    'super vê todas as empresas + órfão no fim, sem duplicar quem tem linha',
  );
  assert.deepEqual(res.body.contagem, {
    todos: 8, admins: 4, vinculados: 1, autonomos: 1, superadmins: 1, outros: 1,
  });
  assert.equal(estado.listUsersChamadas, 1, 'uma leitura do Auth por requisição paginada');

  const empresa = resMock();
  await controller.getUsuarios(reqSuper({ pagina: '1', limite: '100', empresa_filtro: EMP2 }), empresa);
  assert.deepEqual(empresa.body.dados.map((u) => u.id), ['autonomo'],
    'empresa_filtro exclui órfão sem empresa, como o filtro em memória fazia');

  const autonomos = resMock();
  await controller.getUsuarios(reqSuper({ pagina: '1', limite: '100', categoria: 'autonomos' }), autonomos);
  assert.deepEqual(autonomos.body.dados.map((u) => u.id), ['autonomo']);
});

test('Q: parâmetros inválidos respondem 400 em pt-BR, limite tem teto', async () => {
  const { supabase } = makeSupabase();
  const controller = carregarAdmin(supabase);

  for (const query of [{ pagina: '0' }, { pagina: 'x' }, { limite: '0' }, { categoria: 'nada' }]) {
    const res = resMock();
    await controller.getUsuarios(reqBase(GLOBAL, query), res);
    assert.equal(res.statusCode, 400, JSON.stringify(query));
    assert.match(res.body.message, /paginação inválidos/);
  }

  const teto = resMock();
  await controller.getUsuarios(reqBase(GLOBAL, { pagina: '1', limite: '5000' }), teto);
  assert.equal(teto.statusCode, 200);
  assert.equal(teto.body.limite, 100, 'limite é limitado a 100 por página');
});
