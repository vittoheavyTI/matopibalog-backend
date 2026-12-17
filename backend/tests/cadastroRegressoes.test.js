'use strict';

// Regressões de cadastro (2026-12-12, produção):
// 1. register por convite sem CPF → 500 (motoristas.cpf NOT NULL). CPF é
//    opcional no painel/app; migration 100 relaxa a coluna e o código valida
//    CPF informado (11 dígitos) e mapeia 23502 pré-migration para 400 claro.
// 2. register-empresa sem plano_id → 500 (empresas.plano_id NOT NULL e o
//    default apontava para 'Plano Básico', que não existe mais no catálogo).
//    Default agora é o plano ativo mais barato da categoria, com validação
//    de categoria/self-service do plano informado.
// 3. Perfil Comercial sumia de /admin/perfis-acesso: o template Administrador
//    não tinha finance.tax.view/partner_network.view (chaves novas) e a
//    contenção barrava. Chave baseline ausente não é negação.

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

// ── 2. empresaService: plano padrão e validação ─────────────────────────────
const servicePath = require.resolve('../services/empresaService');
function carregarService(sb) {
  const originalLoad = Module._load;
  delete require.cache[servicePath];
  try {
    Module._load = function (request, parent, isMain) {
      if (request === '../config/supabase') return sb;
      return originalLoad.call(this, request, parent, isMain);
    };
    return require(servicePath).criarEmpresaCompleta;
  } finally {
    Module._load = originalLoad;
    delete require.cache[servicePath];
  }
}

const CATALOGO = [
  { id: 'enterprise', nome: 'Enterprise', dias_trial: 7, ativo: true, categoria: 'empresa', requer_negociacao: true, preco_mensal: 0 },
  { id: 'autonomo-solo', nome: 'Autônomo Solo', dias_trial: 7, ativo: true, categoria: 'autonomo', requer_negociacao: false, preco_mensal: 99.9 },
  { id: 'empresa-start', nome: 'Empresa Start', dias_trial: 7, ativo: true, categoria: 'empresa', requer_negociacao: false, preco_mensal: 299.9 },
  { id: 'empresa-essencial', nome: 'Empresa Essencial', dias_trial: 7, ativo: true, categoria: 'empresa', requer_negociacao: false, preco_mensal: 499.9 },
];

function supabaseEmpresa({ catalogo = CATALOGO } = {}) {
  const state = { inserted: null };
  const api = {
    from(tabela) {
      const b = {
        _filtros: {},
        select() { return b; },
        eq(col, val) { b._filtros[col] = val; return b; },
        in(col, vals) { b._filtros[col] = vals; return b; },
        order() { return b; },
        limit() { return b; },
        insert(payload) { state.inserted = payload; return b; },
        update() { return b; },
        delete() { return b; },
        async maybeSingle() {
          if (tabela !== 'planos') return { data: null, error: null };
          const achado = catalogo.find((p) =>
            (b._filtros.id && p.id === b._filtros.id) || (b._filtros.nome && p.nome === b._filtros.nome));
          return { data: achado || null, error: null };
        },
        async single() { return { data: { id: 'emp-1', ...state.inserted }, error: null }; },
        then(resolve) {
          let data = catalogo;
          if (Array.isArray(b._filtros.categoria)) {
            data = data.filter((p) => b._filtros.categoria.includes(p.categoria));
          }
          data = [...data].sort((a, b2) => a.preco_mensal - b2.preco_mensal);
          return Promise.resolve({ data, error: null }).then(resolve);
        },
      };
      return b;
    },
    async rpc() { return { data: null, error: null }; },
  };
  api._state = state;
  return api;
}

test('register-empresa sem plano: default é o plano de empresa self-service mais barato', async () => {
  const sb = supabaseEmpresa();
  const criar = carregarService(sb);
  const r = await criar({ nome: 'Empresa Sem Plano', tipo: 'transportadora', planoSelfService: true });
  assert.equal(r.error, null);
  assert.equal(sb._state.inserted.plano_id, 'empresa-start',
    'não pode cair no Enterprise sob negociação nem no plano autônomo');
});

test('register-empresa com plano autônomo ou sob negociação: 400, sem criar empresa', async () => {
  for (const plano_id of ['autonomo-solo', 'enterprise', 'inexistente']) {
    const sb = supabaseEmpresa();
    const criar = carregarService(sb);
    const r = await criar({ nome: 'Empresa X', tipo: 'transportadora', planoSelfService: true, plano_id });
    assert.equal(r.empresa, null, plano_id);
    assert.equal(r.status, 400, plano_id);
    assert.equal(sb._state.inserted, null, plano_id);
  }
});

test('painel admin pode atribuir plano sob negociação manualmente', async () => {
  const sb = supabaseEmpresa();
  const criar = carregarService(sb);
  const r = await criar({ nome: 'Empresa Enterprise', tipo: 'transportadora', plano_id: 'enterprise' });
  assert.equal(r.error, null);
  assert.equal(sb._state.inserted.plano_id, 'enterprise');
});

