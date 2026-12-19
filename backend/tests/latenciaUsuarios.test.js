'use strict';

// Frente M (sala de guerra, 2026-12-19) — latência da listagem de Usuários:
// camadas sequenciais viram paralelo e órfãos do Auth ganham cache curto.
// Comportamento preservado: recorte por membership (Frente I), invisibilidade
// de usuário de plataforma para cliente, selo de escopo fail-open e órfãos
// só para super-admin. Sem migration, sem mudar campo da resposta.

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

const {
  usuarioAlcancavelNoRecorte,
  precisaRecorteUnidade,
  podeAcessarUnidadeNoRecorte,
} = require('../services/operationalScopeDomainService');
const { carregarContextoMatriz } = require('../services/permissions/perfilPlanoEstrutura');

const EMP = 'emp-1';
const limitado = (units) => ({
  mode: 'LIMITED', allowed_unit_ids: units, effective_filter_unit_ids: [],
  include_legacy_unscoped: false,
});
const GLOBAL = { mode: 'GLOBAL', allowed_unit_ids: [], effective_filter_unit_ids: [] };

const USUARIOS = [
  { id: 'ator', nome: 'Ator', tipo: 'admin', status: 'ativo', empresa_id: EMP, is_super_admin: false, permission_template_id: 'tpl-1', email: 'ator@e.test', empresas: { tipo: 'transportadora' } },
  { id: 'colega', nome: 'Colega', tipo: 'admin', status: 'ativo', empresa_id: EMP, is_super_admin: false, permission_template_id: null, email: 'colega@e.test', empresas: { tipo: 'transportadora' } },
  { id: 'outra', nome: 'Outra Filial', tipo: 'admin', status: 'ativo', empresa_id: EMP, is_super_admin: false, permission_template_id: null, email: 'outra@e.test', empresas: { tipo: 'transportadora' } },
  { id: 'plataforma', nome: 'Suporte Plataforma', tipo: 'admin', status: 'ativo', empresa_id: EMP, is_super_admin: true, permission_template_id: null, email: 'suporte@e.test', empresas: { tipo: 'transportadora' } },
];
const MEMBERSHIPS = [
  { usuario_id: 'ator', empresa_id: EMP, grupo_id: null, scope_level: 'LOCAL', unidade_operacional_id: 'uni-1', regiao_operacional_id: null, status: 'ativo' },
  { usuario_id: 'colega', empresa_id: EMP, grupo_id: null, scope_level: 'LOCAL', unidade_operacional_id: 'uni-1', regiao_operacional_id: null, status: 'ativo' },
  { usuario_id: 'outra', empresa_id: EMP, grupo_id: null, scope_level: 'LOCAL', unidade_operacional_id: 'uni-2', regiao_operacional_id: null, status: 'ativo' },
  { usuario_id: 'plataforma', empresa_id: EMP, grupo_id: null, scope_level: 'GLOBAL', unidade_operacional_id: null, regiao_operacional_id: null, status: 'ativo' },
];

