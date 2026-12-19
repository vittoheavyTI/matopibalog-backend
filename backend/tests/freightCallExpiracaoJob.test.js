'use strict';

// Frente O (sala de guerra 2026-12-19) — expiração automática da chamada
// de frete + aviso ao gestor, SEM redistribuição automática (decisão do
// Jordão, opção 1): job one-shot expira vencidas agrupando por empresa e
// o aviso freight_call_expirada nasce no claim CAS de
// expirarChamadasVencidas, cobrindo job e expiração preguiçosa uma vez só.
// Registro do cron no Railway é gate externo — aqui prova-se código/fiação.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

const {
  service, makeSupabase, limparRegistros, notificacoesEmpresa,
  EMPRESA, EMPRESA_B, GESTOR,
} = require('./freightCallFakeSupabase');

// Intercepta config/supabase antes de carregar o job: createClient real
// derruba o Node 20 do CI (realtime-js sem WebSocket nativo) e o banco
// aqui é sempre o fake injetado (mesmo padrão da Frente P). O
// freightCallService já veio do harness com notificacaoService mockado
// (cache), então o aviso é registrado em notificacoesEmpresa.
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (/[\\/]config[\\/]supabase$/.test(request) || request.endsWith('config/supabase')) {
    return { from: () => { throw new Error('stub: use o db injetado'); } };
  }
  return originalLoad.call(this, request, parent, isMain);
};
const { expirarChamadasVencidasJob } = require('../jobs/expirarChamadasFrete');
Module._load = originalLoad;

const minutosAtras = (min) => new Date(Date.now() - min * 60000).toISOString();
const minutosFrente = (min) => new Date(Date.now() + min * 60000).toISOString();

function chamada(id, extra = {}) {
  return {
    id, empresa_id: EMPRESA, origem: 'Fazenda A', destino: 'Armazém B',
    peso_total_kg: 20000, valor_por_caminhao: 3000, modalidade_valor: 'valor_fixo_caminhao',
    valor_unitario: 3000, escopo_motoristas: 'frota_propria', pontos_coleta: [],
    equipamento: null, caminhoes_necessarios: 1, status: 'aberta',
    expires_at: minutosAtras(5), unidade_operacional_id: null,
    created_by: GESTOR.uid, created_at: minutosAtras(35), ...extra,
  };
}

function oferta(id, callId, motoristaId, status = 'pendente', extra = {}) {
  return {
    id, empresa_id: EMPRESA, motorista_empresa_id: EMPRESA, call_id: callId,
    motorista_id: motoristaId, capacidade_kg: 20000, equipamento: null, fracoes: [],
    mostrar_valor: false, valor_bruto_estimado: 3000, valor_motorista_estimado: null,
    comissao_percentual: null, vinculo_tipo: 'vinculado', status,
    created_at: minutosAtras(35), ...extra,
  };
}

const avisos = () => notificacoesEmpresa.filter((n) => n.dados.tipo === 'freight_call_expirada');

