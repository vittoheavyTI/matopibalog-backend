'use strict';

// Frente L (sala de guerra 2026-12-19) — resíduo D4: chamadores de frete
// que notificavam a empresa sem passar unidade_operacional_id (gerente de
// outra filial recebia alerta de frete alheio com escopo enforced).
// Prova: com unidade, outra filial fora e mesma filial/global dentro; sem
// unidade ou modo legado, fan-out atual preservado; fiação dos chamadores.
// (reexecução de CI: suíte completa local 2789 pass/0 fail, falha no CI sem log acessível; suíte Node 20 ambiente limpo também 2789 pass/0 fail)

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

const servicePath = require.resolve('../services/notificacaoService');
const { TEMPLATE_BASELINE_ALLOW } = require('../services/permissions/permissionRegistry');

const carregarService = (usuariosData, { mode = 'enforced', memberships = [] } = {}) => {
  const usuariosQuery = {
    _id: null,
    select() { return this; },
    eq(col, val) { if (col === 'id') this._id = val; return this; },
    neq() { return this; },
    maybeSingle() {
      return Promise.resolve({
        data: {
          id: this._id, tipo: 'admin', empresa_id: 'empresa-1',
          permission_template_id: 'tpl-administrador',
          empresas: { tipo: 'transportadora' },
        },
        error: null,
      });
    },
    then(resolve) { resolve({ data: usuariosData, error: null }); },
  };

  const generica = (tabela) => {
    const b = {
      _eq: {},
      select() { return b; },
      eq(col, val) { b._eq[col] = val; return b; },
      in() { return b; },
      maybeSingle() {
        if (tabela === 'empresas') {
          return Promise.resolve({
            data: { id: 'empresa-1', plano_id: 'plano-1', config_empresa: {}, operational_scope_mode: mode },
            error: null,
          });
        }
        const stable = String(b._eq.id || '').replace('tpl-', '');
        return Promise.resolve({
          data: { id: b._eq.id, stable_key: stable, display_name: stable, driver_financial_visibility_mode: null },
          error: null,
        });
      },
      then(resolve) {
        if (tabela === 'usuario_operacional_memberships') return resolve({ data: memberships, error: null });
        if (tabela === 'regiao_operacional_unidades') return resolve({ data: [], error: null });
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
        return resolve({ data: [], error: null });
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
      return generica(tabela);
    },
  };

  const originalLoad = Module._load;
  delete require.cache[servicePath];
  try {
    Module._load = function (request, parent, isMain) {
      if (request === '../config/supabase') return supabaseMock;
      return originalLoad.call(this, request, parent, isMain);
    };
    return { service: require(servicePath), inserts };
  } finally {
    Module._load = originalLoad;
  }
};

const USUARIOS = [
  { id: 'gerente-mesma' }, { id: 'gerente-outra' }, { id: 'gerente-global' }, { id: 'sem-membership' },
];
const MEMBERSHIPS = [
  { usuario_id: 'gerente-mesma', scope_level: 'LOCAL', unidade_operacional_id: 'uni-1', status: 'ativo' },
  { usuario_id: 'gerente-outra', scope_level: 'LOCAL', unidade_operacional_id: 'uni-2', status: 'ativo' },
  { usuario_id: 'gerente-global', scope_level: 'GLOBAL', unidade_operacional_id: null, status: 'ativo' },
];
const dados = { tipo: 'frete_criado', titulo: 'Novo frete', mensagem: 'msg', dedupe_key: 'k-d4' };

test('D4/L com unidade e enforced: mesma filial e global dentro, outra filial e sem membership fora', async () => {
  const { service, inserts } = carregarService(USUARIOS, { memberships: MEMBERSHIPS });
  await service.criarParaEmpresa('empresa-1', dados, {
    permissao: 'freight.view', unidade_operacional_id: 'uni-1',
  });
  assert.deepEqual(inserts.map((i) => i.usuario_id).sort(), ['gerente-global', 'gerente-mesma']);
});

test('D4/L sem unidade: comportamento atual preservado (empresa inteira)', async () => {
  const { service, inserts } = carregarService(USUARIOS, { memberships: MEMBERSHIPS });
  await service.criarParaEmpresa('empresa-1', dados, { permissao: 'freight.view' });
  assert.deepEqual(inserts.map((i) => i.usuario_id).sort(),
    ['gerente-global', 'gerente-mesma', 'gerente-outra', 'sem-membership']);
});

test('D4/L com unidade mas modo legado: fan-out atual preservado', async () => {
  const { service, inserts } = carregarService(USUARIOS, { mode: 'legacy', memberships: MEMBERSHIPS });
  await service.criarParaEmpresa('empresa-1', dados, {
    permissao: 'freight.view', unidade_operacional_id: 'uni-1',
  });
  assert.equal(inserts.length, 4);
});

test('D4/L cancelamento (evento operacional) com unidade recorta e motorista segue avisado', async () => {
  const { service, inserts } = carregarService(USUARIOS, { memberships: MEMBERSHIPS });
  await service.notificarEventoOperacional({
    empresa_id: 'empresa-1', actor_id: 'autor-1', motorista_id: 'mot-1',
    tipo: 'frete_cancelado', titulo: 'Frete cancelado', mensagem: 'Um frete foi cancelado.',
    entidade_tipo: 'frete', entidade_id: 'frete-1', event_key: 'frete_cancelado:frete-1',
    link: '/relatorios/viagens', unidade_operacional_id: 'uni-1',
  });
  assert.deepEqual(inserts.map((i) => i.usuario_id).sort(), ['gerente-global', 'gerente-mesma', 'mot-1']);
});

test('D4/L lançamento pendente com unidade do frete recorta aprovadores', async () => {
  const { service, inserts } = carregarService(USUARIOS, { memberships: MEMBERSHIPS });
  await service.notificarLancamentoCriado(
    { id: 'lanc-1', empresa_id: 'empresa-1', status: 'pendente', unidade_operacional_id: 'uni-2' },
    'despesa',
  );
  assert.deepEqual(inserts.map((i) => i.usuario_id).sort(), ['gerente-global', 'gerente-outra']);
});

test('D4/L fiação: chamadores de frete passam a unidade que já têm em mãos', () => {
  const ler = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

  const fretes = ler('controllers/fretesController.js');
  assert.match(fretes, /unidade_operacional_id: data\?\.unidade_operacional_id \|\| frete\.unidade_operacional_id/);
  assert.match(fretes, /unidade_operacional_id: frete\.unidade_operacional_id \|\| null,\n    \}\)\.catch/);

  const chamada = ler('services/freightCalls/freightCallService.js');
  assert.match(chamada, /unidade_operacional_id: chamada\.unidade_operacional_id \|\| null/);

  const job = ler('jobs/torreAlertas.js');
  assert.match(job, /unidadesDosFretes\(db, empresaId, freteIds\)/);
  assert.match(job, /unidadePorAlerta\.get\(`\$\{estado\.empresa_id\}:\$\{estado\.entidade_id\}`\)/);

  const freteService = ler('services/freteService.js');
  assert.match(freteService, /select\('status, motorista_id, unidade_operacional_id'\)/);
  assert.match(freteService, /select\('id, unidade_operacional_id'\)/);
  assert.match(freteService, /unidadeOperacionalId: abertos\[0\]\.unidade_operacional_id/);

  for (const arquivo of ['despesasController.js', 'abastecimentosController.js', 'valesController.js']) {
    assert.match(ler(`controllers/${arquivo}`),
      /unidade_operacional_id: freteResolvido\.unidadeOperacionalId \|\| null/, arquivo);
  }

  const notificacao = ler('services/notificacaoService.js');
  assert.match(notificacao, /unidade_operacional_id: lancamento\.unidade_operacional_id \|\| null/);
  assert.match(notificacao, /unidade_operacional_id: unidade_operacional_id \|\| null/);
});