test('alias legado basico resolve para o catálogo atual', async () => {
  const sb = supabaseEmpresa();
  const criar = carregarService(sb);
  const r = await criar({ nome: 'Empresa Alias', tipo: 'transportadora', planoSelfService: true, planoAlias: 'basico' });
  assert.equal(r.error, null);
  assert.equal(sb._state.inserted.plano_id, 'empresa-start');
});

// ── 1. register: CPF opcional, informado precisa ser válido ─────────────────
const controllerPath = require.resolve('../controllers/authController');
function carregarAuth(cenario = {}) {
  const inserts = [];
  const sb = {
    auth: { admin: {
      async createUser() { return { data: { user: { id: 'user-1' } }, error: null }; },
      async deleteUser() { return { error: null }; },
    } },
    from(tabela) {
      const b = {
        select() { return b; }, eq() { return b; }, not() { return b; },
        in() { return b; }, order() { return b; }, limit() { return b; },
        async maybeSingle() { return { data: null, error: null }; },
        async insert(payload) {
          inserts.push({ tabela, payload });
          if (tabela === 'motoristas' && cenario.motoristaError) return { error: cenario.motoristaError };
          return { error: null };
        },
        delete() { return { eq: async () => ({ error: null }) }; },
        then(resolve) {
          if (tabela === 'empresas') {
            return Promise.resolve({
              data: [{ id: 'emp-1', nome: 'Transp', codigo_convite: 'MATO-ABC123', status: 'ativo', tipo: 'transportadora', plano_id: 'p1', trial_ends_at: null }],
              error: null,
            }).then(resolve);
          }
          return Promise.resolve({ data: [], error: null }).then(resolve);
        },
      };
      return b;
    },
  };
  const originalLoad = Module._load;
  delete require.cache[controllerPath];
  Module._load = function (request, parent, isMain) {
    if (request === '../config/supabase') return sb;
    if (request === '../services/empresaService') return { criarEmpresaCompleta: async () => ({ empresa: { id: 'emp-1' }, error: null }) };
    if (request === '../services/notificacaoService') return { criarParaUsuario: async () => {}, criarParaEmpresa: async () => {} };
    if (request === './termosController') return { getTermosPendentes: async () => ({ count: 0 }) };
    if (request === '@supabase/supabase-js') return { createClient: () => ({ auth: {} }) };
    return originalLoad.call(this, request, parent, isMain);
  };
  const controller = require(controllerPath);
  Module._load = originalLoad;
  return { controller, inserts };
}

