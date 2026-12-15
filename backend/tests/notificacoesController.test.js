const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

const controllerPath = require.resolve('../controllers/notificacoesController');

function criarController({
  admins = [],
  notificacoes = [],
  count = 0,
  patchData = { id: 'n-1', lida: true, read_at: '2026-07-14T00:00:00.000Z' },
} = {}) {
  const chamadas = [];

  const criarQuery = (tabela) => ({
    select(...args) { chamadas.push([tabela, 'select', ...args]); return this; },
    eq(...args) { chamadas.push([tabela, 'eq', ...args]); return this; },
    in(...args) { chamadas.push([tabela, 'in', ...args]); return this; },
    order(...args) { chamadas.push([tabela, 'order', ...args]); return this; },
    limit(...args) { chamadas.push([tabela, 'limit', ...args]); return this; },
    update(...args) { chamadas.push([tabela, 'update', ...args]); return this; },
    maybeSingle() {
      chamadas.push([tabela, 'maybeSingle']);
      return Promise.resolve({ data: patchData, error: null });
    },
    then(resolve) {
      if (tabela === 'usuarios') {
        resolve({ data: admins, error: null });
        return;
      }
      resolve({ data: notificacoes, count, error: null });
    },
  });

  const supabaseMock = {
    from(tabela) {
      chamadas.push([tabela, 'from']);
      return criarQuery(tabela);
    },
  };

  const originalLoad = Module._load;
  delete require.cache[controllerPath];

  try {
    Module._load = function (request, parent, isMain) {
      if (request === '../config/supabase') return supabaseMock;
      return originalLoad.call(this, request, parent, isMain);
    };
    return { controller: require(controllerPath), chamadas };
  } finally {
    Module._load = originalLoad;
  }
}

function criarRes() {
  const resposta = {};
  return {
    resposta,
    res: {
      status(status) {
        resposta.status = status;
        return {
          json(body) {
            resposta.body = body;
          },
        };
      },
    },
  };
}

const temChamada = (chamadas, tabela, metodo, ...args) =>
  chamadas.some(([t, m, ...rest]) =>
    t === tabela && m === metodo && JSON.stringify(rest) === JSON.stringify(args));

test('getAll: admin comum continua filtrando por usuario_id', async () => {
  const { controller, chamadas } = criarController({ notificacoes: [{ id: 'n-admin' }] });
  const { res, resposta } = criarRes();

  await controller.getAll({
    query: { limite: '20' },
    user: { uid: 'admin-1', role: 'admin', is_super_admin: false },
    empresa_id: 'empresa-1',
  }, res);

  assert.equal(resposta.status, 200);
  assert.deepEqual(resposta.body.map((n) => n.id), ['n-admin']);
  assert.equal(resposta.body[0].categoria, 'operacional');
  assert.ok(temChamada(chamadas, 'notificacoes', 'eq', 'usuario_id', 'admin-1'));
  assert.equal(chamadas.some(([t]) => t === 'usuarios'), false);
});

test('contarNaoLidas: motorista continua filtrando por usuario_id', async () => {
  const { controller, chamadas } = criarController({ notificacoes: [{ id: 'a', referencia_id: 'f-a' }, { id: 'b', referencia_id: 'f-b' }, { id: 'c', referencia_id: 'f-c' }] });
  const { res, resposta } = criarRes();

  await controller.contarNaoLidas({
    query: {},
    user: { uid: 'mot-1', role: 'motorista', is_super_admin: false },
    empresa_id: 'empresa-1',
  }, res);

  assert.equal(resposta.status, 200);
  assert.deepEqual(resposta.body, { count: 3 });
  assert.ok(temChamada(chamadas, 'notificacoes', 'eq', 'usuario_id', 'mot-1'));
  assert.ok(temChamada(chamadas, 'notificacoes', 'eq', 'lida', false));
});

test('getAll: super-admin sem impersonacao nao abre feed global', async () => {
  const { controller, chamadas } = criarController({ notificacoes: [{ id: 'n-sa' }] });
  const { res, resposta } = criarRes();

  await controller.getAll({
    query: { limite: '50' },
    user: { uid: 'super-1', role: 'admin', is_super_admin: true },
    empresa_id: null,
    impersonating: false,
  }, res);

  assert.equal(resposta.status, 200);
  assert.ok(temChamada(chamadas, 'notificacoes', 'eq', 'usuario_id', 'super-1'));
  assert.equal(chamadas.some(([t]) => t === 'usuarios'), false);
});

