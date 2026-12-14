// Go-live PR1: trava categoria×tipo nas rotas POST/PUT /painel-admin/empresas.
// Carrega o router com supabase mockado e chama os handlers direto (os guards
// verifyToken/isAdmin/isSuperAdmin não são executados — chamamos o handler final).

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

const routerPath = require.resolve('../routes/painel-admin');

// Mock supabase: planos.select().eq('id').maybeSingle() → categoria do plano;
// empresas.select('tipo').eq('id').maybeSingle() → tipo atual (PUT);
// empresas.insert/update → captura payload.
function criarSupabaseMock({ planoCategoria = 'ambos', planoExiste = true, empresaTipoAtual = 'autonomo' } = {}) {
  const reg = { insertEmpresa: null, updateEmpresa: null };
  function from(tabela) {
    const ctx = { tabela, op: 'select', filtros: {}, payload: null };
    const api = {
      select() { return api; },
      insert(p) { ctx.op = 'insert'; ctx.payload = p; if (tabela === 'empresas') reg.insertEmpresa = p; return api; },
      update(p) { ctx.op = 'update'; ctx.payload = p; if (tabela === 'empresas') reg.updateEmpresa = p; return api; },
      eq(k, v) { ctx.filtros[k] = v; return api; },
      neq() { return api; },
      order() { return api; },
      maybeSingle() {
        if (tabela === 'planos') return Promise.resolve({ data: planoExiste ? { id: ctx.filtros.id, categoria: planoCategoria, dias_trial: 7 } : null, error: null });
        if (tabela === 'empresas') {
          // Checagem de unicidade de código-convite (empresaService) → null = livre.
          if ('codigo_convite' in ctx.filtros) return Promise.resolve({ data: null, error: null });
          // Registro atual no PUT (filtro por id): tipo/status/plano do BANCO.
          return Promise.resolve({
            data: {
              id: ctx.filtros.id, nome: 'Conta Teste', tipo: empresaTipoAtual,
              status: 'ativo', plano_id: 'plano-atual',
              email_contato: 'a@b.com', telefone_contato: '(77) 9 9999-1234',
            },
            error: null,
          });
        }
        return Promise.resolve({ data: null, error: null });
      },
      single() { return Promise.resolve({ data: { id: 'nova', ...(ctx.payload || {}) }, error: null }); },
    };
    // notificacaoService aguarda a query de usuários direto (thenable).
    if (tabela === 'usuarios') api.then = (resolve) => resolve({ data: [], error: null });
    return api;
  }
  return { __reg: reg, from };
}

// empresaService faz require('../config/supabase') no topo — precisa do mesmo mock.
function carregarRouter(supabaseMock) {
  const originalLoad = Module._load;
  delete require.cache[routerPath];
  // limpa caches dos módulos que puxam supabase para o mock valer
  for (const k of Object.keys(require.cache)) {
    if (/services[\\/]empresaService|config[\\/]supabase|routes[\\/]painel-admin/.test(k)) delete require.cache[k];
  }
  try {
    Module._load = function (request, parent, isMain) {
      if (request === '../config/supabase') return supabaseMock;
      return originalLoad.call(this, request, parent, isMain);
    };
    return require(routerPath);
  } finally {
    Module._load = originalLoad;
  }
}

function acharRoute(router, method, path) {
  for (const layer of router.stack) {
    const r = layer.route;
    if (r && r.path === path && r.methods[method]) return r;
  }
  throw new Error(`Rota ${method} ${path} não encontrada`);
}
function getHandler(router, method, path) {
  const r = acharRoute(router, method, path);
  return r.stack[r.stack.length - 1].handle;
}
function fakeRes() {
  const res = { statusCode: 200, body: null };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  return res;
}

const UUID = '00000000-0000-0000-0000-000000000002';
const superAdmin = { uid: 'sa', is_super_admin: true };

// ── POST: autônomo em plano de empresa → 400, sem inserir ────────────────────
test('POST /empresas: autônomo + plano categoria empresa → 400', async () => {
  const supabase = criarSupabaseMock({ planoCategoria: 'empresa' });
  const router = carregarRouter(supabase);
  const res = fakeRes();
  await getHandler(router, 'post', '/empresas')(
    { user: superAdmin, body: { nome: 'Zé', tipo: 'autonomo', plano_id: UUID } }, res, () => {});
  assert.equal(res.statusCode, 400);
  assert.match(res.body.message, /autônomo/i);
  assert.equal(supabase.__reg.insertEmpresa, null, 'não pode inserir empresa');
});

// ── POST: transportadora em plano autônomo → 400 ─────────────────────────────
test('POST /empresas: transportadora + plano categoria autonomo → 400', async () => {
  const supabase = criarSupabaseMock({ planoCategoria: 'autonomo' });
  const router = carregarRouter(supabase);
  const res = fakeRes();
  await getHandler(router, 'post', '/empresas')(
    { user: superAdmin, body: { nome: 'Transp', tipo: 'transportadora', plano_id: UUID } }, res, () => {});
  assert.equal(res.statusCode, 400);
  assert.match(res.body.message, /empresa/i);
});

// ── POST: categoria ambos → passa (chega a inserir) ──────────────────────────
test('POST /empresas: plano categoria ambos → não barra pela categoria', async () => {
  const supabase = criarSupabaseMock({ planoCategoria: 'ambos' });
  const router = carregarRouter(supabase);
  const res = fakeRes();
  await getHandler(router, 'post', '/empresas')(
    { user: superAdmin, body: { nome: 'Zé', tipo: 'autonomo', plano_id: UUID } }, res, () => {});
  assert.notEqual(res.statusCode, 400);
  assert.ok(supabase.__reg.insertEmpresa, 'deve inserir a empresa');
});