test('job expira vencidas de 2 empresas no escopo de cada uma; não vencida/preenchida/cancelada intactas e sem aviso', async () => {
  limparRegistros();
  const supabase = makeSupabase({
    freight_calls: [
      chamada('c-a'),
      chamada('c-b', { empresa_id: EMPRESA_B, origem: 'Fazenda C', destino: 'Porto D', created_by: 'gestor-b' }),
      chamada('c-viva', { expires_at: minutosFrente(20) }),
      chamada('c-preenchida', { status: 'preenchida' }),
      chamada('c-cancelada', { status: 'cancelada' }),
    ],
    freight_call_offers: [
      oferta('o-a1', 'c-a', 'm1'),
      oferta('o-b1', 'c-b', 'm2', 'pendente', { empresa_id: EMPRESA_B, motorista_empresa_id: EMPRESA_B }),
      oferta('o-viva', 'c-viva', 'm1'),
      oferta('o-preenchida', 'c-preenchida', 'm1', 'aceita'),
    ],
  });

  const resultado = await expirarChamadasVencidasJob({ db: supabase });
  assert.deepEqual(resultado, { avaliadas: 2, expiradas: 2, empresas: 2, falhas: 0, truncado: false });

  const status = Object.fromEntries(supabase._db.freight_calls.map((c) => [c.id, c.status]));
  assert.deepEqual(status, {
    'c-a': 'expirada', 'c-b': 'expirada', 'c-viva': 'aberta',
    'c-preenchida': 'preenchida', 'c-cancelada': 'cancelada',
  });
  const ofertas = Object.fromEntries(supabase._db.freight_call_offers.map((o) => [o.id, o.status]));
  assert.deepEqual(ofertas, {
    'o-a1': 'expirada', 'o-b1': 'expirada', 'o-viva': 'pendente', 'o-preenchida': 'aceita',
  });

  // Um aviso por chamada expirada, só para a empresa dona dela.
  assert.equal(avisos().length, 2);
  const avisoA = avisos().find((n) => n.dados.entidade_id === 'c-a');
  assert.equal(avisoA.empresaId, EMPRESA);
  assert.equal(avisoA.dados.titulo, 'Chamada de frete expirou sem motoristas');
  assert.equal(
    avisoA.dados.mensagem,
    'A chamada de Fazenda A para Armazém B expirou com 0/1 caminhões confirmados. '
      + 'Abra uma nova chamada para as vagas restantes.',
  );
  assert.equal(avisoA.dados.entidade_tipo, 'freight_call');
  assert.equal(avisoA.dados.dedupe_key, 'freight_call_expirada:c-a');
  assert.equal(avisoA.opcoes.permissao, 'freight.create');
  assert.equal(avisoA.opcoes.unidade_operacional_id, null);
  // Autor do evento é o tempo/job: o criador NÃO é excluído do aviso.
  assert.equal(avisoA.opcoes.excluir_usuario_id, undefined);
  const avisoB = avisos().find((n) => n.dados.entidade_id === 'c-b');
  assert.equal(avisoB.empresaId, EMPRESA_B);
  assert.match(avisoB.dados.mensagem, /Fazenda C para Porto D/);
  // Nenhuma oferta nova: sem redistribuição automática.
  assert.equal(supabase._db.freight_call_offers.length, 4);
});

test('aviso uma vez: reexecução do job e listagem depois não duplicam', async () => {
  limparRegistros();
  const supabase = makeSupabase({
    freight_calls: [chamada('c-1')],
    freight_call_offers: [oferta('o-1', 'c-1', 'm1')],
  });
  const primeira = await expirarChamadasVencidasJob({ db: supabase });
  assert.equal(primeira.expiradas, 1);
  const segunda = await expirarChamadasVencidasJob({ db: supabase });
  assert.deepEqual(segunda, { avaliadas: 0, expiradas: 0, empresas: 0, falhas: 0, truncado: false });
  const itens = await service.listarChamadas(supabase, { empresaId: EMPRESA });
  assert.equal(itens[0].status, 'expirada');
  assert.equal(avisos().length, 1);
});

test('expiração preguiçosa antes do job também avisa uma vez e o job seguinte não repete', async () => {
  limparRegistros();
  const supabase = makeSupabase({
    freight_calls: [chamada('c-1')],
    freight_call_offers: [oferta('o-1', 'c-1', 'm1')],
  });
  const itens = await service.listarChamadas(supabase, { empresaId: EMPRESA });
  assert.equal(itens[0].status, 'expirada');
  assert.equal(avisos().length, 1);
  const resultado = await expirarChamadasVencidasJob({ db: supabase });
  assert.equal(resultado.expiradas, 0);
  assert.equal(avisos().length, 1);
});

test('parcial 1/2: título/mensagem parciais, aceita preservada, pendente expirada', async () => {
  limparRegistros();
  const supabase = makeSupabase({
    freight_calls: [chamada('c-parcial', { caminhoes_necessarios: 2 })],
    freight_call_offers: [
      oferta('o-aceita', 'c-parcial', 'm1', 'aceita'),
      oferta('o-pendente', 'c-parcial', 'm2'),
    ],
  });
  const resultado = await expirarChamadasVencidasJob({ db: supabase });
  assert.equal(resultado.expiradas, 1);
  assert.equal(avisos().length, 1);
  assert.equal(avisos()[0].dados.titulo, 'Chamada de frete expirou parcialmente');
  assert.match(avisos()[0].dados.mensagem, /expirou com 1\/2 caminhões confirmados/);
  assert.match(avisos()[0].dados.mensagem, /Abra uma nova chamada/);
  const ofertas = Object.fromEntries(supabase._db.freight_call_offers.map((o) => [o.id, o.status]));
  assert.deepEqual(ofertas, { 'o-aceita': 'aceita', 'o-pendente': 'expirada' });
});