test('getAll: super-admin impersonado ve apenas notificacoes dos admins ativos da empresa', async () => {
  const { controller, chamadas } = criarController({
    admins: [{ id: 'admin-1' }, { id: 'admin-2' }],
    notificacoes: [{ id: 'n-empresa' }],
  });
  const { res, resposta } = criarRes();

  await controller.getAll({
    query: { empresa_id: 'empresa-1', lida: 'false' },
    user: { uid: 'super-1', role: 'admin', is_super_admin: true },
    empresa_id: 'empresa-1',
    impersonating: true,
  }, res);

  assert.equal(resposta.status, 200);
  assert.deepEqual(resposta.body.map((n) => n.id), ['n-empresa']);
  assert.ok(temChamada(chamadas, 'usuarios', 'eq', 'empresa_id', 'empresa-1'));
  assert.ok(temChamada(chamadas, 'usuarios', 'eq', 'tipo', 'admin'));
  assert.ok(temChamada(chamadas, 'usuarios', 'eq', 'status', 'ativo'));
  assert.ok(temChamada(chamadas, 'notificacoes', 'eq', 'empresa_id', 'empresa-1'));
  assert.ok(temChamada(chamadas, 'notificacoes', 'in', 'usuario_id', ['admin-1', 'admin-2']));
  assert.ok(temChamada(chamadas, 'notificacoes', 'eq', 'lida', false));
});

test('contarNaoLidas: super-admin impersonado conta apenas admins ativos da empresa', async () => {
  const { controller, chamadas } = criarController({
    admins: [{ id: 'admin-1' }],
    notificacoes: Array.from({ length: 7 }, (_, i) => ({ id: `n-${i}`, tipo: 'frete_criado', referencia_id: `f-${i}`, lida: false })),
  });
  const { res, resposta } = criarRes();

  await controller.contarNaoLidas({
    query: { empresa_id: 'empresa-1' },
    user: { uid: 'super-1', role: 'admin', is_super_admin: true },
    empresa_id: 'empresa-1',
    impersonating: true,
  }, res);

  assert.equal(resposta.status, 200);
  assert.deepEqual(resposta.body, { count: 7 });
  assert.ok(temChamada(chamadas, 'notificacoes', 'eq', 'empresa_id', 'empresa-1'));
  assert.ok(temChamada(chamadas, 'notificacoes', 'in', 'usuario_id', ['admin-1']));
  assert.ok(temChamada(chamadas, 'notificacoes', 'eq', 'lida', false));
});

test('empresa impersonada sem admins ativos retorna lista vazia e count zero', async () => {
  const { controller, chamadas } = criarController({ admins: [] });
  const lista = criarRes();
  const countRes = criarRes();

  const req = {
    query: { empresa_id: 'empresa-sem-admin' },
    user: { uid: 'super-1', role: 'admin', is_super_admin: true },
    empresa_id: 'empresa-sem-admin',
    impersonating: true,
  };

  await controller.getAll(req, lista.res);
  await controller.contarNaoLidas(req, countRes.res);

  assert.deepEqual(lista.resposta.body, []);
  assert.deepEqual(countRes.resposta.body, { count: 0 });
  assert.equal(chamadas.some(([t]) => t === 'notificacoes'), false);
});

test('PATCHs continuam marcando somente notificacoes do usuario logado', async () => {
  const { controller, chamadas } = criarController();
  const uma = criarRes();
  const todas = criarRes();

  await controller.marcarLida({
    params: { id: 'n-1' },
    user: { uid: 'super-1', role: 'admin', is_super_admin: true },
    empresa_id: 'empresa-1',
    impersonating: true,
  }, uma.res);

  await controller.marcarTodasLidas({
    user: { uid: 'super-1', role: 'admin', is_super_admin: true },
    empresa_id: 'empresa-1',
    impersonating: true,
  }, todas.res);

  assert.equal(uma.resposta.status, 200);
  assert.equal(todas.resposta.status, 200);
  assert.ok(temChamada(chamadas, 'notificacoes', 'eq', 'id', 'n-1'));
  const filtrosUsuario = chamadas.filter(([t, m, coluna, valor]) =>
    t === 'notificacoes' && m === 'eq' && coluna === 'usuario_id' && valor === 'super-1');
  assert.equal(filtrosUsuario.length, 3); // busca + update do marcarLida + marcarTodas
  assert.equal(chamadas.some(([t, m, coluna]) =>
    t === 'notificacoes' && (m === 'eq' || m === 'in') && coluna === 'empresa_id'), false);
});

