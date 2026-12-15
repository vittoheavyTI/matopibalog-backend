'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

// Frente app Matopiba (decisões Jordão 2026-12-15) — lote backend:
//  - tipo de remuneração: autonomo | vinculado_comissao | vinculado_salario
//  - salário fechado: nenhum valor; salário+comissão: só comissão; autônomo: tudo
//  - vinculado NÃO lança viagem; autônomo lança; empresa lança p/ vinculado
//  - modalidades valor_fixo | por_km | por_tonelada (+ tonelada_km legado)
//  - redação também nas escritas (create/finalizar) e na estimativa

const { resolverTipoRemuneracao } = require('../utils/comissao');
const {
  MODALIDADES, normalizarModalidade, calcularValorFrete, estimarValorFrete,
} = require('../utils/calculoFrete');
const { redactFreteForDriver } = require('../services/permissions/driverFinancialRedaction');
const { buildFreightInsertPayload } = require('../services/freights/freightCreationService');

// ─── tipo de remuneração ─────────────────────────────────────────────────────
test('tipo remuneração: autônomo pelo tipo da empresa', () => {
  assert.equal(resolverTipoRemuneracao({ empresaTipo: 'autonomo', pagaComissao: false, percentualComissao: 0 }), 'autonomo');
});
test('tipo remuneração: vinculado com comissão (flag ligada ou legado com %)', () => {
  assert.equal(resolverTipoRemuneracao({ empresaTipo: 'transportadora', pagaComissao: true, percentualComissao: 12 }), 'vinculado_comissao');
  assert.equal(resolverTipoRemuneracao({ empresaTipo: 'transportadora', pagaComissao: undefined, percentualComissao: 12 }), 'vinculado_comissao');
});
test('tipo remuneração: salário fechado (flag desligada, sem % ou tipo desconhecido)', () => {
  assert.equal(resolverTipoRemuneracao({ empresaTipo: 'transportadora', pagaComissao: false, percentualComissao: 12 }), 'vinculado_salario');
  assert.equal(resolverTipoRemuneracao({ empresaTipo: 'transportadora', pagaComissao: true, percentualComissao: 0 }), 'vinculado_salario');
  assert.equal(resolverTipoRemuneracao({ empresaTipo: null, pagaComissao: undefined, percentualComissao: 0 }), 'vinculado_salario');
});

// ─── cálculo canônico ────────────────────────────────────────────────────────
test('modalidades: domínio com as três opções + tonelada_km legado', () => {
  assert.deepEqual(MODALIDADES, ['valor_fixo', 'por_km', 'por_tonelada', 'tonelada_km']);
  assert.equal(normalizarModalidade('por_km'), 'por_km');
  assert.equal(normalizarModalidade('por_tonelada'), 'por_tonelada');
  assert.equal(normalizarModalidade('outra'), null);
});
test('cálculo por_km: distância do odômetro × valor_km', () => {
  assert.equal(calcularValorFrete({ modalidade_calculo: 'por_km', valor_km: 5, km_inicial: 1000, km_final: 1500 }), 2500);
  assert.equal(calcularValorFrete({ modalidade_calculo: 'por_km', valor_km: 5, km_inicial: 1000 }), null);
});
test('cálculo por_tonelada: toneladas × valor_tonelada, sem KM', () => {
  assert.equal(calcularValorFrete({ modalidade_calculo: 'por_tonelada', toneladas: 30, valor_tonelada: 80 }), 2400);
  assert.equal(calcularValorFrete({ modalidade_calculo: 'por_tonelada', toneladas: 30 }), null);
});
test('cálculo valor_fixo e tonelada_km legado preservados', () => {
  assert.equal(calcularValorFrete({ modalidade_calculo: 'valor_fixo', valor_frete: 1234.5 }), 1234.5);
  assert.equal(calcularValorFrete({ modalidade_calculo: 'tonelada_km', toneladas: 30, valor_tonelada_km: 0.2, km_inicial: 1000, km_final: 1500 }), 3000);
});
test('estimativa por_km usa distância da rota e marca estimativa', () => {
  const e = estimarValorFrete({ modalidade_calculo: 'por_km', valor_km: 5, distancia_km: 412.5 });
  assert.equal(e.valor_estimado, 2062.5);
  assert.equal(e.distancia_km, 412.5);
  assert.equal(e.estimativa, true);
  const fixa = estimarValorFrete({ modalidade_calculo: 'por_tonelada', toneladas: 30, valor_tonelada: 80 });
  assert.equal(fixa.valor_estimado, 2400);
  assert.equal(fixa.estimativa, false);
});