// Supabase fake instrumentado: registra início de cada consulta e permite
// segurar a N-ésima consulta de uma tabela numa promessa pendente, para
// provar que as consultas seguintes começam sem esperar por ela.
function makeSupabase(opcoes = {}) {
  const tabelas = {
    usuarios: USUARIOS,
    usuario_operacional_memberships: MEMBERSHIPS,
    regiao_operacional_unidades: [],
    permission_templates: [{ id: 'tpl-1', stable_key: 'administrador', display_name: 'Administrador' }],
    permission_template_permissions: [],
    user_permission_overrides: [],
    empresas: [{ id: EMP, tipo: 'transportadora', plano_id: null, operational_scope_mode: 'legacy', planos: null }],
    funcionalidades: [],
    plano_funcionalidades: [],
    empresa_funcionalidades: [],
    unidades_operacionais: [],
    regioes_operacionais: [],
  };
  const estado = {
    iniciadas: [], // tabelas na ordem em que a consulta começou
    contagem: new Map(),
    liberar: null, // resolve da consulta segurada
    listUsersChamadas: 0,
  };
  function resultado(table, filtros) {
    if (opcoes.erroTabela === table) return { data: null, error: { message: 'falha simulada' } };
    const data = (tabelas[table] || []).filter((r) => filtros.every((f) => f(r)));
    return { data, error: null };
  }
  function builder(table) {
    const filtros = [];
    const b = {
      select() { return b; },
      eq(col, val) { filtros.push((r) => r[col] === val); return b; },
      neq(col, val) { filtros.push((r) => r[col] !== val); return b; },
      in(col, vals) { filtros.push((r) => vals.includes(r[col])); return b; },
      order() { return b; },
      maybeSingle() {
        estado.iniciadas.push(table);
        const r = resultado(table, filtros);
        return Promise.resolve({ data: r.data?.[0] || null, error: r.error });
      },
      then(resolve, reject) {
        estado.iniciadas.push(table);
        const vez = (estado.contagem.get(table) || 0) + 1;
        estado.contagem.set(table, vez);
        if (opcoes.segurar && opcoes.segurar.tabela === table && opcoes.segurar.vez === vez) {
          return new Promise((res) => { estado.liberar = () => res(resultado(table, filtros)); })
            .then(resolve, reject);
        }
        return Promise.resolve(resultado(table, filtros)).then(resolve, reject);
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
const reqBase = (scope, extra = {}) => ({
  user: { uid: 'ator', is_super_admin: false },
  empresa_id: EMP, query: {}, params: {}, body: {}, __scope: scope, ...extra,
});
const reqSuper = () => ({
  user: { uid: 'super', is_super_admin: true },
  empresa_id: EMP, query: {}, params: {}, body: {}, __scope: GLOBAL,
});
const flush = async () => { for (let i = 0; i < 5; i += 1) await new Promise(setImmediate); };

test('M: recorte por membership e invisibilidade de plataforma preservados', async () => {
  const { supabase } = makeSupabase();
  const controller = carregarAdmin(supabase);

  const resRestrito = resMock();
  await controller.getUsuarios(reqBase(limitado(['uni-1'])), resRestrito);
  assert.equal(resRestrito.statusCode, 200);
  assert.deepEqual(
    resRestrito.body.map((u) => u.id).sort(),
    ['ator', 'colega'],
    'restrito: outra filial e plataforma fora, mesmo com filtros em paralelo',
  );

  const resGlobal = resMock();
  await controller.getUsuarios(reqBase(GLOBAL), resGlobal);
  assert.deepEqual(
    resGlobal.body.map((u) => u.id).sort(),
    ['ator', 'colega', 'outra'],
    'global: todos da empresa menos plataforma',
  );
  const ator = resGlobal.body.find((u) => u.id === 'ator');
  assert.equal(ator.perfil_acesso_nome, 'Administrador');
  assert.match(ator.escopo_rotulo, /^Escopo: Filial/);
});

test('M: plataforma e recorte por escopo começam em paralelo', async () => {
  // Segura a 1ª consulta de overrides (classificação de plataforma): a
  // consulta de memberships do recorte precisa começar sem esperar por ela.
  const { supabase, estado } = makeSupabase({
    segurar: { tabela: 'user_permission_overrides', vez: 1 },
  });
  const controller = carregarAdmin(supabase);
  const res = resMock();
  const promessa = controller.getUsuarios(reqBase(limitado(['uni-1'])), res);
  await flush();
  assert.ok(
    estado.iniciadas.includes('usuario_operacional_memberships'),
    `memberships do recorte começaram com plataforma pendente: ${estado.iniciadas.join(',')}`,
  );
  estado.liberar();
  await promessa;
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body.map((u) => u.id).sort(), ['ator', 'colega']);
});

test('M: memberships do selo e contexto da matriz na mesma camada dos templates', async () => {
  // Escopo global (recorte não consulta memberships). Segura a 2ª consulta
  // de templates (a 1ª é da classificação de plataforma; a 2ª é a camada
  // templates/overrides/Auth/selo): memberships do selo e empresas do
  // contexto precisam começar sem esperar pelos templates.
  const { supabase, estado } = makeSupabase({
    segurar: { tabela: 'permission_templates', vez: 2 },
  });
  const controller = carregarAdmin(supabase);
  const res = resMock();
  const promessa = controller.getUsuarios(reqBase(GLOBAL), res);
  await flush();
  assert.ok(estado.iniciadas.includes('usuario_operacional_memberships'), 'memberships do selo em paralelo');
  assert.ok(estado.iniciadas.includes('empresas'), 'contexto da matriz em paralelo');
  assert.ok(estado.iniciadas.includes('funcionalidades'), 'catálogo do contexto em paralelo');
  estado.liberar();
  await promessa;
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body.map((u) => u.id).sort(), ['ator', 'colega', 'outra']);
});

test('M: órfãos do Auth com cache curto, só super-admin, sem duplicar quem tem linha', async () => {
  delete process.env.ORFAOS_AUTH_CACHE_TTL_MS;
  const { supabase, estado } = makeSupabase();
  const controller = carregarAdmin(supabase);

  const res1 = resMock();
  await controller.getUsuarios(reqSuper(), res1);
  assert.equal(res1.statusCode, 200);
  const orfaos1 = res1.body.filter((u) => u._orphan);
  assert.deepEqual(orfaos1.map((u) => u.id), ['orfao'], 'órfão aparece; ator com linha não duplica');

  const res2 = resMock();
  await controller.getUsuarios(reqSuper(), res2);
  assert.equal(estado.listUsersChamadas, 1, 'segunda abertura dentro do TTL não relê o Auth');
  assert.deepEqual(res2.body.filter((u) => u._orphan).map((u) => u.id), ['orfao']);

  // Cliente nunca dispara listUsers nem vê órfão (cache não vaza escopo).
  const resCliente = resMock();
  await controller.getUsuarios(reqBase(GLOBAL), resCliente);
  assert.equal(estado.listUsersChamadas, 1);
  assert.equal(resCliente.body.some((u) => u._orphan), false);
});

test('M: ORFAOS_AUTH_CACHE_TTL_MS=0 desliga o cache de órfãos', async () => {
  process.env.ORFAOS_AUTH_CACHE_TTL_MS = '0';
  try {
    const { supabase, estado } = makeSupabase();
    const controller = carregarAdmin(supabase);
    await controller.getUsuarios(reqSuper(), resMock());
    await controller.getUsuarios(reqSuper(), resMock());
    assert.equal(estado.listUsersChamadas, 2);
  } finally {
    delete process.env.ORFAOS_AUTH_CACHE_TTL_MS;
  }
});

test('M: erro nas memberships do selo continua fail-open (lista responde)', async () => {
  const { supabase } = makeSupabase({ erroTabela: 'usuario_operacional_memberships' });
  const controller = carregarAdmin(supabase);
  const res = resMock();
  await controller.getUsuarios(reqBase(GLOBAL), res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body.map((u) => u.id).sort(), ['ator', 'colega', 'outra']);
  assert.ok(res.body.every((u) => typeof u.escopo_rotulo === 'string'));
});

test('M: carregarContextoMatriz busca empresa e catálogo em paralelo', async () => {
  const { supabase, estado } = makeSupabase();
  const contexto = await carregarContextoMatriz(supabase, EMP);
  assert.equal(contexto.empresaId, EMP);
  assert.deepEqual(estado.iniciadas.slice(0, 2), ['empresas', 'funcionalidades']);

  const { supabase: semEmpresa } = makeSupabase();
  const contextoNulo = await carregarContextoMatriz(semEmpresa, 'emp-inexistente');
  assert.equal(contextoNulo, null, 'empresa ausente continua null');
});
