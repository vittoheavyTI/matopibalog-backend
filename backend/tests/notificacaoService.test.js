const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

const servicePath = require.resolve('../services/notificacaoService');

// Carrega o notificacaoService com um supabase mockado. O mock registra as
// chamadas feitas na query de `usuarios` (para conferir os filtros) e acumula
// os inserts feitos em `notificacoes` (para conferir o fan-out).
const carregarService = (usuariosData) => {
  const usuariosQuery = {
    calls: [],
    _id: null,
    select() { return this; },
    eq(...args) { this.calls.push(['eq', ...args]); if (args[0] === 'id') this._id = args[1]; return this; },
    neq(...args) { this.calls.push(['neq', ...args]); return this; },
    // Resolver de permissão efetiva (Frente B): usuário com template informado
    // em usuariosData[].template (default administrador).
    maybeSingle() {
      const u = (usuariosData || []).find((x) => x.id === this._id) || {};
      return Promise.resolve({
        data: {
          id: this._id, tipo: 'admin', empresa_id: 'empresa-1',
          permission_template_id: u.template || 'tpl-administrador',
          empresas: { tipo: 'transportadora' },
        },
        error: null,
      });
    },
    // Torna a query "awaitable": `await query` resolve com {data, error}.
    then(resolve) { resolve({ data: usuariosData, error: null }); },
  };

  // Templates baseline reais do registry: administrador tem tudo do evento,
  // operador não aprova lançamento nem vê frota/financeiro.
  const { TEMPLATE_BASELINE_ALLOW } = require('../services/permissions/permissionRegistry');
  const permissaoQuery = (tabela) => {
    const b = {
      _eq: {},
      select() { return b; },
      eq(col, val) { b._eq[col] = val; return b; },
      in() { return b; },
      maybeSingle() {
        if (tabela === 'empresas') {
          return Promise.resolve({ data: { id: 'empresa-1', plano_id: 'plano-1', config_empresa: {} }, error: null });
        }
        const stable = String(b._eq.id || '').replace('tpl-', '');
        return Promise.resolve({
          data: { id: b._eq.id, stable_key: stable, display_name: stable, driver_financial_visibility_mode: null },
          error: null,
        });
      },
      then(resolve) {
        if (tabela === 'permission_template_permissions') {
          const stable = String(b._eq.template_id || '').replace('tpl-', '');
          const chaves = TEMPLATE_BASELINE_ALLOW[stable] || [];
          return resolve({ data: chaves.map((k) => ({ permission_key: k, allowed: true })), error: null });
        }
        if (tabela === 'funcionalidades') {
          return resolve({ data: [{ id: 'func-fleet', codigo: 'fleet', ativo: true, status_ciclo_vida: 'disponivel' }], error: null });
        }
        if (tabela === 'plano_funcionalidades') {
          return resolve({ data: [{ funcionalidade_id: 'func-fleet', disponibilidade: 'incluida' }], error: null });
        }
        return resolve({ data: [], error: null }); // overrides/empresa_funcionalidades
      },
    };
    return b;
  };

  const inserts = [];
  const notificacoesMock = {
    select() { return this; },
    eq() { return this; },
    maybeSingle() { return Promise.resolve({ data: null, error: null }); },
    insert(payload) { inserts.push(payload); return this; },
    single() { return Promise.resolve({ data: { id: `notif-${inserts.length}` }, error: null }); },
  };

  const supabaseMock = {
    from(tabela) {
      if (tabela === 'usuarios') return usuariosQuery;
      if (tabela === 'notificacoes') return notificacoesMock;
      return permissaoQuery(tabela);
    },
  };

  const originalLoad = Module._load;
  delete require.cache[servicePath];
  try {
    Module._load = function (request, parent, isMain) {
      if (request === '../config/supabase') return supabaseMock;
      return originalLoad.call(this, request, parent, isMain);
    };
    return { service: require(servicePath), usuariosQuery, inserts };
  } finally {
    Module._load = originalLoad;
  }
};

const dadosBase = { tipo: 'frete_criado', titulo: 'Novo frete', mensagem: 'msg', dedupe_key: 'k' };

test('criarParaEmpresa filtra admins ativos e exclui o autor da acao', async () => {
  const { service, usuariosQuery, inserts } = carregarService([{ id: 'admin-2' }, { id: 'admin-3' }]);

  const resultado = await service.criarParaEmpresa('empresa-1', dadosBase, {
    somenteAdmins: true,
    excluir_usuario_id: 'admin-1',
  });

  const chamada = (metodo, ...args) =>
    usuariosQuery.calls.some(([nome, ...rest]) =>
      nome === metodo && rest.join('|') === args.join('|'));

  assert.ok(chamada('eq', 'empresa_id', 'empresa-1'), 'deve filtrar por empresa_id');
  assert.ok(chamada('eq', 'status', 'ativo'), 'deve filtrar por status ativo');
  assert.ok(chamada('eq', 'tipo', 'admin'), 'somenteAdmins deve filtrar tipo admin');
  assert.ok(chamada('neq', 'id', 'admin-1'), 'deve excluir o autor da acao');

  // Fan-out: uma notificacao por usuario retornado.
  assert.equal(inserts.length, 2);
  assert.deepEqual(inserts.map((i) => i.usuario_id).sort(), ['admin-2', 'admin-3']);
  assert.equal(resultado.length, 2);
});