test('incidente existente fica oculto na lista e na contagem do cliente/gestor', async () => {
  const { controller } = criarController({
    notificacoes: [
      { id: 'obs', metadata: { modulo: 'observabilidade', link: '/saude-operacao' } },
      { id: 'ok', metadata: { modulo: 'frota', link: '/frota' } },
    ],
  });
  const lista = criarRes(); const contagem = criarRes();
  const req = { query: {}, user: { uid: 'gestor-1', is_super_admin: false }, empresa_id: 'empresa-1' };
  await controller.getAll(req, lista.res);
  await controller.contarNaoLidas(req, contagem.res);
  assert.deepEqual(lista.resposta.body.map((n) => n.id), ['ok']);
  assert.deepEqual(contagem.resposta.body, { count: 1 });
});

test('super-admin na própria conta: operacional de cliente fora do padrão, resgatável por escopo', async () => {
  const notificacoes = [
    { id: 'op', tipo: 'frete_criado', titulo: 'Novo frete', mensagem: 'x', empresa_id: 'e1', referencia_id: 'f1', lida: false, created_at: '2026-12-14T11:00:00Z' },
    { id: 'plat', tipo: 'sistema', titulo: 'Incidente', mensagem: 'y', metadata: { modulo: 'observabilidade' }, lida: false, created_at: '2026-12-14T10:00:00Z' },
  ];
  const req = { query: {}, user: { uid: 'super-1', is_super_admin: true }, empresa_id: null, impersonating: false };
  const a = criarController({ notificacoes }); const ra = criarRes(); const ca = criarRes();
  await a.controller.getAll(req, ra.res);
  await a.controller.contarNaoLidas(req, ca.res);
  assert.deepEqual(ra.resposta.body.map((n) => n.id), ['plat']);
  assert.deepEqual(ca.resposta.body, { count: 1 });

  const b = criarController({ notificacoes }); const rb = criarRes();
  await b.controller.getAll({ ...req, query: { escopo: 'operacional' } }, rb.res);
  assert.deepEqual(rb.resposta.body.map((n) => n.id), ['op']);

  const c = criarController({ notificacoes }); const rc = criarRes();
  await c.controller.getAll({ ...req, query: { escopo: 'global' } }, rc.res);
  assert.equal(rc.resposta.status, 400);
});

test('feed impersonado agrupa o mesmo evento dos admins e não vaza incidente', async () => {
  const base = { tipo: 'frete_criado', titulo: 'Novo frete', mensagem: 'x', empresa_id: 'empresa-1', referencia_tipo: 'frete', referencia_id: 'f1', lida: false };
  const { controller } = criarController({
    admins: [{ id: 'admin-1' }, { id: 'admin-2' }],
    notificacoes: [
      { ...base, id: 'n1', usuario_id: 'admin-1', created_at: '2026-12-14T10:00:00Z' },
      { ...base, id: 'n2', usuario_id: 'admin-2', created_at: '2026-12-14T10:00:01Z' },
      { id: 'obs', tipo: 'sistema', titulo: 'Incidente', mensagem: 'y', empresa_id: 'empresa-1', metadata: { modulo: 'observabilidade' }, lida: false, created_at: '2026-12-14T11:00:00Z' },
    ],
  });
  const req = { query: { empresa_id: 'empresa-1' }, user: { uid: 'super-1', is_super_admin: true }, empresa_id: 'empresa-1', impersonating: true };
  const lista = criarRes(); const contagem = criarRes();
  await controller.getAll(req, lista.res);
  await controller.contarNaoLidas(req, contagem.res);
  assert.equal(lista.resposta.body.length, 1);
  assert.equal(lista.resposta.body[0].agrupadas, 2);
  assert.deepEqual(contagem.resposta.body, { count: 1 });
});


test('marcarLida de observabilidade marca o grupo do fingerprint do próprio usuário', async () => {
  const { controller, chamadas } = criarController({
    patchData: { id: 'obs-2', lida: true, read_at: '2026-12-15T14:00:00.000Z', metadata: { modulo: 'observabilidade', fingerprint: 'fp-1' } },
  });
  const { res, resposta } = criarRes();
  await controller.marcarLida({
    params: { id: 'obs-2' },
    user: { uid: 'super-1', is_super_admin: true },
    empresa_id: null,
    impersonating: false,
  }, res);
  assert.equal(resposta.status, 200);
  assert.ok(temChamada(chamadas, 'notificacoes', 'eq', 'metadata->>modulo', 'observabilidade'));
  assert.ok(temChamada(chamadas, 'notificacoes', 'eq', 'metadata->>fingerprint', 'fp-1'));
  assert.ok(temChamada(chamadas, 'notificacoes', 'eq', 'lida', false));
  assert.ok(chamadas.filter(([t,m,c,v]) => t==='notificacoes' && m==='eq' && c==='usuario_id' && v==='super-1').length >= 2);
});