test('concorrência: duas execuções simultâneas expiram uma vez e avisam uma vez', async () => {
  limparRegistros();
  const supabase = makeSupabase({
    freight_calls: [chamada('c-1')],
    freight_call_offers: [oferta('o-1', 'c-1', 'm1')],
  });
  const [r1, r2] = await Promise.all([
    expirarChamadasVencidasJob({ db: supabase }),
    expirarChamadasVencidasJob({ db: supabase }),
  ]);
  assert.equal(r1.expiradas + r2.expiradas, 1);
  assert.equal(supabase._db.freight_calls[0].status, 'expirada');
  assert.equal(avisos().length, 1);
});

test('unidade da chamada vai no aviso para recorte enforced (mesma fiação do aceite)', async () => {
  limparRegistros();
  const supabase = makeSupabase({
    freight_calls: [chamada('c-uni', { unidade_operacional_id: 'uni-1' })],
    freight_call_offers: [oferta('o-1', 'c-uni', 'm1')],
  });
  await expirarChamadasVencidasJob({ db: supabase });
  assert.equal(avisos().length, 1);
  assert.equal(avisos()[0].opcoes.unidade_operacional_id, 'uni-1');
  assert.equal(avisos()[0].opcoes.permissao, 'freight.create');
});

test('erro numa empresa não impede as demais e conta em falhas', async () => {
  limparRegistros();
  const base = makeSupabase({
    freight_calls: [
      chamada('c-a'),
      chamada('c-b', { empresa_id: EMPRESA_B, created_by: 'gestor-b' }),
    ],
    freight_call_offers: [
      oferta('o-a', 'c-a', 'm1'),
      oferta('o-b', 'c-b', 'm2', 'pendente', { empresa_id: EMPRESA_B, motorista_empresa_id: EMPRESA_B }),
    ],
  });
  // Falha só no UPDATE das chamadas da empresa A (escrita), não na leitura.
  const db = {
    _db: base._db,
    rpc: base.rpc,
    from(tabela) {
      const builder = base.from(tabela);
      if (tabela !== 'freight_calls') return builder;
      let ehUpdate = false;
      let empresaFiltro = null;
      const wrapper = new Proxy(builder, {
        get(alvo, prop) {
          if (prop === 'update') return (patch) => { ehUpdate = true; alvo.update(patch); return wrapper; };
          if (prop === 'eq') return (col, val) => {
            if (col === 'empresa_id') empresaFiltro = val;
            alvo.eq(col, val);
            return wrapper;
          };
          if (prop === 'then') {
            return (resolve, reject) => {
              if (ehUpdate && empresaFiltro === EMPRESA) {
                resolve({ data: null, error: { message: 'falha simulada empresa A' } });
                return;
              }
              alvo.then(resolve, reject);
            };
          }
          const valor = alvo[prop];
          return typeof valor === 'function'
            ? (...args) => { const r = valor.apply(alvo, args); return r === alvo ? wrapper : r; }
            : valor;
        },
      });
      return wrapper;
    },
  };

  const resultado = await expirarChamadasVencidasJob({ db });
  assert.deepEqual(resultado, { avaliadas: 2, expiradas: 1, empresas: 2, falhas: 1, truncado: false });
  const status = Object.fromEntries(base._db.freight_calls.map((c) => [c.id, c.status]));
  assert.deepEqual(status, { 'c-a': 'aberta', 'c-b': 'expirada' });
  assert.equal(avisos().length, 1);
  assert.equal(avisos()[0].empresaId, EMPRESA_B);
});

