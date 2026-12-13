const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

const controllerPath = require.resolve('../controllers/authController');

// Harness do register (autônomo + convite) com falhas injetáveis por etapa,
// para provar o rollback da empresa autônoma órfã e o bloqueio de convite
// em empresa suspensa/cancelada.
function carregarController(cenario = {}) {
  const chamadas = { deletes: [], inserts: [], deleteUsers: [] };

  const supabaseMock = {
    auth: {
      admin: {
        async createUser() {
          if (cenario.authError) return { data: null, error: cenario.authError };
          return { data: { user: { id: 'user-1' } }, error: null };
        },
        async deleteUser(id) { chamadas.deleteUsers.push(id); return { error: null }; },
      },
    },
    from(tabela) {
      const chain = {
        _delete: false,
        select() { return this; },
        eq(coluna, valor) {
          if (this._delete) chamadas.deletes.push({ tabela, coluna, valor });
          return this;
        },
        not() { return this; },
        in() { return this; },
        order() { return this; },
        limit() { return this; },
        delete() { this._delete = true; return this; },
        async maybeSingle() {
          if (tabela === 'planos') return { data: { id: 'plano-1', dias_trial: 7, ativo: true }, error: null };
          return { data: null, error: null };
        },
        async insert(payload) {
          chamadas.inserts.push({ tabela, payload });
          const erro = (cenario.insertErrors || {})[tabela];
          return { error: erro || null };
        },
        // Await direto na chain (busca de empresas por convite / deletes).
        then(resolve) {
          if (tabela === 'empresas' && !this._delete) {
            return resolve({ data: cenario.empresasConvite || [], error: null });
          }
          return resolve({ data: null, error: null });
        },
      };
      return chain;
    },
  };

  const empresaServiceMock = {
    async criarEmpresaCompleta() {
      return { empresa: { id: 'empresa-nova' }, error: null };
    },
  };
  const notificacaoMock = {
    criarParaUsuario: () => Promise.resolve(),
    criarParaEmpresa: () => Promise.resolve(),
  };

  const originalLoad = Module._load;
  delete require.cache[controllerPath];
  Module._load = function (request, parent, isMain) {
    if (request === '../config/supabase') return supabaseMock;
    if (request === '../services/empresaService') return empresaServiceMock;
    if (request === '../services/notificacaoService') return notificacaoMock;
    if (request === '@supabase/supabase-js') return { createClient: () => ({ auth: {} }) };
    return originalLoad.call(this, request, parent, isMain);
  };
  const controller = require(controllerPath);
  Module._load = originalLoad;
  return { controller, chamadas };
}

function resMock() {
  return {
    statusCode: 200, body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

async function registrar(body, cenario) {
  const { controller, chamadas } = carregarController(cenario);
  const res = resMock();
  await controller.register({ body }, res);
  delete require.cache[controllerPath];
  return { res, chamadas };
}

const AUTONOMO = {
  nome: 'Autonomo Teste', email: 'auto@example.com', senha: '123456',
  documento_billing: '123.456.789-09',
};
const deletouEmpresaNova = (chamadas) =>
  chamadas.deletes.some((d) => d.tabela === 'empresas' && d.valor === 'empresa-nova');

test('autônomo: e-mail já cadastrado (409) desfaz a empresa recém-criada', async () => {
  const { res, chamadas } = await registrar(AUTONOMO, {
    authError: { status: 422, message: 'User already registered' },
  });
  assert.equal(res.statusCode, 409);
  assert.equal(deletouEmpresaNova(chamadas), true);
});

test('autônomo: falha em usuarios desfaz Auth e empresa', async () => {
  const { res, chamadas } = await registrar(AUTONOMO, {
    insertErrors: { usuarios: { message: 'boom' } },
  });
  assert.equal(res.statusCode, 500);
  assert.deepEqual(chamadas.deleteUsers, ['user-1']);
  assert.equal(deletouEmpresaNova(chamadas), true);
});

test('autônomo: falha em motoristas (CPF duplicado) desfaz usuarios/Auth/empresa', async () => {
  const { res, chamadas } = await registrar(AUTONOMO, {
    insertErrors: { motoristas: { code: '23505', message: 'duplicate key' } },
  });
  assert.equal(res.statusCode, 409);
  assert.equal(deletouEmpresaNova(chamadas), true);
});

test('autônomo: sucesso NÃO apaga a empresa', async () => {
  const { res, chamadas } = await registrar(AUTONOMO, {});
  assert.equal(res.statusCode, 201);
  assert.equal(deletouEmpresaNova(chamadas), false);
});

for (const status of ['suspenso', 'cancelado', 'cancelada', 'expirado', 'bloqueado']) {
  test(`convite: empresa ${status} bloqueia novo motorista`, async () => {
    const { res, chamadas } = await registrar(
      { nome: 'Motorista', email: 'm@example.com', senha: '123456', codigo_convite: 'MATO-ABC123', cpf: '12345678909' },
      { empresasConvite: [{ id: 'emp-1', nome: 'Empresa', codigo_convite: 'MATO-ABC123', status, tipo: 'transportadora' }] },
    );
    assert.equal(res.statusCode, 400);
    assert.match(res.body.message, /plano inativo/);
    assert.equal(chamadas.inserts.length, 0);
  });
}

test('convite: empresa em trial aceita e nunca apaga a empresa existente', async () => {
  const { res, chamadas } = await registrar(
    { nome: 'Motorista', email: 'm@example.com', senha: '123456', codigo_convite: 'mato abc123', cpf: '12345678909' },
    { empresasConvite: [{ id: 'emp-1', nome: 'Empresa', codigo_convite: 'MATO-ABC123', status: 'trial', tipo: 'transportadora' }] },
  );
  assert.equal(res.statusCode, 201);
  assert.equal(chamadas.deletes.some((d) => d.tabela === 'empresas'), false);
});

test('convite: empresa arquivada bloqueia novo motorista', async () => {
  const { res, chamadas } = await registrar(
    { nome: 'Motorista', email: 'm@example.com', senha: '123456', codigo_convite: 'MATO-ABC123', cpf: '12345678909' },
    { empresasConvite: [{ id: 'emp-1', nome: 'Empresa', codigo_convite: 'MATO-ABC123', status: 'ativo', tipo: 'transportadora', arquivada_em: '2026-12-01T00:00:00Z' }] },
  );
  assert.equal(res.statusCode, 400);
  assert.equal(chamadas.inserts.length, 0);
});