// ─── redação por tipo ────────────────────────────────────────────────────────
const FRETE = () => ({
  id: 'f1', origem: 'A', destino: 'B', status: 'ativo', valor_frete: 1000,
  valor_tonelada_km: 2.5, valor_km: 5, valor_tonelada: 80, toneladas: 30,
  comissao_calculada: 120,
});
test('redação salário fechado: nenhum valor, nem comissão', () => {
  const r = redactFreteForDriver(FRETE(), 'full_freight_financial', 12, false, 'vinculado_salario');
  for (const campo of ['valor_frete', 'valor_tonelada_km', 'valor_km', 'valor_tonelada', 'toneladas', 'comissao_valor', 'comissao_percentual', 'comissao_calculada']) {
    assert.equal(r[campo], undefined, campo);
  }
  assert.equal(r.tipo_remuneracao, 'vinculado_salario');
  assert.equal(r.origem, 'A');
});
test('redação vinculado comissão: só comissão mesmo em full', () => {
  const r = redactFreteForDriver(FRETE(), 'full_freight_financial', 12, true, 'vinculado_comissao');
  assert.equal(r.valor_frete, undefined);
  assert.equal(r.valor_km, undefined);
  assert.equal(r.comissao_valor, 120);
  assert.equal(r.comissao_percentual, 12);
  assert.equal(r.comissao_calculada, undefined);
});
test('redação autônomo: tudo, sem comissão fabricada', () => {
  const r = redactFreteForDriver(FRETE(), 'commission_only', 12, true, 'autonomo');
  assert.equal(r.valor_frete, 1000);
  assert.equal(r.valor_km, 5);
  assert.equal(r.comissao_valor, null);
  assert.equal(r.tipo_remuneracao, 'autonomo');
});

// ─── payload de criação por modalidade ───────────────────────────────────────
const motoristaBase = { placa_veiculo: 'ABC1D23', percentual_comissao: 12, paga_comissao: true, empresa_id: 'e-1' };
test('create payload por_km sem KM final: valor 0 provisório, valor_km gravado', () => {
  const { payload } = buildFreightInsertPayload({
    body: { origem: 'A', destino: 'B', modalidade_calculo: 'por_km', valor_km: 5, km_inicial: 1000 },
    motoristaId: 'm-1', motorista: motoristaBase, empresa: { tipo: 'transportadora' }, unidadeOperacionalId: null,
  });
  assert.equal(payload.valor_frete, 0);
  assert.equal(payload.valor_km, 5);
  assert.equal(payload.valor_tonelada, null);
  assert.equal(payload.toneladas, null);
});
test('create payload por_tonelada: valor derivado já na criação', () => {
  const { payload, comissao } = buildFreightInsertPayload({
    body: { origem: 'A', destino: 'B', modalidade_calculo: 'por_tonelada', toneladas: 30, valor_tonelada: 80 },
    motoristaId: 'm-1', motorista: motoristaBase, empresa: { tipo: 'transportadora' }, unidadeOperacionalId: null,
  });
  assert.equal(payload.valor_frete, 2400);
  assert.equal(payload.valor_tonelada, 80);
  assert.equal(payload.toneladas, 30);
  assert.equal(comissao, 288);
});

// ─── controller: bloqueio vinculado, redação nas escritas, estimativa ───────
const controllerPath = require.resolve('../controllers/fretesController');