test('criarParaEmpresa sem excluir_usuario_id nao aplica neq', async () => {
  const { service, usuariosQuery } = carregarService([{ id: 'admin-1' }]);

  await service.criarParaEmpresa('empresa-1', dadosBase, { somenteAdmins: true });

  const usouNeq = usuariosQuery.calls.some(([nome]) => nome === 'neq');
  assert.equal(usouNeq, false);
});

test('criarParaEmpresa retorna [] quando empresa_id ausente', async () => {
  const { service, inserts } = carregarService([]);
  const resultado = await service.criarParaEmpresa(null, dadosBase, { somenteAdmins: true });
  assert.deepEqual(resultado, []);
  assert.equal(inserts.length, 0);
});

test('notificarEventoOperacional avisa admins e motorista afetado, menos o autor, com dedupe e link', async () => {
  const { service, usuariosQuery, inserts } = carregarService([{ id: 'admin-2' }]);
  const resultado = await service.notificarEventoOperacional({
    empresa_id: 'empresa-1', actor_id: 'admin-1', motorista_id: 'mot-1',
    tipo: 'frota_motorista_atribuido', titulo: 'Motorista atribuído',
    mensagem: 'Um motorista foi vinculado.', entidade_tipo: 'driver_assignment',
    entidade_id: 'vinc-1', event_key: 'frota_motorista_atribuido:driver_assignment:vinc-1:v1',
  });
  assert.ok(usuariosQuery.calls.some(([n, ...r]) => n === 'neq' && r.join('|') === 'id|admin-1'));
  assert.deepEqual(inserts.map((i) => i.usuario_id).sort(), ['admin-2', 'mot-1']);
  assert.ok(inserts.every((i) => i.dedupe_key.endsWith('operacional:frota_motorista_atribuido:driver_assignment:vinc-1:v1')));
  assert.ok(inserts.every((i) => i.metadata.link === '/frota' && i.metadata.auditoria === 'operator_audit_events'));
  assert.equal(resultado.length, 2);
});

test('notificarEventoOperacional não notifica o autor nem sem empresa/evento', async () => {
  const { service, inserts } = carregarService([]);
  assert.deepEqual(await service.notificarEventoOperacional({ tipo: 'x', event_key: 'k' }), []);
  await service.notificarEventoOperacional({
    empresa_id: 'empresa-1', actor_id: 'mot-1', motorista_id: 'mot-1',
    tipo: 'frota_odometro', titulo: 'Odômetro', mensagem: 'msg', event_key: 'k2',
  });
  assert.equal(inserts.length, 0);
});

test('Frente B: lançamento pendente só notifica quem tem launch.approve (operador fora)', async () => {
  const { service, inserts } = carregarService([
    { id: 'gerente-1', template: 'tpl-gerente_frota' },
    { id: 'operador-1', template: 'tpl-operador' },
    { id: 'financeiro-1', template: 'tpl-financeiro' },
  ]);
  await service.notificarLancamentoCriado(
    { id: 'lanc-1', empresa_id: 'empresa-1', status: 'pendente' }, 'despesa',
  );
  assert.deepEqual(inserts.map((i) => i.usuario_id), ['gerente-1']);
});

test('Frente B: frete criado notifica freight.view; inadimplência só finance.saas.view', async () => {
  const a = carregarService([
    { id: 'operador-1', template: 'tpl-operador' },
    { id: 'financeiro-1', template: 'tpl-financeiro' },
  ]);
  await a.service.criarParaEmpresa('empresa-1',
    { tipo: 'inadimplencia', titulo: 'Fatura', mensagem: 'msg', dedupe_key: 'k-inad' },
    { permissao: 'finance.saas.view' });
  assert.deepEqual(a.inserts.map((i) => i.usuario_id), ['financeiro-1']);
});

test('Frente B: tipo sem permissão conhecida não faz fan-out (fail-closed)', async () => {
  const { service, inserts } = carregarService([{ id: 'admin-1' }]);
  const r = await service.criarParaEmpresa('empresa-1',
    { tipo: 'tipo_desconhecido', titulo: 'x', mensagem: 'y', dedupe_key: 'k-x' },
    { somenteAdmins: true });
  assert.deepEqual(r, []);
  assert.equal(inserts.length, 0);
  assert.equal(service.permissaoDoEvento('frota_ativo_criado'), 'fleet.view');
  assert.equal(service.permissaoDoEvento('estrutura_operacional'), 'estrutura_operacional.gerenciar');
});

test('escopo: super-admin fora do fan-out operacional, dentro do de plataforma', async () => {
  const a = carregarService([
    { id: 'admin-1' },
    { id: 'super-1', is_super_admin: true },
  ]);
  // O mock de usuarios devolve a lista como está; is_super_admin vem da linha.
  await a.service.criarParaEmpresa('empresa-1', dadosBase, { permissao: 'freight.view' });
  assert.deepEqual(a.inserts.map((i) => i.usuario_id), ['admin-1']);
  assert.equal(a.inserts[0].metadata.categoria, 'operacional');

  const b = carregarService([
    { id: 'admin-1' },
    { id: 'super-1', is_super_admin: true },
  ]);
  await b.service.criarParaEmpresa('empresa-1',
    { tipo: 'frete_criado', titulo: 'Escalado', mensagem: 'msg', dedupe_key: 'k-esc', metadata: { escalado: true } },
    { permissao: 'freight.view' });
  assert.deepEqual(b.inserts.map((i) => i.usuario_id).sort(), ['admin-1', 'super-1']);
  assert.ok(b.inserts.every((i) => i.metadata.categoria === 'plataforma'));
});