function resMock() {
  return {
    statusCode: 200, body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

async function registrarConvite(body, cenario) {
  const { controller, inserts } = carregarAuth(cenario);
  const res = resMock();
  await controller.register({ body }, res);
  delete require.cache[controllerPath];
  return { res, inserts };
}

test('register por convite sem CPF: cadastra com cpf null (não 500)', async () => {
  const { res, inserts } = await registrarConvite({
    nome: 'Mot Sem CPF', email: 'mot@x.com', senha: '123456', codigo_convite: 'MATO-ABC123',
  });
  assert.equal(res.statusCode, 201, JSON.stringify(res.body));
  const motorista = inserts.find((i) => i.tabela === 'motoristas').payload;
  assert.equal(motorista.cpf, null);
});

test('register por convite com CPF inválido: 400 antes de criar usuário', async () => {
  const { res, inserts } = await registrarConvite({
    nome: 'Mot CPF Curto', email: 'mot@x.com', senha: '123456', codigo_convite: 'MATO-ABC123', cpf: '123',
  });
  assert.equal(res.statusCode, 400);
  assert.match(res.body.message, /CPF válido/);
  assert.equal(inserts.length, 0);
});

test('register pré-migration 100: 23502 em motoristas.cpf vira 400 claro, não 500', async () => {
  const { res } = await registrarConvite(
    { nome: 'Mot Sem CPF', email: 'mot@x.com', senha: '123456', codigo_convite: 'MATO-ABC123' },
    { motoristaError: { code: '23502', message: 'null value in column "cpf" violates not-null constraint' } },
  );
  assert.equal(res.statusCode, 400);
  assert.match(res.body.message, /Informe o CPF do motorista/);
});

// ── 3. Comercial atribuível com baseline defasado do Administrador ──────────
let efetivoStub = {};
const resolverPath = require.resolve('../services/permissions/permissionResolver');
const originalLoadGlobal = Module._load;
Module._load = function (request, parent, isMain) {
  if (parent && /assignableTemplates/.test(parent.filename || '') && request === './permissionResolver') {
    return {
      ...originalLoadGlobal.call(this, request, parent, isMain),
      loadEffectivePermissions: async () => ({ permissions: efetivoStub }),
      carregarEntitlements: async () => ({ partner_network: true, fleet: true, operation_campaign: true }),
    };
  }
  return originalLoadGlobal.call(this, request, parent, isMain);
};
delete require.cache[require.resolve('../services/permissions/assignableTemplates')];
const { listarPerfisAtribuiveis, autorizarAtribuicao } = require('../services/permissions/assignableTemplates');

const CHAVES_ADMIN_SEM_NOVAS = [
  'company.settings.view', 'company.settings.manage', 'users.view', 'users.manage',
  'permissions.manage', 'freight.view', 'freight.create', 'freight.manage',
  'documents.view', 'documents.manage', 'drivers.view', 'fleet.view',
  'campaign.view', 'campaign.create', 'campaign.plan',
  'finance.operational.view', 'reports.operational.view',
  'shipper_portal.requests.review', 'shipper_portal.documents.share',
];

function supabasePerfis({ linhasAdminExtra = [] } = {}) {
  const templates = [
    { id: 'tpl-admin', stable_key: 'administrador', display_name: 'Administrador', descricao: null, is_system_baseline: true, editable: true },
    { id: 'tpl-comercial', stable_key: 'comercial', display_name: 'Comercial / Mesa de Frete', descricao: null, is_system_baseline: true, editable: true },
  ];
  const permissoes = {
    'tpl-admin': [
      ...CHAVES_ADMIN_SEM_NOVAS.map((k) => ({ permission_key: k, allowed: true })),
      ...linhasAdminExtra,
    ],
    'tpl-comercial': [
      ...CHAVES_ADMIN_SEM_NOVAS.filter((k) => !['company.settings.manage', 'users.view', 'users.manage', 'permissions.manage'].includes(k)),
      'finance.tax.view', 'partner_network.view',
    ].map((k) => ({ permission_key: k, allowed: true })),
  };
  return {
    from(tabela) {
      const estado = { id: null, empresaId: null, stableKey: null, templateId: null };
      const b = {
        select() { return b; },
        eq(col, val) {
          if (col === 'id') estado.id = val;
          if (col === 'empresa_id') estado.empresaId = val;
          if (col === 'stable_key') estado.stableKey = val;
          if (col === 'template_id') estado.templateId = val;
          return b;
        },
        in() { return b; },
        order() { return Promise.resolve({ data: tabela === 'permission_templates' ? templates : [], error: null }); },
        maybeSingle() {
          if (tabela === 'empresas') {
            return Promise.resolve({ data: { id: 'emp-1', tipo: 'transportadora', plano_id: 'p1', operational_scope_mode: 'legacy', planos: { nome: 'Growth', categoria: 'empresa' } }, error: null });
          }
          if (tabela === 'usuarios') {
            return Promise.resolve({ data: { id: 'u-admin', tipo: 'admin', permission_template_id: 'tpl-admin' }, error: null });
          }
          const achado = templates.find((t) => t.id === estado.id || t.stable_key === estado.stableKey) || null;
          return Promise.resolve({ data: achado ? { ...achado, empresa_id: 'emp-1' } : null, error: null });
        },
        then(resolve) {
          if (tabela === 'permission_template_permissions') {
            return Promise.resolve({ data: permissoes[estado.templateId] || [], error: null }).then(resolve);
          }
          return Promise.resolve({ data: [], error: null }).then(resolve);
        },
      };
      return b;
    },
  };
}

test('Comercial atribuível: Administrador sem finance.tax.view no banco enxerga e atribui', async () => {
  efetivoStub = Object.fromEntries(CHAVES_ADMIN_SEM_NOVAS.map((k) => [k, true]));
  const actor = { uid: 'u-admin', empresa_id: 'emp-1' };
  const { itens } = await listarPerfisAtribuiveis(supabasePerfis(), { actor, empresaId: 'emp-1' });
  assert.ok(itens.map((i) => i.stable_key).includes('comercial'),
    `Comercial sumiu da lista: ${itens.map((i) => i.stable_key).join(', ')}`);
  const r = await autorizarAtribuicao(supabasePerfis(), { actor, empresaId: 'emp-1', templateId: 'tpl-comercial' });
  assert.equal(r.ok, true, r.message);
});

test('Comercial continua barrado se a empresa negou finance.tax.view no Administrador', async () => {
  efetivoStub = Object.fromEntries(CHAVES_ADMIN_SEM_NOVAS.map((k) => [k, true]));
  const sb = supabasePerfis({
    linhasAdminExtra: [{ permission_key: 'finance.tax.view', allowed: false }],
  });
  const { itens } = await listarPerfisAtribuiveis(sb, {
    actor: { uid: 'u-admin', empresa_id: 'emp-1' }, empresaId: 'emp-1',
  });
  assert.ok(!itens.map((i) => i.stable_key).includes('comercial'),
    'allowed=false é edição deliberada e precisa continuar barrando');
});