function criarController({ empresaTipo = 'transportadora', motoristaRow, freteRow } = {}) {
  const capturado = { insertPayload: null };
  const builder = (tabela) => {
    const ctx = { tabela };
    const b = {
      select() { return b; }, eq() { return b; }, in() { return b; },
      insert(payload) { capturado.insertPayload = payload; ctx.insert = true; return b; },
      update() { return b; },
      async single() {
        if (ctx.insert) return { data: { id: 'frete-1', ...capturado.insertPayload }, error: null };
        if (tabela === 'usuarios') return { data: { status: 'ativo', id: 'm-1', tipo: 'motorista', empresa_id: 'e-1', permission_template_id: null, empresas: { tipo: empresaTipo } }, error: null };
        if (tabela === 'motoristas') return { data: motoristaRow || { placa_veiculo: 'ABC1D23', percentual_comissao: 12, paga_comissao: true, empresa_id: 'e-1', unidade_operacional_id: null, empresas: { tipo: empresaTipo } }, error: null };
        if (tabela === 'empresas') return { data: { tipo: empresaTipo }, error: null };
        if (tabela === 'fretes') return { data: freteRow, error: null };
        return { data: null, error: null };
      },
      async maybeSingle() {
        if (tabela === 'motoristas') return { data: motoristaRow || { percentual_comissao: 12, paga_comissao: true, empresa_id: 'e-1' }, error: null };
        if (tabela === 'empresas') return { data: { tipo: empresaTipo }, error: null };
        if (tabela === 'usuarios') return { data: { id: 'm-1', tipo: 'motorista', empresa_id: 'e-1', permission_template_id: null, empresas: { tipo: empresaTipo } }, error: null };
        return { data: null, error: null };
      },
      then(resolve) { resolve({ data: [], error: null, count: 0 }); },
    };
    return b;
  };
  const supabaseMock = { from(t) { return builder(t); } };
  const originalLoad = Module._load;
  delete require.cache[controllerPath];
  try {
    Module._load = function (request, parent, isMain) {
      if (request === '../config/supabase') return supabaseMock;
      if (request === '../services/notificacaoService') {
        return { notificarFreteCriado: async () => null, notificarViagemFinalizada: async () => null };
      }
      if (request === '../services/freteDigitalEnvelopeService') {
        return {
          finalizarFreteComEnvelope: async (_sb, _req, { freteId, patch }) => ({
            frete: { id: freteId, status: 'finalizado', valor_frete: patch.valor_frete ?? 1000, valor_km: 5, toneladas: 30 },
          }),
          normalizarErroEnvelope: () => null,
        };
      }
      if (request === '../services/auth/trackingRevocacaoHook') return { revogarTrackingSeSemViagemAtiva: () => {} };
      if (request === '../services/campaign/freightRealtimeSignal') return { publicarStatusFrete: () => {} };
      if (request === '../services/operationalScopeService') {
        return {
          resolverEscopoOperacional: async () => ({ mode: 'ALL', authorized_empresa_ids: ['e-1'] }),
          aplicarEscopoOperacionalQuery: (q) => q,
          escopoTemSelecaoInvalida: () => false,
          canAccessUnit: () => true,
          deriveUnitForWrite: ({ motoristaUnitId }) => ({ ok: true, unidade_operacional_id: motoristaUnitId || null }),
        };
      }
      return originalLoad.call(this, request, parent, isMain);
    };
    return { controller: require(controllerPath), capturado };
  } finally {
    Module._load = originalLoad;
  }
}

async function chamar(fn, req) {
  let resposta = null;
  await fn(req, { status(s) { return { json(b) { resposta = { status: s, body: b }; } }; } });
  return resposta;
}

const BODY_FRETE = { origem: 'A', destino: 'B', modalidade_calculo: 'por_km', valor_km: 5, km_inicial: 1000 };

test('create: motorista vinculado NÃO lança viagem (403)', async () => {
  const { controller, capturado } = criarController({ empresaTipo: 'transportadora' });
  const r = await chamar(controller.create, {
    body: { ...BODY_FRETE },
    user: { role: 'motorista', uid: 'm-1', is_super_admin: false, empresa_tipo: 'transportadora' },
    empresa_id: 'e-1',
  });
  assert.equal(r.status, 403);
  assert.equal(capturado.insertPayload, null);
});

test('create: autônomo lança a própria viagem e vê tudo', async () => {
  const { controller } = criarController({ empresaTipo: 'autonomo' });
  const r = await chamar(controller.create, {
    body: { ...BODY_FRETE },
    user: { role: 'motorista', uid: 'm-1', is_super_admin: false, empresa_tipo: 'autonomo' },
    empresa_id: 'e-1',
  });
  assert.equal(r.status, 201);
  assert.equal(r.body.modalidade_calculo, 'por_km');
  assert.equal(r.body.valor_km, 5);
  assert.equal(r.body.tipo_remuneracao, 'autonomo');
  assert.equal(r.body.comissao_calculada, undefined);
});