test('teto da rodada: vencidas mais antigas primeiro, truncado honesto, próxima rodada completa sem duplicar aviso', async () => {
  limparRegistros();
  const supabase = makeSupabase({
    freight_calls: [
      chamada('c-nova', { expires_at: minutosAtras(10) }),
      chamada('c-antiga', { expires_at: minutosAtras(30) }),
      chamada('c-media', { expires_at: minutosAtras(20) }),
    ],
    freight_call_offers: [],
  });
  const primeira = await expirarChamadasVencidasJob({ db: supabase, limite: 2 });
  assert.deepEqual(primeira, { avaliadas: 2, expiradas: 2, empresas: 1, falhas: 0, truncado: true });
  const status1 = Object.fromEntries(supabase._db.freight_calls.map((c) => [c.id, c.status]));
  assert.deepEqual(status1, { 'c-nova': 'aberta', 'c-antiga': 'expirada', 'c-media': 'expirada' });

  const segunda = await expirarChamadasVencidasJob({ db: supabase, limite: 2 });
  assert.deepEqual(segunda, { avaliadas: 1, expiradas: 1, empresas: 1, falhas: 0, truncado: false });
  assert.equal(supabase._db.freight_calls.every((c) => c.status === 'expirada'), true);
  const dedupes = avisos().map((n) => n.dados.dedupe_key).sort();
  assert.deepEqual(dedupes, [
    'freight_call_expirada:c-antiga',
    'freight_call_expirada:c-media',
    'freight_call_expirada:c-nova',
  ]);
});

// Escopo real (notificacaoService de verdade, padrão Frente L/D4): com
// unidade + enforced, outra filial e sem membership fora; mesma filial,
// global e o próprio criador dentro (autor do evento é o tempo/job).
test('escopo enforced real: mesma filial/global/criador dentro, outra filial/sem membership fora', async () => {
  const servicePath = require.resolve('../services/notificacaoService');
  const { TEMPLATE_BASELINE_ALLOW } = require('../services/permissions/permissionRegistry');
  const usuariosData = [
    { id: 'criador-mesma' }, { id: 'gerente-outra' }, { id: 'gerente-global' }, { id: 'sem-membership' },
  ];
  const memberships = [
    { usuario_id: 'criador-mesma', scope_level: 'LOCAL', unidade_operacional_id: 'uni-1', status: 'ativo' },
    { usuario_id: 'gerente-outra', scope_level: 'LOCAL', unidade_operacional_id: 'uni-2', status: 'ativo' },
    { usuario_id: 'gerente-global', scope_level: 'GLOBAL', unidade_operacional_id: null, status: 'ativo' },
  ];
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
            data: { id: 'empresa-1', plano_id: 'plano-1', config_empresa: {}, operational_scope_mode: 'enforced' },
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
  const loadAnterior = Module._load;
  delete require.cache[servicePath];
  let notificacaoReal;
  try {
    Module._load = function (request, parent, isMain) {
      if (request === '../config/supabase') return supabaseMock;
      return loadAnterior.call(this, request, parent, isMain);
    };
    notificacaoReal = require(servicePath);
  } finally {
    Module._load = loadAnterior;
  }

  await notificacaoReal.criarParaEmpresa('empresa-1', {
    tipo: 'freight_call_expirada',
    titulo: 'Chamada de frete expirou sem motoristas',
    mensagem: 'A chamada de Fazenda A para Armazém B expirou com 0/1 caminhões confirmados. '
      + 'Abra uma nova chamada para as vagas restantes.',
    entidade_id: 'c-uni',
    entidade_tipo: 'freight_call',
    dedupe_key: 'freight_call_expirada:c-uni',
  }, { permissao: 'freight.create', unidade_operacional_id: 'uni-1' });

  assert.deepEqual(
    inserts.map((i) => i.usuario_id).sort(),
    ['criador-mesma', 'gerente-global'],
  );
  assert.deepEqual(
    inserts.map((i) => i.dedupe_key).sort(),
    ['criador-mesma:freight_call_expirada:c-uni', 'gerente-global:freight_call_expirada:c-uni'],
  );
});

test('fiação: toml aponta o job one-shot a cada 5 min, sem setInterval nem auto-execução ao importar', () => {
  const toml = fs.readFileSync(path.join(__dirname, '..', 'railway.cron.expirar-chamadas.toml'), 'utf8');
  assert.match(toml, /startCommand = "node jobs\/expirarChamadasFrete\.js"/);
  assert.match(toml, /restartPolicyType = "never"/);
  assert.match(toml, /\*\/5 \* \* \* \*/);
  const fonte = fs.readFileSync(path.join(__dirname, '..', 'jobs', 'expirarChamadasFrete.js'), 'utf8');
  assert.equal(/setInterval\s*\(/.test(fonte), false);
  assert.match(fonte, /require\.main === module/);
  assert.equal(typeof expirarChamadasVencidasJob, 'function');
});
