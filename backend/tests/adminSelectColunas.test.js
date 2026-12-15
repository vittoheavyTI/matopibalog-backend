'use strict';

// Regressão 2026-12-15: o select estreito do PR #684 foi montado a partir da
// whitelist de projeção (que tolera campo ausente) e passou a pedir colunas
// inexistentes — telefone/created_at/updated_at em `motoristas` e
// created_at/updated_at em `usuarios`. O PostgREST recusa a consulta inteira
// e as rotas autorizadas respondiam 500; a medição com conta 403 não
// exercitava a query. Este teste exercita o caminho autorizado (super-admin)
// com um mock que valida cada coluna pedida contra o schema conhecido e
// devolve erro tipo PostgREST (42703) para coluna inexistente.

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

// Schema conhecido (colunas reais usadas por selects/inserts/migrations).
const SCHEMA = {
  motoristas: new Set([
    'id', 'empresa_id', 'placa_veiculo', 'status_cadastro',
    'pode_finalizar_viagem', 'pode_criar_frete', 'unidade_operacional_id',
    'cpf', 'financial_visibility_mode', 'percentual_comissao', 'paga_comissao',
  ]),
  usuarios: new Set([
    'id', 'nome', 'tipo', 'status', 'empresa_id', 'foto_url', 'is_super_admin',
    'permission_template_id', 'email', 'telefone', 'cep', 'endereco', 'bairro',
    'cidade', 'permissoes',
  ]),
  empresas: new Set(['nome', 'tipo']),
  fretes: new Set(['motorista_id', 'status']),
  permission_templates: new Set(['id', 'stable_key', 'display_name']),
  user_permission_overrides: new Set(['usuario_id', 'empresa_id']),
};

// Divide por vírgulas de nível superior (respeita parênteses dos embeds).
function dividirNivelSuperior(s) {
  const partes = [];
  let profundidade = 0;
  let atual = '';
  for (const ch of s) {
    if (ch === '(') profundidade += 1;
    if (ch === ')') profundidade -= 1;
    if (ch === ',' && profundidade === 0) {
      partes.push(atual.trim());
      atual = '';
    } else {
      atual += ch;
    }
  }
  if (atual.trim()) partes.push(atual.trim());
  return partes;
}

// Valida um select PostgREST contra o schema; retorna a primeira coluna
// inexistente ou null. Embeds: `tabela(colunas)`, `tabela!inner(...)`,
// `tabela!fk(...)`.
function colunaInexistente(tabela, select) {
  for (const parte of dividirNivelSuperior(select)) {
    const embed = parte.match(/^(\w+)(?:![\w]+)?\((.*)\)$/s);
    if (embed) {
      const [, tabelaEmbed, interno] = embed;
      const ruim = colunaInexistente(tabelaEmbed, interno);
      if (ruim) return ruim;
    } else if (!SCHEMA[tabela] || !SCHEMA[tabela].has(parte)) {
      return `${tabela}.${parte}`;
    }
  }
  return null;
}

const MOTORISTA_ROW = {
  id: 'm1', empresa_id: 'e1', placa_veiculo: 'ABC1D23', status_cadastro: 'aprovado',
  pode_finalizar_viagem: true, pode_criar_frete: false, unidade_operacional_id: null,
  cpf: '12345678901', financial_visibility_mode: 'commission_only',
  percentual_comissao: 12, paga_comissao: true,
  usuarios: {
    nome: 'Mot', email: 'mot@e.test', status: 'ativo', empresa_id: 'e1',
    telefone: '11999990000', cep: '01001000', endereco: 'Rua A', bairro: 'Centro',
    cidade: 'SP', foto_url: null,
  },
  empresas: { nome: 'Transp', tipo: 'transportadora' },
};
const USUARIO_ROW = {
  id: 'u1', nome: 'Ana', tipo: 'admin', status: 'ativo', empresa_id: 'e1',
  foto_url: null, is_super_admin: false, permission_template_id: null,
  email: 'ana@e.test', telefone: '11988880000', cep: '01001000',
  endereco: 'Rua B', bairro: 'Centro', cidade: 'SP', permissoes: {},
  empresas: { tipo: 'transportadora' },
};