test('create: empresa (admin) lança para vinculado normalmente', async () => {
  const { controller } = criarController({ empresaTipo: 'transportadora' });
  const r = await chamar(controller.create, {
    body: { ...BODY_FRETE, motorista_id: 'm-1' },
    user: { role: 'admin', uid: 'a-1', is_super_admin: false },
    empresa_id: 'e-1',
    headers: {},
  });
  assert.equal(r.status, 201);
  assert.equal(r.body.valor_km, 5);
});

test('finalizar: salário fechado finaliza sem receber valor nenhum', async () => {
  const freteRow = {
    id: 'f1', motorista_id: 'm-1', empresa_id: 'e-1', status: 'ativo',
    km_inicial: 1000, km_final: null, modalidade_calculo: 'por_km', valor_km: 5,
    foto_odometro_inicial_path: null, foto_odometro_final_path: null,
  };
  const { controller } = criarController({
    empresaTipo: 'transportadora',
    motoristaRow: { percentual_comissao: 12, paga_comissao: false, pode_finalizar_viagem: true, empresa_id: 'e-1', empresas: { tipo: 'transportadora' } },
    freteRow,
  });
  const r = await chamar(controller.finalizar, {
    params: { id: 'f1' }, body: { km_final: 1500 },
    user: { role: 'motorista', uid: 'm-1', is_super_admin: false, empresa_tipo: 'transportadora' },
    empresa_id: 'e-1',
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.status, 'finalizado');
  assert.equal(r.body.valor_frete, undefined);
  assert.equal(r.body.valor_km, undefined);
  assert.equal(r.body.comissao_valor, undefined);
  assert.equal(r.body.tipo_remuneracao, 'vinculado_salario');
});

test('finalizar por_km: valor derivado da distância (admin vê o valor)', async () => {
  const freteRow = {
    id: 'f1', motorista_id: 'm-1', empresa_id: 'e-1', status: 'ativo',
    km_inicial: 1000, km_final: null, modalidade_calculo: 'por_km', valor_km: 5,
    foto_odometro_inicial_path: null, foto_odometro_final_path: null,
  };
  const { controller } = criarController({ freteRow });
  const r = await chamar(controller.finalizar, {
    params: { id: 'f1' }, body: { km_final: 1500 },
    user: { role: 'admin', uid: 'a-1', is_super_admin: true },
    empresa_id: 'e-1',
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.valor_frete, 2500); // (1500-1000) * 5
});

test('estimativa: vinculado comissão vê só a comissão estimada', async () => {
  const { controller } = criarController({ empresaTipo: 'transportadora' });
  const r = await chamar(controller.estimativa, {
    body: { modalidade_calculo: 'por_km', valor_km: 5, distancia_km: 400 },
    user: { role: 'motorista', uid: 'm-1', is_super_admin: false, empresa_tipo: 'transportadora' },
    empresa_id: 'e-1',
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.valor_estimado, undefined);
  assert.equal(r.body.comissao_estimada, 240); // 2000 * 12%
  assert.equal(r.body.tipo_remuneracao, 'vinculado_comissao');
});

test('estimativa: salário fechado não vê valor', async () => {
  const { controller } = criarController({
    empresaTipo: 'transportadora',
    motoristaRow: { percentual_comissao: 12, paga_comissao: false, empresa_id: 'e-1' },
  });
  const r = await chamar(controller.estimativa, {
    body: { modalidade_calculo: 'valor_fixo', valor_frete: 2000 },
    user: { role: 'motorista', uid: 'm-1', is_super_admin: false, empresa_tipo: 'transportadora' },
    empresa_id: 'e-1',
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.estimativa_disponivel, false);
  assert.equal(r.body.valor_estimado, undefined);
  assert.equal(r.body.comissao_estimada, undefined);
});

test('estimativa: autônomo e admin veem o valor estimado', async () => {
  const { controller } = criarController({ empresaTipo: 'autonomo' });
  const r = await chamar(controller.estimativa, {
    body: { modalidade_calculo: 'por_tonelada', toneladas: 30, valor_tonelada: 80 },
    user: { role: 'motorista', uid: 'm-1', is_super_admin: false, empresa_tipo: 'autonomo' },
    empresa_id: 'e-1',
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.valor_estimado, 2400);
});
