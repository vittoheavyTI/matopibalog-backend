const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const { cpfValido, cnpjValido, documentoValido } = require('../utils/documento');

test('checksum: CPF/CNPJ válidos e inválidos (dígito, repetidos, tamanho)', () => {
  assert.equal(cpfValido('123.456.789-09'), true);
  assert.equal(cpfValido('12345678900'), false);
  assert.equal(cpfValido('11111111111'), false);
  assert.equal(cnpjValido('11.444.777/0001-61'), true);
  assert.equal(cnpjValido('12345678000195'), true);
  assert.equal(cnpjValido('12345678000199'), false);
  assert.equal(cnpjValido('00000000000000'), false);
  assert.equal(documentoValido('39053344705'), true);
  assert.equal(documentoValido('123'), false);
  assert.equal(documentoValido(''), false);
});

// Router painel-admin com supabase mockado (mesmo padrão de
// painelEmpresasCategoria): captura o insert da empresa.
const routerPath = require.resolve('../routes/painel-admin');
function criarSupabaseMock() {
  const reg = { insertEmpresa: null, updateEmpresa: null };
  function from(tabela) {
    const ctx = { op: 'select', filtros: {}, payload: null };
    const api = {
      select() { return api; },
      insert(p) { ctx.op = 'insert'; ctx.payload = p; if (tabela === 'empresas') reg.insertEmpresa = p; return api; },
      update(p) { ctx.op = 'update'; ctx.payload = p; if (tabela === 'empresas') reg.updateEmpresa = p; return api; },
      delete() { ctx.op = 'delete'; return api; },
      eq(k, v) { ctx.filtros[k] = v; return api; },
      in() { return api; },
      limit() { return api; },
      order() { return api; },
      maybeSingle() {
        if (tabela === 'planos') return Promise.resolve({ data: { id: ctx.filtros.id, categoria: 'ambos', dias_trial: 7, ativo: true }, error: null });
        if (tabela === 'empresas' && 'codigo_convite' in ctx.filtros) return Promise.resolve({ data: null, error: null });
        return Promise.resolve({ data: null, error: null });
      },
      single() { return Promise.resolve({ data: { id: 'nova', ...(ctx.payload || {}) }, error: null }); },
      then(resolve) {
        if (tabela === 'planos') return resolve({ data: [{ id: 'plano-1', categoria: 'ambos', dias_trial: 7, ativo: true }], error: null });
        return resolve({ data: null, error: null });
      },
    };
    return api;
  }
  return { __reg: reg, from };
}
function carregarRouter(supabaseMock) {
  const originalLoad = Module._load;
  for (const k of Object.keys(require.cache)) {
    if (/services[\\/]empresaService|config[\\/]supabase|routes[\\/]painel-admin/.test(k)) delete require.cache[k];
  }
  try {
    Module._load = function (request, parent, isMain) {
      if (request === '../config/supabase') return supabaseMock;
      return originalLoad.call(this, request, parent, isMain);
    };
    return require(routerPath);
  } finally { Module._load = originalLoad; }
}
function getHandler(router, method, path) {
  for (const layer of router.stack) {
    const r = layer.route;
    if (r && r.path === path && r.methods[method]) return r.stack[r.stack.length - 1].handle;
  }
  throw new Error(`Rota ${method} ${path} não encontrada`);
}
function fakeRes() {
  const res = { statusCode: 200, body: null };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  return res;
}
const superAdmin = { uid: 'sa', is_super_admin: true };

test('super-admin POST /empresas: nasce v2 com trial NÃO correndo', async () => {
  const supabase = criarSupabaseMock();
  const router = carregarRouter(supabase);
  const res = fakeRes();
  await getHandler(router, 'post', '/empresas')(
    { user: superAdmin, body: { nome: 'Empresa Nova', tipo: 'transportadora', cnpj: '11444777000161' } }, res, () => {});
  assert.ok(supabase.__reg.insertEmpresa, 'deve inserir a empresa');
  assert.equal(supabase.__reg.insertEmpresa.commercial_flow_version, 'v2');
  assert.equal(supabase.__reg.insertEmpresa.trial_started_at, null);
  assert.equal(supabase.__reg.insertEmpresa.trial_ends_at, null);
  assert.equal(supabase.__reg.insertEmpresa.status, 'trial');
});

test('super-admin POST /empresas: documento com checksum inválido → 400 sem inserir', async () => {
  const supabase = criarSupabaseMock();
  const router = carregarRouter(supabase);
  const res = fakeRes();
  await getHandler(router, 'post', '/empresas')(
    { user: superAdmin, body: { nome: 'Empresa Nova', tipo: 'transportadora', cnpj: '12345678000199' } }, res, () => {});
  assert.equal(res.statusCode, 400);
  assert.match(res.body.message, /inválido/);
  assert.equal(supabase.__reg.insertEmpresa, null);
});

test('super-admin PUT /empresas/:id: documento inválido → 400 sem atualizar', async () => {
  const supabase = criarSupabaseMock();
  const router = carregarRouter(supabase);
  const res = fakeRes();
  await getHandler(router, 'put', '/empresas/:id')(
    { user: superAdmin, params: { id: 'emp-1' }, body: { cnpj: '12345678900' } }, res, () => {});
  assert.equal(res.statusCode, 400);
  assert.equal(supabase.__reg.updateEmpresa, null);
});