function makeSupabase() {
  function resolve(state) {
    const ruim = state.select ? colunaInexistente(state.table, state.select) : null;
    if (ruim) {
      return {
        data: null,
        error: { code: '42703', message: `column ${ruim} does not exist` },
      };
    }
    if (state.table === 'motoristas') return { data: [MOTORISTA_ROW], error: null };
    if (state.table === 'fretes') return { data: [{ motorista_id: 'm1', motoristas: MOTORISTA_ROW }], error: null };
    if (state.table === 'usuarios') return { data: [USUARIO_ROW], error: null };
    return { data: [], error: null };
  }
  function builder(table) {
    const state = { table, select: null };
    const b = {
      select(s) { state.select = s; return b; },
      eq() { return b; },
      in() { return b; },
      order() { return b; },
      then(f, r) { return Promise.resolve(resolve(state)).then(f, r); },
    };
    return b;
  }
  return {
    auth: { admin: { async listUsers() { return { data: { users: [] } }; } } },
    from: (t) => builder(t),
  };
}

function carregarAdmin() {
  const p = require.resolve('../controllers/adminController');
  const originalLoad = Module._load;
  delete require.cache[p];
  Module._load = function (request, parent, isMain) {
    if (request === '../config/supabase') return makeSupabase();
    // Isola o controller das dependências pesadas (auth/notificações): o alvo
    // é o select das listagens no caminho autorizado.
    if (request === '../services/auth/sessionRevocationEvents') {
      return { revogarSessoesDoUsuarioSeSec1: async () => {}, responderErroRevogacao: () => {} };
    }
    if (request === '../middlewares/requirePermission') {
      return { ensureEffective: async () => ({ permissions: {} }) };
    }
    if (request === '../services/notificacaoService') {
      return { criarParaEmpresa: async () => {}, criarParaUsuario: async () => {} };
    }
    if (request === '../services/planoLimiteService') {
      return { avaliarLimiteMotoristas: async () => ({ ok: true }), montarErroLimiteMotoristas: () => ({}) };
    }
    return originalLoad.call(this, request, parent, isMain);
  };
  const controller = require(p);
  Module._load = originalLoad;
  delete require.cache[p];
  return controller;
}

function resMock() {
  return {
    statusCode: 200, body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

const reqSuperAdmin = () => ({ user: { is_super_admin: true }, query: {}, empresa_id: 'e1' });

test('mock PostgREST: coluna inexistente é recusada (o defeito de 2026-12-15)', () => {
  assert.equal(colunaInexistente('motoristas', 'id, telefone'), 'motoristas.telefone');
  assert.equal(colunaInexistente('usuarios', 'id, created_at'), 'usuarios.created_at');
  assert.equal(colunaInexistente('motoristas', 'id, usuarios!inner(nome, telefone)'), null);
});

test('caminho autorizado: motoristas/pendentes/em-viagem/usuários respondem 200', async () => {
  const controller = carregarAdmin();

  let res = resMock();
  await controller.getAllMotoristas(reqSuperAdmin(), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body[0].usuarios.telefone, '11999990000'); // telefone segue vindo de usuarios
  assert.equal(res.body[0].telefone, undefined);
  assert.equal(res.body[0].created_at, undefined);

  res = resMock();
  await controller.getPendentes(reqSuperAdmin(), res);
  assert.equal(res.statusCode, 200);

  res = resMock();
  await controller.getEmViagem(reqSuperAdmin(), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body[0].id, 'm1');

  res = resMock();
  await controller.getUsuarios(reqSuperAdmin(), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body[0].nome, 'Ana');
  assert.equal(res.body[0].created_at, undefined);
  assert.equal(res.body[0].updated_at, undefined);
});