// ── PUT: troca plano incompatível usando tipo do registro atual → 400 ────────
test('PUT /empresas/:id: plano empresa numa empresa autônoma (tipo do banco) → 400', async () => {
  const supabase = criarSupabaseMock({ planoCategoria: 'empresa', empresaTipoAtual: 'autonomo' });
  const router = carregarRouter(supabase);
  const res = fakeRes();
  await getHandler(router, 'put', '/empresas/:id')(
    { user: superAdmin, params: { id: 'e1' }, body: { plano_id: UUID } }, res, () => {});
  assert.equal(res.statusCode, 400);
  assert.match(res.body.message, /autônomo/i);
  assert.equal(supabase.__reg.updateEmpresa, null, 'não pode atualizar empresa');
});

// ── PUT: mesmo plano empresa, mas empresa é transportadora → passa ───────────
test('PUT /empresas/:id: plano empresa numa transportadora → atualiza', async () => {
  const supabase = criarSupabaseMock({ planoCategoria: 'empresa', empresaTipoAtual: 'transportadora' });
  const router = carregarRouter(supabase);
  const res = fakeRes();
  await getHandler(router, 'put', '/empresas/:id')(
    { user: superAdmin, params: { id: 'e1' }, body: { plano_id: UUID } }, res, () => {});
  assert.notEqual(res.statusCode, 400);
  assert.ok(supabase.__reg.updateEmpresa, 'deve atualizar');
});

// ── Lote 1 (2026-12-14): truque plano×tipo + validações do PUT ──────────────

// O truque: conta transportadora no banco + tipo:'autonomo' no corpo +
// plano de autônomo. Antes passava (tipo vinha do corpo, nunca gravado).
test('PUT: tipo no corpo NÃO veste a conta — plano autônomo em transportadora → 400', async () => {
  const supabase = criarSupabaseMock({ planoCategoria: 'autonomo', empresaTipoAtual: 'transportadora' });
  const router = carregarRouter(supabase);
  const res = fakeRes();
  await getHandler(router, 'put', '/empresas/:id')(
    { user: superAdmin, params: { id: 'e1' }, body: { tipo: 'autonomo', plano_id: UUID } }, res, () => {});
  assert.equal(res.statusCode, 400);
  assert.match(res.body.message, /autônomos/i);
  assert.equal(supabase.__reg.updateEmpresa, null, 'não pode atualizar empresa');
});

test('PUT: plano_id vazio sem remover_plano preserva o plano atual', async () => {
  const supabase = criarSupabaseMock({});
  const router = carregarRouter(supabase);
  const res = fakeRes();
  await getHandler(router, 'put', '/empresas/:id')(
    { user: superAdmin, params: { id: 'e1' }, body: { nome: 'Novo Nome', plano_id: null } }, res, () => {});
  assert.equal(res.statusCode, 200);
  assert.equal(supabase.__reg.updateEmpresa.nome, 'Novo Nome');
  assert.ok(!('plano_id' in supabase.__reg.updateEmpresa), 'plano não pode ser zerado em silêncio');
});

test('PUT: remover_plano explícito limpa o plano', async () => {
  const supabase = criarSupabaseMock({});
  const router = carregarRouter(supabase);
  const res = fakeRes();
  await getHandler(router, 'put', '/empresas/:id')(
    { user: superAdmin, params: { id: 'e1' }, body: { plano_id: null, remover_plano: true } }, res, () => {});
  assert.equal(res.statusCode, 200);
  assert.equal(supabase.__reg.updateEmpresa.plano_id, null);
});

test('PUT: nome vazio, e-mail inválido, telefone inválido e status inválido → 400 pt-BR', async () => {
  const casos = [
    [{ nome: '   ' }, /nome/i],
    [{ email: 'nao-e-email' }, /e-mail/i],
    [{ telefone: '123' }, /telefone/i],
    [{ status: 'voando' }, /status/i],
  ];
  for (const [body, re] of casos) {
    const supabase = criarSupabaseMock({});
    const router = carregarRouter(supabase);
    const res = fakeRes();
    await getHandler(router, 'put', '/empresas/:id')(
      { user: superAdmin, params: { id: 'e1' }, body }, res, () => {});
    assert.equal(res.statusCode, 400, JSON.stringify(body));
    assert.match(res.body.message, re);
    assert.equal(supabase.__reg.updateEmpresa, null, 'não pode atualizar com dado inválido');
  }
});

test('PUT: telefone com DDI e status válido passam; auditoria ganha antes/depois', async () => {
  const supabase = criarSupabaseMock({});
  const router = carregarRouter(supabase);
  const res = fakeRes();
  const req = {
    user: superAdmin, params: { id: 'e1' },
    body: { telefone: '+55 (77) 9 9999-1234', email: ' contato@empresa.com ', status: 'suspenso' },
  };
  await getHandler(router, 'put', '/empresas/:id')(req, res, () => {});
  assert.equal(res.statusCode, 200);
  assert.equal(supabase.__reg.updateEmpresa.status, 'suspenso');
  assert.equal(supabase.__reg.updateEmpresa.email_contato, 'contato@empresa.com');
  assert.equal(req.auditContext.entityType, 'empresa');
  assert.equal(req.auditContext.before.status, 'ativo');
  assert.equal(req.auditContext.after.status, 'suspenso');
});
