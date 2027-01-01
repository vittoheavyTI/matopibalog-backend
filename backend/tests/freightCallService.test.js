'use strict';

// freightCallService exige notificacaoService (config/supabase real no topo,
// process.exit sem env) e freightCreationService. Intercepta ANTES de carregar
// o service, mesmo padrão de dispatchService.test.js, registrando as chamadas
// para asserção. realtimeBus também é substituído (sinal best-effort).
const Module = require('node:module');
const originalLoad = Module._load;

const notificacoesUsuario = [];
const notificacoesEmpresa = [];
const fretesCriados = [];
const sinaisRealtime = [];
let falharMaterializacao = false;

Module._load = function (request, parent, isMain) {
  if (request === '../notificacaoService' || /[\\/]services[\\/]notificacaoService$/.test(request)) {
    return {
      criarParaUsuario: async (usuarioId, dados) => { notificacoesUsuario.push({ usuarioId, dados }); return null; },
      criarParaEmpresa: async (empresaId, dados, opcoes) => { notificacoesEmpresa.push({ empresaId, dados, opcoes }); return []; },
    };
  }
  if (/freights[\\/]freightCreationService$/.test(request)) {
    return {
      createFreight: async (supabase, { user, body, motoristaId, forcedId }) => {
        if (falharMaterializacao) {
          const erro = new Error('Erro ao inserir frete.');
          erro.status = 500;
          erro.code = 'freight_insert_failed';
          throw erro;
        }
        fretesCriados.push({ user, body, motoristaId, forcedId });
        return { data: { id: forcedId, motorista_id: motoristaId, ...body }, replay: false };
      },
    };
  }
  if (request === '../realtimeBus' || /[\\/]services[\\/]realtimeBus$/.test(request)) {
    return { publish: (evento) => { sinaisRealtime.push(evento); } };
  }
  return originalLoad.call(this, request, parent, isMain);
};

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const service = require('../services/freightCalls/freightCallService');
const { FreightCallError } = service;

Module._load = originalLoad;

// ---------------------------------------------------------------------------
// Fake Supabase em memória (query builder mínimo usado pelo service) + RPCs que
// espelham a semântica do SQL da migration 129 (a atomicidade real é do
// Postgres; aqui provamos o comportamento do service sobre essa semântica).
// ---------------------------------------------------------------------------

// Fixtures LITERAIS de erro da migration 139 pendente (formas reais do
// PostgREST e do Postgres) — a detecção é por código+coluna, não por regex
// solta na mensagem.
const ERRO_139_PGRST204 = {
  code: 'PGRST204',
  message: "Could not find the 'disponibilidade_status' column of 'motoristas' in the schema cache",
  details: null, hint: null,
};
const ERRO_139_42703 = {
  code: '42703',
  message: 'column motoristas.disponibilidade_status does not exist',
  details: null, hint: null,
};
const COLUNAS_139_TESTE = ['disponibilidade_status', 'disponibilidade_ate',
  'horario_chamada_inicio_min', 'horario_chamada_fim_min', 'fuso_offset_min',
  'pausa_automatica_descanso'];

function makeSupabase(tabelas = {}, { tableErrors = {}, sem132 = false, sem139 = false, erro139 = ERRO_139_PGRST204 } = {}) {
  const db = {
    motoristas: [], usuarios: [], fretes: [], driver_vehicle_assignments: [],
    fleet_assets: [], vehicle_compositions: [], vehicle_composition_members: [], freight_calls: [], freight_call_offers: [],
    ...tabelas,
  };

  function builder(tabela) {
    const estado = {
      op: 'select', filtros: [], patch: null, linhas: null, limite: null, comSelect: false,
      colunasSelect: '',
    };
    const b = {
      select(colunas) { estado.comSelect = true; estado.colunasSelect = String(colunas || ''); return b; },
      ilike(col, padrao) {
        const trecho = String(padrao).replace(/%/g, '');
        estado.filtros.push((r) => String(r[col] || '').includes(trecho));
        return b;
      },
      eq(col, val) { estado.filtros.push((r) => r[col] === val); return b; },
      neq(col, val) { estado.filtros.push((r) => r[col] !== val); return b; },
      in(col, vals) { estado.filtros.push((r) => vals.includes(r[col])); return b; },
      is(col, val) { estado.filtros.push((r) => (r[col] ?? null) === val); return b; },
      lte(col, val) { estado.filtros.push((r) => r[col] <= val); return b; },
      order() { return b; },
      limit(n) { estado.limite = n; return b; },
      insert(linhas) {
        estado.op = 'insert';
        estado.linhas = (Array.isArray(linhas) ? linhas : [linhas]).map((l) => ({
          id: crypto.randomUUID(), created_at: new Date().toISOString(), ...l,
        }));
        return b;
      },
      update(patch) { estado.op = 'update'; estado.patch = patch; return b; },
      delete() { estado.op = 'delete'; return b; },
      _executar() {
        if (tableErrors[tabela]) return { data: null, error: tableErrors[tabela] };
        if (sem139 && tabela === 'motoristas') {
          const toca139 = COLUNAS_139_TESTE.some((c) => estado.colunasSelect.includes(c))
            || (estado.patch && COLUNAS_139_TESTE.some((c) => c in estado.patch));
          if (toca139) return { data: null, error: erro139 };
        }
        const rows = db[tabela] || (db[tabela] = []);
        const filtradas = () => rows.filter((r) => estado.filtros.every((f) => f(r)));
        if (estado.op === 'insert') {
          if (sem132) {
            const colunas132 = ['modalidade_valor', 'valor_unitario', 'escopo_motoristas', 'origem_latitude', 'origem_longitude', 'motorista_empresa_id', 'vinculo_tipo', 'distancia_origem_km', 'toneladas_estimadas', 'valor_bruto_estimado', 'mostrar_valor', 'comissao_percentual', 'valor_motorista_estimado'];
            const ausente = colunas132.find((c) => estado.linhas.some((l) => c in l));
            if (ausente) {
              return { data: null, error: { code: 'PGRST204', message: `Could not find the '${ausente}' column of '${tabela}' in the schema cache` } };
            }
          }
          rows.push(...estado.linhas);
          return { data: estado.linhas, error: null };
        }
        if (estado.op === 'update') {
          const alvo = filtradas();
          for (const row of alvo) Object.assign(row, estado.patch);
          return { data: estado.comSelect ? alvo : null, error: null };
        }
        if (estado.op === 'delete') {
          db[tabela] = rows.filter((r) => !estado.filtros.every((f) => f(r)));
          return { data: null, error: null };
        }
        let resultado = filtradas();
        if (estado.limite) resultado = resultado.slice(0, estado.limite);
        return { data: resultado, error: null };
      },
      maybeSingle() {
        const { data, error } = b._executar();
        return Promise.resolve({ data: error ? null : (data[0] || null), error });
      },
      single() {
        const { data, error } = b._executar();
        return Promise.resolve({ data: error ? null : (data[0] || null), error });
      },
      then(resolve, reject) {
        try { resolve(b._executar()); } catch (e) { reject(e); }
      },
    };
    return b;
  }

  // Espelha a atribuição de frações do SQL (migration 129, seção 5): pontos
  // na ordem, saldo = peso − frações das aceitas anteriores (por sequencia),
  // aloca até a capacidade; capacidade null = saldo inteiro do primeiro
  // ponto com saldo (ou todo o restante, se for a última vaga).
  function alocarFracoesRpc(chamada, oferta, confirmadosAntes) {
    const pontos = Array.isArray(chamada.pontos_coleta) ? chamada.pontos_coleta : [];
    if (!pontos.length) return [];
    const ultimaVaga = confirmadosAntes + 1 >= chamada.caminhoes_necessarios;
    let capacidadeRestante = oferta.capacidade_kg === null || oferta.capacidade_kg === undefined
      ? null : Number(oferta.capacidade_kg);
    const fracoes = [];
    for (let indice = 0; indice < pontos.length; indice += 1) {
      if (capacidadeRestante !== null && capacidadeRestante <= 0) break;
      const sequencia = indice + 1;
      const jaAtribuido = db.freight_call_offers
        .filter((o) => o.call_id === chamada.id && o.status === 'aceita')
        .flatMap((o) => o.fracoes || [])
        .filter((f) => f.sequencia === sequencia)
        .reduce((total, f) => total + Number(f.peso_kg), 0);
      const saldo = Number(pontos[indice].peso_kg) - jaAtribuido;
      if (!(saldo > 0)) continue;
      const alocar = capacidadeRestante === null ? saldo : Math.min(saldo, capacidadeRestante);
      if (capacidadeRestante !== null) capacidadeRestante -= alocar;
      fracoes.push({
        ponto_nome: pontos[indice].nome,
        endereco: pontos[indice].endereco ?? null,
        peso_kg: alocar,
        sequencia,
      });
      if ((oferta.capacidade_kg === null || oferta.capacidade_kg === undefined) && !ultimaVaga) break;
    }
    return fracoes;
  }

  function rpcAccept({ p_offer_id, p_motorista_id }) {
    const oferta = db.freight_call_offers.find((o) => o.id === p_offer_id);
    if (!oferta) return { ok: false, code: 'oferta_nao_encontrada', fracoes: [] };
    if (oferta.motorista_id !== p_motorista_id) return { ok: false, code: 'oferta_de_outro_motorista', call_id: oferta.call_id, fracoes: [] };
    const chamada = db.freight_calls.find((c) => c.id === oferta.call_id);
    const confirmados = () => db.freight_call_offers.filter((o) => o.call_id === chamada.id && o.status === 'aceita').length;
    const base = () => ({
      call_id: chamada.id, confirmados: confirmados(),
      caminhoes_necessarios: chamada.caminhoes_necessarios, chamada_status: chamada.status,
      fracoes: oferta.fracoes || [],
    });
    if (oferta.status === 'aceita') return { ok: true, code: 'ja_aceita', ...base() };
    if (oferta.status !== 'pendente') return { ok: false, code: 'oferta_nao_pendente', oferta_status: oferta.status, ...base() };
    if (chamada.status !== 'aberta') {
      return { ok: false, code: chamada.status === 'preenchida' ? 'chamada_preenchida' : 'chamada_nao_aberta', ...base() };
    }
    if (new Date(chamada.expires_at).getTime() <= Date.now()) return { ok: false, code: 'chamada_expirada', ...base() };
    if (confirmados() >= chamada.caminhoes_necessarios) return { ok: false, code: 'chamada_preenchida', ...base() };
    oferta.fracoes = alocarFracoesRpc(chamada, oferta, confirmados());
    oferta.status = 'aceita';
    oferta.responded_at = new Date().toISOString();
    if (confirmados() >= chamada.caminhoes_necessarios) {
      chamada.status = 'preenchida';
      for (const o of db.freight_call_offers) {
        if (o.call_id === chamada.id && o.status === 'pendente') o.status = 'perdida';
      }
    }
    return { ok: true, code: 'aceita', ...base() };
  }

  function rpcDecline({ p_offer_id, p_motorista_id, p_reason }) {
    const oferta = db.freight_call_offers.find((o) => o.id === p_offer_id);
    if (!oferta) return { ok: false, code: 'oferta_nao_encontrada' };
    if (oferta.motorista_id !== p_motorista_id) return { ok: false, code: 'oferta_de_outro_motorista', call_id: oferta.call_id };
    const chamada = db.freight_calls.find((c) => c.id === oferta.call_id);
    const base = {
      call_id: chamada.id,
      confirmados: db.freight_call_offers.filter((o) => o.call_id === chamada.id && o.status === 'aceita').length,
      caminhoes_necessarios: chamada.caminhoes_necessarios, chamada_status: chamada.status,
    };
    if (oferta.status === 'recusada') return { ok: true, code: 'ja_recusada', ...base };
    if (oferta.status !== 'pendente') return { ok: false, code: 'oferta_nao_pendente', oferta_status: oferta.status, ...base };
    oferta.status = 'recusada';
    oferta.decline_reason = p_reason || null;
    oferta.responded_at = new Date().toISOString();
    // Migration 133: sem pendente capaz de preencher as vagas, encerra
    // 'sem_motoristas' na mesma decisão (nunca 'cancelada').
    const pendentes = db.freight_call_offers.filter((o) => o.call_id === chamada.id && o.status === 'pendente').length;
    if (chamada.status === 'aberta' && pendentes === 0
      && new Date(chamada.expires_at).getTime() > Date.now()
      && base.confirmados < chamada.caminhoes_necessarios) {
      chamada.status = 'sem_motoristas';
    }
    return { ok: true, code: 'recusada', ...base, chamada_status: chamada.status };
  }

  return {
    _db: db,
    from: (tabela) => builder(tabela),
    rpc: async (nome, params) => {
      if (nome === 'freight_call_accept') return { data: rpcAccept(params), error: null };
      if (nome === 'freight_call_decline') return { data: rpcDecline(params), error: null };
      return { data: null, error: { code: '42883', message: `function ${nome} does not exist` } };
    },
  };
}

const EMPRESA = 'empresa-1';
const GESTOR = { uid: 'gestor-1', role: 'admin' };

// def.capacidade / def.tipo_carreta = cadastro da carreta (fleet_assets
// vinculado e ativo), única fonte da chamada. def.capacidade_declarada /
// def.tipo_carreta_declarado = campos legados declarados no app do motorista
// (motoristas.capacidade_carga_kg/tipo_carreta), que NÃO podem ser usados.
// def.disponivel = toggle legado disponivel_para_fretes (ignorado: aprovado
// e ativo já nasce ativado). def.sem_cadastro_carreta força não criar ativo.
function seedMotoristas(defs) {
  const motoristas = [];
  const usuarios = [];
  const driverVehicleAssignments = [];
  const fleetAssets = [];
  for (const def of defs) {
    motoristas.push({
      id: def.id, empresa_id: EMPRESA, status_cadastro: def.status_cadastro || 'aprovado',
      placa_veiculo: def.placa || null, unidade_operacional_id: null,
      disponivel_para_fretes: def.disponivel === true,
      disponivel_desde: def.disponivel ? '2026-12-19T08:00:00.000Z' : null,
      capacidade_carga_kg: def.capacidade_declarada ?? null,
      tipo_carreta: def.tipo_carreta_declarado ?? null,
      disponibilidade_status: def.disponibilidade_status || 'disponivel',
      disponibilidade_ate: def.disponibilidade_ate ?? null,
      horario_chamada_inicio_min: def.horario_inicio_min ?? null,
      horario_chamada_fim_min: def.horario_fim_min ?? null,
      fuso_offset_min: def.fuso_offset_min ?? -180,
      pausa_automatica_descanso: def.pausa_automatica_descanso !== false,
    });
    usuarios.push({
      id: def.id, empresa_id: EMPRESA, nome: def.nome || `Motorista ${def.id}`,
      status: def.usuario_status || 'ativo',
    });
    const temCadastroCarreta = !def.sem_cadastro_carreta
      && (def.capacidade != null || def.tipo_carreta != null);
    if (temCadastroCarreta) {
      const assetId = `asset-${def.id}`;
      fleetAssets.push({
        id: assetId, empresa_id: EMPRESA, status: 'active',
        plate: def.placa_ativo || null,
        useful_capacity_kg: def.capacidade ?? null,
        metadata: def.tipo_carreta ? { equipamento: def.tipo_carreta } : {},
      });
      driverVehicleAssignments.push({
        driver_id: def.id, asset_id: assetId, composition_id: null,
        empresa_id: EMPRESA, assignment_status: 'active', valid_until: null,
      });
    }
  }
  return {
    motoristas, usuarios,
    driver_vehicle_assignments: driverVehicleAssignments,
    fleet_assets: fleetAssets,
    vehicle_compositions: [],
  };
}

function limparRegistros() {
  notificacoesUsuario.length = 0;
  notificacoesEmpresa.length = 0;
  fretesCriados.length = 0;
  sinaisRealtime.length = 0;
  falharMaterializacao = false;
}

// ---------------------------------------------------------------------------
// calcularCaminhoes (puro)
// ---------------------------------------------------------------------------

test('calcularCaminhoes: cobre exato com os maiores primeiro', () => {
  const r = service.calcularCaminhoes(30000, [
    { motorista_id: 'm3', capacidade_kg: 5000 },
    { motorista_id: 'm1', capacidade_kg: 20000 },
    { motorista_id: 'm2', capacidade_kg: 10000 },
  ]);
  assert.equal(r.caminhoes_necessarios, 2);
  assert.equal(r.suficiente, true);
  assert.equal(r.capacidade_selecionada_kg, 30000);
  assert.equal(r.capacidade_disponivel_kg, 35000);
  assert.deepEqual(r.candidatos.map((c) => [c.motorista_id, c.selecionado_no_calculo]),
    [['m1', true], ['m2', true], ['m3', false]]);
});

test('calcularCaminhoes: sobra no último caminhão conta como suficiente', () => {
  const r = service.calcularCaminhoes(25000, [
    { motorista_id: 'm1', capacidade_kg: 20000 },
    { motorista_id: 'm2', capacidade_kg: 10000 },
  ]);
  assert.equal(r.caminhoes_necessarios, 2);
  assert.equal(r.suficiente, true);
  assert.equal(r.capacidade_selecionada_kg, 30000);
});

test('calcularCaminhoes: capacidade conhecida insuficiente estima caminhões a mais pelo maior', () => {
  // 50t de carga, 20+10 disponíveis: faltam 20t = 1 caminhão do maior tamanho.
  const r = service.calcularCaminhoes(50000, [
    { motorista_id: 'm1', capacidade_kg: 20000 },
    { motorista_id: 'm2', capacidade_kg: 10000 },
  ]);
  assert.equal(r.suficiente, false);
  assert.equal(r.caminhoes_necessarios, 3);
  assert.equal(r.capacidade_selecionada_kg, 30000);
  assert.equal(r.estimativa_sem_capacidade, false);
});

test('calcularCaminhoes: sem capacidade conhecida devolve null + flag (desconhecida nunca soma)', () => {
  const r = service.calcularCaminhoes(10000, [
    { motorista_id: 'm1', capacidade_kg: null },
    { motorista_id: 'm2', capacidade_kg: 0 },
  ]);
  assert.equal(r.caminhoes_necessarios, null);
  assert.equal(r.suficiente, false);
  assert.equal(r.estimativa_sem_capacidade, true);
  assert.equal(r.capacidade_disponivel_kg, 0);
  assert.ok(r.candidatos.every((c) => c.selecionado_no_calculo === false));
});

test('calcularCaminhoes: peso inválido é 422 tipado', () => {
  assert.throws(() => service.calcularCaminhoes(0, []),
    (e) => e instanceof FreightCallError && e.status === 422 && e.code === 'peso_total_invalido');
});

// ---------------------------------------------------------------------------
// Preview / candidatos
// ---------------------------------------------------------------------------

test('preview: aprovado e ativo sem toggle entra; em viagem sai por padrão; somente_disponiveis é ignorado', async () => {
  const supabase = makeSupabase({
    ...seedMotoristas([
      { id: 'm1', disponivel: true, capacidade: 20000 },
      { id: 'm2', disponivel: true, capacidade: 10000 },
      { id: 'm3', disponivel: false, capacidade: 30000 },
      { id: 'm4', disponivel: true, capacidade: 30000 },
    ]),
    fretes: [{ id: 'f1', empresa_id: EMPRESA, motorista_id: 'm4', status: 'ativo' }],
  });
  // m3 nunca ligou o toggle: mesmo assim é candidato (nasce ativado) e a
  // carreta dele (30 t) cobre o peso sozinha. m4 sai por estar em viagem.
  const padrao = await service.preview(supabase, { empresaId: EMPRESA, pesoTotalKg: 25000 });
  assert.deepEqual(padrao.candidatos.map((c) => c.motorista_id), ['m3', 'm1', 'm2']);
  assert.equal(padrao.caminhoes_necessarios, 1);
  assert.equal(padrao.suficiente, true);
  assert.equal(padrao.candidatos[0].disponivel, true);
  assert.equal(padrao.candidatos[0].ativado, true);

  // Compatibilidade: somente_disponiveis=true (painel/app antigos) não
  // exclui mais ninguém; só incluir_em_viagem muda o conjunto.
  const todos = await service.preview(supabase, {
    empresaId: EMPRESA, pesoTotalKg: 25000, somenteDisponiveis: true, incluirEmViagem: true,
  });
  assert.equal(todos.candidatos.length, 4);
  assert.equal(todos.candidatos.find((c) => c.motorista_id === 'm4').em_viagem, true);
  assert.equal(todos.candidatos.find((c) => c.motorista_id === 'm3').disponivel, true);
});

test('preview: capacidade do cadastro da carreta é usada, não a declarada no app; placa vem do ativo', async () => {
  const supabase = makeSupabase({
    ...seedMotoristas([{ id: 'm1', disponivel: false, capacidade_declarada: 5000, placa: 'AAA1A11' }]),
    driver_vehicle_assignments: [{
      driver_id: 'm1', asset_id: 'a1', composition_id: null,
      empresa_id: EMPRESA, assignment_status: 'active', valid_until: null,
    }],
    fleet_assets: [{ id: 'a1', empresa_id: EMPRESA, status: 'active', plate: 'BBB2B22', useful_capacity_kg: 27000, metadata: {} }],
  });
  const r = await service.preview(supabase, { empresaId: EMPRESA, pesoTotalKg: 20000 });
  assert.equal(r.candidatos[0].capacidade_kg, 27000);
  assert.equal(r.candidatos[0].placa, 'BBB2B22');
  assert.equal(r.caminhoes_necessarios, 1);
});

test('schema pré-migration 129 responde 503 freight_call_schema_missing', async () => {
  const supabase = makeSupabase({}, {
    tableErrors: { motoristas: { code: '42703', message: 'column motoristas.disponivel_para_fretes does not exist' } },
  });
  await assert.rejects(
    service.preview(supabase, { empresaId: EMPRESA, pesoTotalKg: 1000 }),
    (e) => e instanceof FreightCallError && e.status === 503 && e.code === 'freight_call_schema_missing',
  );
});

// ---------------------------------------------------------------------------
// Criar chamada
// ---------------------------------------------------------------------------

test('criarChamada: grava chamada+ofertas, calcula vagas e notifica cada motorista com dedupe', async () => {
  limparRegistros();
  const supabase = makeSupabase(seedMotoristas([
    { id: 'm1', disponivel: true, capacidade: 20000 },
    { id: 'm2', disponivel: true, capacidade: 10000 },
    { id: 'm3', disponivel: true, capacidade: 10000 },
    { id: 'm4', disponivel: false, capacidade: 5000 },
  ]));
  const chamada = await service.criarChamada(supabase, {
    empresaId: EMPRESA, user: GESTOR, origem: 'Fazenda Boa Vista', destino: 'Porto Seco',
    cargaDescricao: 'Soja a granel', pesoTotalKg: 25000, valorPorCaminhao: 4500,
    clientRequestId: '11111111-1111-4111-8111-111111111111',
  });
  assert.equal(chamada.status, 'aberta');
  assert.equal(chamada.caminhoes_necessarios, 2);
  assert.equal(chamada.confirmados, 0);
  assert.equal(chamada.ofertas.length, 4); // todos aprovados/ativos, inclusive m4 sem toggle
  // Compatibilidade: sem pontos/equipamento, campos novos vêm vazios/nulos.
  assert.deepEqual(chamada.pontos_coleta, []);
  assert.equal(chamada.equipamento, null);
  assert.equal(chamada.peso_atribuido_kg, null);
  // Coleta única também tem prévia de divisão: 25 t = 20 t (m1) + 5 t (m2).
  assert.deepEqual(
    chamada.distribuicao_sugerida.map((d) => [d.motorista_id, d.peso_atribuido_kg]),
    [['m1', 20000], ['m2', 5000]],
  );
  assert.equal(chamada.peso_nao_distribuido_kg, 0);
  assert.ok(chamada.ofertas.every((o) => o.equipamento === null && Array.isArray(o.fracoes) && o.fracoes.length === 0));
  assert.equal(notificacoesUsuario.length, 4);
  assert.ok(notificacoesUsuario.every((n) => n.dados.tipo === 'freight_call_offer'
    && n.dados.dedupe_key === `freight_call_offer:${n.dados.entidade_id}`));
  assert.ok(sinaisRealtime.some((s) => s.type === 'freight_call.created'));

  // Replay idempotente: mesma chamada, sem novas ofertas/notificações.
  const replay = await service.criarChamada(supabase, {
    empresaId: EMPRESA, user: GESTOR, origem: 'Fazenda Boa Vista', destino: 'Porto Seco',
    pesoTotalKg: 25000, valorPorCaminhao: 4500,
    clientRequestId: '11111111-1111-4111-8111-111111111111',
  });
  assert.equal(replay.id, chamada.id);
  assert.equal(replay.replay, true);
  assert.equal(notificacoesUsuario.length, 4);
  assert.equal(supabase._db.freight_calls.length, 1);
});

test('criarChamada: sem capacidade conhecida abre com 1 vaga + flag de estimativa', async () => {
  limparRegistros();
  const supabase = makeSupabase(seedMotoristas([{ id: 'm1', disponivel: true, capacidade: null }]));
  const chamada = await service.criarChamada(supabase, {
    empresaId: EMPRESA, user: GESTOR, origem: 'Origem X', destino: 'Destino Y', pesoTotalKg: 10000,
  });
  assert.equal(chamada.caminhoes_necessarios, 1);
  assert.equal(chamada.estimativa_sem_capacidade, true);
  assert.equal(chamada.suficiente, false);
});

test('criarChamada: sem motorista aprovado e ativo é 422 claro, sem gravar chamada', async () => {
  const supabase = makeSupabase(seedMotoristas([
    { id: 'm1', disponivel: false, capacidade: 20000, status_cadastro: 'pendente' },
    { id: 'm2', disponivel: false, capacidade: 20000, usuario_status: 'inativo' },
  ]));
  await assert.rejects(
    service.criarChamada(supabase, {
      empresaId: EMPRESA, user: GESTOR, origem: 'Origem X', destino: 'Destino Y', pesoTotalKg: 10000,
    }),
    (e) => e.status === 422 && e.code === 'sem_motoristas_disponiveis'
      && /aprovado e ativo/.test(e.message)
      && !/se declararem|no aplicativo/.test(e.message),
  );
  assert.equal(supabase._db.freight_calls.length, 0);
});

// ---------------------------------------------------------------------------
// Aceite / recusa
// ---------------------------------------------------------------------------

async function chamadaAberta({ peso = 25000, motoristas } = {}) {
  limparRegistros();
  const supabase = makeSupabase(seedMotoristas(motoristas || [
    { id: 'm1', disponivel: true, capacidade: 20000 },
    { id: 'm2', disponivel: true, capacidade: 10000 },
    { id: 'm3', disponivel: true, capacidade: 10000 },
  ]));
  const chamada = await service.criarChamada(supabase, {
    empresaId: EMPRESA, user: GESTOR, origem: 'Fazenda Boa Vista', destino: 'Porto Seco',
    pesoTotalKg: peso, valorPorCaminhao: 4500,
  });
  return { supabase, chamada };
}

test('aceitarOferta: preenche as vagas, materializa frete determinístico e restantes perdem', async () => {
  const { supabase, chamada } = await chamadaAberta({ peso: 15000 }); // 1 vaga (maior cobre)
  assert.equal(chamada.caminhoes_necessarios, 1);
  const ofertaM2 = chamada.ofertas.find((o) => o.motorista_id === 'm2');

  const aceite = await service.aceitarOferta(supabase, {
    empresaId: EMPRESA, offerId: ofertaM2.id, motoristaId: 'm2', user: { uid: 'm2', role: 'motorista' },
  });
  assert.equal(aceite.chamada_status, 'preenchida');
  assert.equal(aceite.confirmados, 1);
  assert.equal(aceite.frete_id, service.deterministicUuid(`freight-call-offer:${ofertaM2.id}`));
  assert.equal(fretesCriados.length, 1);
  assert.equal(fretesCriados[0].user.role, 'admin'); // empresa lança; motorista só aceita
  assert.equal(fretesCriados[0].body.valor_frete, 4500);
  assert.equal(fretesCriados[0].body.toneladas, 10);
  const porMotorista = Object.fromEntries(supabase._db.freight_call_offers.map((o) => [o.motorista_id, o.status]));
  assert.deepEqual(porMotorista, { m1: 'perdida', m2: 'aceita', m3: 'perdida' });
  // Gestor avisado (freight.create), autor do aceite excluído.
  assert.equal(notificacoesEmpresa.length, 1);
  assert.equal(notificacoesEmpresa[0].dados.tipo, 'freight_call_aceita');
  assert.equal(notificacoesEmpresa[0].opcoes.permissao, 'freight.create');
  assert.equal(notificacoesEmpresa[0].opcoes.excluir_usuario_id, 'm2');

  // Quem perdeu não aceita depois.
  const ofertaM1 = chamada.ofertas.find((o) => o.motorista_id === 'm1');
  await assert.rejects(
    service.aceitarOferta(supabase, { empresaId: EMPRESA, offerId: ofertaM1.id, motoristaId: 'm1', user: { uid: 'm1' } }),
    (e) => e.status === 409,
  );
});

test('aceitarOferta: chamada de 2 vagas fica aberta no primeiro aceite e fecha no segundo', async () => {
  const { supabase, chamada } = await chamadaAberta({ peso: 25000 });
  assert.equal(chamada.caminhoes_necessarios, 2);
  const [o1, o2] = chamada.ofertas;
  const a1 = await service.aceitarOferta(supabase, {
    empresaId: EMPRESA, offerId: o1.id, motoristaId: o1.motorista_id, user: { uid: o1.motorista_id },
  });
  assert.equal(a1.chamada_status, 'aberta');
  assert.equal(a1.confirmados, 1);
  const a2 = await service.aceitarOferta(supabase, {
    empresaId: EMPRESA, offerId: o2.id, motoristaId: o2.motorista_id, user: { uid: o2.motorista_id },
  });
  assert.equal(a2.chamada_status, 'preenchida');
  assert.equal(a2.confirmados, 2);
  assert.equal(fretesCriados.length, 2);
});

test('aceitarOferta: oferta de outro motorista é 403; materialização falha mantém vaga e retry conclui', async () => {
  const { supabase, chamada } = await chamadaAberta({ peso: 15000 });
  const oferta = chamada.ofertas[0];
  await assert.rejects(
    service.aceitarOferta(supabase, { empresaId: EMPRESA, offerId: oferta.id, motoristaId: 'm3', user: { uid: 'm3' } }),
    (e) => e.status === 403 && e.code === 'oferta_de_outro_motorista',
  );

  falharMaterializacao = true;
  await assert.rejects(
    service.aceitarOferta(supabase, {
      empresaId: EMPRESA, offerId: oferta.id, motoristaId: oferta.motorista_id, user: { uid: oferta.motorista_id },
    }),
    (e) => e.code === 'freight_call_materialization_failed' && e.details.oferta_aceita === true && e.details.retryable === true,
  );
  assert.equal(supabase._db.freight_call_offers.find((o) => o.id === oferta.id).status, 'aceita');

  falharMaterializacao = false;
  const retry = await service.aceitarOferta(supabase, {
    empresaId: EMPRESA, offerId: oferta.id, motoristaId: oferta.motorista_id, user: { uid: oferta.motorista_id },
  });
  assert.equal(retry.frete_id, service.deterministicUuid(`freight-call-offer:${oferta.id}`));
  assert.equal(retry.confirmados, 1);
});

test('recusarOferta: grava motivo, é idempotente e bloqueia aceite posterior', async () => {
  const { supabase, chamada } = await chamadaAberta();
  const oferta = chamada.ofertas[0];
  const recusa = await service.recusarOferta(supabase, {
    empresaId: EMPRESA, offerId: oferta.id, motoristaId: oferta.motorista_id, reason: 'Estou em manutenção',
  });
  assert.equal(recusa.oferta.status, 'recusada');
  assert.equal(recusa.oferta.decline_reason, 'Estou em manutenção');
  const replay = await service.recusarOferta(supabase, {
    empresaId: EMPRESA, offerId: oferta.id, motoristaId: oferta.motorista_id,
  });
  assert.equal(replay.oferta.status, 'recusada');
  await assert.rejects(
    service.aceitarOferta(supabase, {
      empresaId: EMPRESA, offerId: oferta.id, motoristaId: oferta.motorista_id, user: { uid: oferta.motorista_id },
    }),
    (e) => e.status === 409 && e.code === 'oferta_nao_pendente',
  );
});

test('recusa da única oferta encerra sem_motoristas (nunca Aberta nem Cancelada)', async () => {
  const { supabase, chamada } = await chamadaAberta({
    peso: 15000, motoristas: [{ id: 'm1', nome: 'Jordão Teste', disponivel: true, capacidade: 20000 }],
  });
  assert.equal(chamada.ofertas.length, 1);
  const oferta = chamada.ofertas[0];
  const recusa = await service.recusarOferta(supabase, {
    empresaId: EMPRESA, offerId: oferta.id, motoristaId: 'm1',
  });
  assert.equal(recusa.chamada_status, 'sem_motoristas');
  assert.equal(recusa.recusadas, 1);
  assert.equal(recusa.pendentes, 0);
  const itens = await service.listarChamadas(supabase, { empresaId: EMPRESA });
  assert.equal(itens[0].status, 'sem_motoristas');
  assert.equal(itens[0].status_efetivo, 'sem_motoristas');
  assert.equal(itens[0].encerrada_sem_motoristas, true);
  assert.equal(itens[0].recusadas, 1);
  assert.equal(itens[0].pendentes, 0);
  assert.equal(itens[0].confirmados, 0);
  assert.equal(itens[0].ofertas[0].status, 'recusada');
  assert.equal(itens[0].ofertas[0].motorista_nome, 'Jordão Teste');
  await assert.rejects(
    service.cancelarChamada(supabase, { empresaId: EMPRESA, callId: chamada.id, user: GESTOR }),
    (e) => e.status === 409 && /sem motoristas/.test(e.message),
  );
});

test('recusa com pendentes restantes segue Aberta mostrando quem recusou', async () => {
  const { supabase, chamada } = await chamadaAberta({ peso: 15000 }); // 1 vaga, 3 ofertas
  const oferta = chamada.ofertas[0];
  const recusa = await service.recusarOferta(supabase, {
    empresaId: EMPRESA, offerId: oferta.id, motoristaId: oferta.motorista_id,
  });
  assert.equal(recusa.chamada_status, 'aberta');
  assert.equal(recusa.recusadas, 1);
  assert.equal(recusa.pendentes, 2);
  const itens = await service.listarChamadas(supabase, { empresaId: EMPRESA });
  assert.equal(itens[0].status_efetivo, 'aberta');
  assert.equal(itens[0].recusadas, 1);
  assert.equal(itens[0].pendentes, 2);
  const recusada = itens[0].ofertas.find((o) => o.status === 'recusada');
  assert.equal(recusada.motorista_nome, `Motorista ${oferta.motorista_id}`);
});

test('listagem deriva sem_motoristas de chamada legada aberta e não confunde cancelada', async () => {
  const base = {
    empresa_id: EMPRESA, origem: 'Lem', destino: 'Barr', peso_total_kg: 10000,
    caminhoes_necessarios: 1, expires_at: new Date(Date.now() + 3600000).toISOString(),
    created_by: 'gestor-1', created_at: new Date().toISOString(),
  };
  const supabase = makeSupabase({
    ...seedMotoristas([{ id: 'm1', nome: 'Quem Recusou', disponivel: true, capacidade: 20000 }]),
    freight_calls: [
      { ...base, id: 'c-legada', status: 'aberta' },
      { ...base, id: 'c-cancelada', status: 'cancelada' },
    ],
    freight_call_offers: [
      { id: 'o1', empresa_id: EMPRESA, call_id: 'c-legada', motorista_id: 'm1', status: 'recusada', created_at: new Date().toISOString() },
      { id: 'o2', empresa_id: EMPRESA, call_id: 'c-cancelada', motorista_id: 'm1', status: 'recusada', created_at: new Date().toISOString() },
    ],
  });
  const itens = await service.listarChamadas(supabase, { empresaId: EMPRESA });
  const legada = itens.find((i) => i.id === 'c-legada');
  assert.equal(legada.status, 'aberta'); // banco pré-133 intacto
  assert.equal(legada.status_efetivo, 'sem_motoristas');
  assert.equal(legada.recusadas, 1);
  assert.equal(legada.ofertas[0].motorista_nome, 'Quem Recusou');
  const cancelada = itens.find((i) => i.id === 'c-cancelada');
  assert.equal(cancelada.status_efetivo, 'cancelada'); // operador ≠ recusa
  assert.equal(cancelada.encerrada_sem_motoristas, false);
  assert.equal(cancelada.recusadas, 1); // recusa anterior segue visível
});

// ---------------------------------------------------------------------------
// Expiração preguiçosa, listagens, cancelamento, disponibilidade
// ---------------------------------------------------------------------------

test('expiração preguiçosa: listarChamadas expira chamada vencida e ofertas pendentes', async () => {
  const supabase = makeSupabase({
    ...seedMotoristas([{ id: 'm1', disponivel: true, capacidade: 20000 }]),
    freight_calls: [{
      id: 'c1', empresa_id: EMPRESA, origem: 'A', destino: 'B', peso_total_kg: 10000,
      valor_por_caminhao: 1000, caminhoes_necessarios: 1, status: 'aberta',
      expires_at: new Date(Date.now() - 60000).toISOString(), created_by: 'gestor-1',
      created_at: new Date(Date.now() - 3600000).toISOString(),
    }],
    freight_call_offers: [{
      id: 'o1', empresa_id: EMPRESA, call_id: 'c1', motorista_id: 'm1',
      capacidade_kg: 20000, status: 'pendente', created_at: new Date().toISOString(),
    }],
  });
  const itens = await service.listarChamadas(supabase, { empresaId: EMPRESA });
  assert.equal(itens[0].status, 'expirada');
  assert.equal(itens[0].ofertas[0].status, 'expirada');
  assert.equal(itens[0].confirmados, 0);

  const minhas = await service.minhasOfertas(supabase, { empresaId: EMPRESA, motoristaId: 'm1' });
  assert.equal(minhas[0].status, 'expirada');
  assert.equal(minhas[0].chamada.status, 'expirada');
  assert.equal(minhas[0].chamada.origem, 'A');
});

test('minhasOfertas: traz dados da chamada e confirmados', async () => {
  const { supabase, chamada } = await chamadaAberta({ peso: 25000 });
  const ofertaM1 = chamada.ofertas.find((o) => o.motorista_id === 'm1');
  await service.aceitarOferta(supabase, {
    empresaId: EMPRESA, offerId: ofertaM1.id, motoristaId: 'm1', user: { uid: 'm1' },
  });
  const minhas = await service.minhasOfertas(supabase, { empresaId: EMPRESA, motoristaId: 'm2' });
  assert.equal(minhas.length, 1);
  assert.equal(minhas[0].status, 'pendente');
  assert.equal(minhas[0].chamada.confirmados, 1);
  assert.equal(minhas[0].chamada.caminhoes_necessarios, 2);
  assert.equal(minhas[0].chamada.valor_por_caminhao, null); // vinculado sem comissão não vê valor
});

test('cancelarChamada: pendentes cancelam, aceita permanece, preenchida não cancela', async () => {
  const { supabase, chamada } = await chamadaAberta({ peso: 25000 });
  const ofertaM1 = chamada.ofertas.find((o) => o.motorista_id === 'm1');
  await service.aceitarOferta(supabase, {
    empresaId: EMPRESA, offerId: ofertaM1.id, motoristaId: 'm1', user: { uid: 'm1' },
  });
  limparRegistros();
  const cancelada = await service.cancelarChamada(supabase, {
    empresaId: EMPRESA, callId: chamada.id, user: GESTOR,
  });
  assert.equal(cancelada.status, 'cancelada');
  assert.equal(cancelada.confirmados, 1);
  const porMotorista = Object.fromEntries(cancelada.ofertas.map((o) => [o.motorista_id, o.status]));
  assert.deepEqual(porMotorista, { m1: 'aceita', m2: 'cancelada', m3: 'cancelada' });
  assert.equal(notificacoesUsuario.filter((n) => n.dados.tipo === 'freight_call_cancelada').length, 2);

  const outra = await chamadaAberta({ peso: 15000 });
  const oferta = outra.chamada.ofertas[0];
  await service.aceitarOferta(outra.supabase, {
    empresaId: EMPRESA, offerId: oferta.id, motoristaId: oferta.motorista_id, user: { uid: oferta.motorista_id },
  });
  await assert.rejects(
    service.cancelarChamada(outra.supabase, { empresaId: EMPRESA, callId: outra.chamada.id, user: GESTOR }),
    (e) => e.status === 409 && e.code === 'chamada_nao_cancelavel',
  );
});

test('disponibilidade (compatibilidade): aprovado já nasce ativado; PUT do app antigo não desliga nem grava capacidade/tipo', async () => {
  const supabase = makeSupabase(seedMotoristas([{
    id: 'm1', disponivel: false, capacidade: 27000, tipo_carreta: 'Graneleiro',
    capacidade_declarada: 5000, tipo_carreta_declarado: 'Baú',
  }]));
  // GET devolve o estado real: ativado sem toggle, toneladas/tipo do
  // cadastro da carreta vinculada (não os declarados no app).
  assert.deepEqual(await service.obterDisponibilidade(supabase, { empresaId: EMPRESA, motoristaId: 'm1' }),
    { disponivel: true, ativado: true, capacidade_carga_kg: 27000, tipo_carreta: 'Graneleiro', desde: null, status: 'disponivel', ate: null, horario_inicio_min: null, horario_fim_min: null, pausa_automatica_descanso: true, pode_receber_chamada: true, motivo_indisponibilidade: null, schema_139_pendente: false });

  // PUT do app antigo tentando desligar e declarar capacidade/tipo: aceito
  // sem erro, nada é gravado e a resposta continua mostrando o estado real.
  const putAntigo = await service.atualizarDisponibilidade(supabase, {
    empresaId: EMPRESA, motoristaId: 'm1', disponivel: false,
    capacidadeCargaKg: 99999, tipoCarreta: 'Tanque',
  });
  assert.deepEqual(putAntigo,
    { disponivel: true, ativado: true, capacidade_carga_kg: 27000, tipo_carreta: 'Graneleiro', desde: null, status: 'disponivel', ate: null, horario_inicio_min: null, horario_fim_min: null, pausa_automatica_descanso: true, pode_receber_chamada: true, motivo_indisponibilidade: null, schema_139_pendente: false });
  const linha = supabase._db.motoristas.find((m) => m.id === 'm1');
  assert.equal(linha.disponivel_para_fretes, false); // intacto: ninguém depende dele
  assert.equal(linha.capacidade_carga_kg, 5000);
  assert.equal(linha.tipo_carreta, 'Baú');

  // App novo pode nem enviar disponivel.
  const putNovo = await service.atualizarDisponibilidade(supabase, {
    empresaId: EMPRESA, motoristaId: 'm1',
  });
  assert.equal(putNovo.disponivel, true);
  assert.equal(putNovo.ativado, true);

  await assert.rejects(
    service.atualizarDisponibilidade(supabase, {
      empresaId: EMPRESA, motoristaId: 'm1', disponivel: true, capacidadeCargaKg: -5,
    }),
    (e) => e.status === 422 && e.code === 'capacidade_invalida' && /carreta/.test(e.message),
  );
  await assert.rejects(
    service.obterDisponibilidade(supabase, { empresaId: EMPRESA, motoristaId: 'desconhecido' }),
    (e) => e.status === 404 && e.code === 'motorista_nao_encontrado',
  );

  // Sem aprovação não há ativação.
  const pendente = makeSupabase(seedMotoristas([
    { id: 'm2', disponivel: true, capacidade: 20000, status_cadastro: 'pendente' },
  ]));
  const estadoPendente = await service.obterDisponibilidade(pendente, { empresaId: EMPRESA, motoristaId: 'm2' });
  assert.equal(estadoPendente.disponivel, false);
  assert.equal(estadoPendente.ativado, false);
});

// ---------------------------------------------------------------------------
// Fracionamento + multi-coleta + equipamento/carreta
// ---------------------------------------------------------------------------

test('pontos de coleta: peso total é a soma; divergência com peso_total_kg é 422', async () => {
  const pontos = [
    { nome: 'Fazenda Boa Vista', endereco: 'Estrada vicinal km 12', peso_kg: 30000 },
    { nome: 'Fazenda Santa Rita', peso_kg: 10000.5 },
  ];
  const resolvido = service.normalizarPontosColeta(pontos, undefined);
  assert.equal(resolvido.pesoTotalKg, 40000.5);
  assert.equal(resolvido.pontos[1].endereco, null);
  // Peso informado batendo com a soma é aceito.
  assert.equal(service.normalizarPontosColeta(pontos, 40000.5).pesoTotalKg, 40000.5);
  assert.throws(
    () => service.normalizarPontosColeta(pontos, 39000),
    (e) => e.status === 422 && e.code === 'pontos_coleta_divergem_peso_total'
      && e.details.soma_pontos_kg === 40000.5,
  );
  assert.throws(
    () => service.normalizarPontosColeta([{ nome: 'Fazenda X', peso_kg: 0 }], undefined),
    (e) => e.status === 422 && e.code === 'pontos_coleta_invalidos',
  );
  assert.throws(
    () => service.normalizarPontosColeta(null, undefined),
    (e) => e.status === 422 && e.code === 'peso_total_invalido',
  );

  // Preview sem peso_total_kg: soma dos pontos manda no cálculo.
  const supabase = makeSupabase(seedMotoristas([
    { id: 'm1', disponivel: true, capacidade: 25000 },
    { id: 'm2', disponivel: true, capacidade: 25000 },
  ]));
  const r = await service.preview(supabase, { empresaId: EMPRESA, pontosColeta: pontos });
  assert.equal(r.peso_total_kg, 40000.5);
  assert.equal(r.caminhoes_necessarios, 2);
  assert.equal(r.pontos_coleta.length, 2);
});

test('distribuição sugerida fraciona um ponto entre dois caminhões', async () => {
  const supabase = makeSupabase(seedMotoristas([
    { id: 'm1', nome: 'Ana', disponivel: true, capacidade: 20000 },
    { id: 'm2', nome: 'Bruno', disponivel: true, capacidade: 20000 },
    { id: 'm3', nome: 'Caio', disponivel: true, capacidade: 10000 },
  ]));
  const r = await service.preview(supabase, {
    empresaId: EMPRESA,
    pontosColeta: [
      { nome: 'Fazenda Boa Vista', endereco: 'Estrada vicinal km 12', peso_kg: 30000 },
      { nome: 'Fazenda Santa Rita', peso_kg: 10000 },
    ],
  });
  assert.equal(r.caminhoes_necessarios, 2);
  assert.equal(r.peso_nao_distribuido_kg, 0);
  assert.deepEqual(r.distribuicao_sugerida, [
    {
      motorista_id: 'm1', nome: 'Ana', capacidade_kg: 20000, peso_atribuido_kg: 20000,
      fracoes: [{ ponto_nome: 'Fazenda Boa Vista', endereco: 'Estrada vicinal km 12', peso_kg: 20000, sequencia: 1 }],
    },
    {
      motorista_id: 'm2', nome: 'Bruno', capacidade_kg: 20000, peso_atribuido_kg: 20000,
      fracoes: [
        { ponto_nome: 'Fazenda Boa Vista', endereco: 'Estrada vicinal km 12', peso_kg: 10000, sequencia: 1 },
        { ponto_nome: 'Fazenda Santa Rita', endereco: null, peso_kg: 10000, sequencia: 2 },
      ],
    },
  ]);
});

test('equipamento preferencial ordena compatíveis primeiro; exigido filtra (acento/caixa ignorados)', async () => {
  const supabase = makeSupabase(seedMotoristas([
    { id: 'm1', disponivel: true, capacidade: 30000, tipo_carreta: 'Graneleiro' },
    { id: 'm2', disponivel: true, capacidade: 10000, tipo_carreta: 'Baú' },
    { id: 'm3', disponivel: true, capacidade: 10000, tipo_carreta: null },
  ]));

  const preferencial = await service.preview(supabase, {
    empresaId: EMPRESA, pesoTotalKg: 15000, equipamento: 'bau',
  });
  // Compatível (m2) primeiro mesmo com capacidade menor; seleção o inclui.
  assert.deepEqual(preferencial.candidatos.map((c) => [c.motorista_id, c.equipamento_compativel, c.selecionado_no_calculo]),
    [['m2', true, true], ['m1', false, true], ['m3', false, false]]);
  assert.equal(preferencial.caminhoes_necessarios, 2);
  assert.equal(preferencial.exigir_equipamento, false);
  assert.deepEqual(preferencial.excluidos_equipamento, []);

  const exigido = await service.preview(supabase, {
    empresaId: EMPRESA, pesoTotalKg: 15000, equipamento: 'BAÚ', exigirEquipamento: true,
  });
  assert.deepEqual(exigido.candidatos.map((c) => c.motorista_id), ['m2']);
  assert.deepEqual(exigido.excluidos_equipamento.sort(), ['m1', 'm3']);
  assert.equal(exigido.suficiente, false);
  assert.equal(exigido.caminhoes_necessarios, 2); // 1 selecionado + 1 estimado
  assert.equal(exigido.exigir_equipamento, true);
});

test('equipamento do candidato: metadata do ativo vinculado é a fonte; tipo_carreta declarado é ignorado', async () => {
  const supabase = makeSupabase({
    ...seedMotoristas([{ id: 'm1', disponivel: false, capacidade_declarada: 5000, tipo_carreta_declarado: 'Graneleiro' }]),
    driver_vehicle_assignments: [{
      driver_id: 'm1', asset_id: 'a1', composition_id: null,
      empresa_id: EMPRESA, assignment_status: 'active', valid_until: null,
    }],
    fleet_assets: [{
      id: 'a1', empresa_id: EMPRESA, status: 'active', plate: 'BBB2B22',
      useful_capacity_kg: 27000, metadata: { carroceria: 'Sider' },
    }],
  });
  const r = await service.preview(supabase, { empresaId: EMPRESA, pesoTotalKg: 20000, equipamento: 'sider' });
  assert.equal(r.candidatos[0].equipamento, 'Sider');
  assert.equal(r.candidatos[0].equipamento_compativel, true);
});

test('criarChamada com pontos e equipamento exigido: grava pontos/equipamento, snapshot nas ofertas', async () => {
  limparRegistros();
  const supabase = makeSupabase(seedMotoristas([
    { id: 'm1', disponivel: true, capacidade: 20000, tipo_carreta: 'Graneleiro' },
    { id: 'm2', disponivel: true, capacidade: 20000, tipo_carreta: 'graneleiro' },
    { id: 'm3', disponivel: true, capacidade: 30000, tipo_carreta: 'Baú' },
  ]));
  const chamada = await service.criarChamada(supabase, {
    empresaId: EMPRESA, user: GESTOR, origem: 'Fazenda Boa Vista', destino: 'Porto Seco',
    pontosColeta: [
      { nome: 'Fazenda Boa Vista', endereco: 'Estrada vicinal km 12', peso_kg: 30000 },
      { nome: 'Fazenda Santa Rita', peso_kg: 10000 },
    ],
    equipamento: 'Graneleiro', exigirEquipamento: true, valorPorCaminhao: 4500,
  });
  assert.equal(chamada.peso_total_kg, 40000); // soma dos pontos
  assert.equal(chamada.equipamento, 'Graneleiro');
  assert.equal(chamada.exigir_equipamento, true);
  assert.equal(chamada.pontos_coleta.length, 2);
  assert.equal(chamada.caminhoes_necessarios, 2);
  // Só compatíveis receberam oferta, com snapshot do equipamento de cada um.
  assert.deepEqual(chamada.ofertas.map((o) => [o.motorista_id, o.equipamento]).sort(),
    [['m1', 'Graneleiro'], ['m2', 'graneleiro']]);
  assert.deepEqual(chamada.excluidos, ['m3']);
  assert.equal(chamada.distribuicao_sugerida.length, 2);
  assert.equal(chamada.peso_atribuido_kg, 0);
  assert.equal(chamada.peso_restante_kg, 40000);
  assert.equal(notificacoesUsuario.length, 2);
  assert.ok(notificacoesUsuario[0].dados.mensagem.includes('Coleta em 2 ponto(s)'));
  assert.ok(notificacoesUsuario[0].dados.mensagem.includes('Equipamento: Graneleiro'));
});

test('aceite com frações: RPC atribui, frete nasce do primeiro ponto com toneladas atribuídas', async () => {
  limparRegistros();
  const supabase = makeSupabase(seedMotoristas([
    { id: 'm1', disponivel: true, capacidade: 20000, tipo_carreta: 'Graneleiro' },
    { id: 'm2', disponivel: true, capacidade: 20000, tipo_carreta: 'Graneleiro' },
    { id: 'm3', disponivel: true, capacidade: 10000, tipo_carreta: 'Graneleiro' },
  ]));
  const chamada = await service.criarChamada(supabase, {
    empresaId: EMPRESA, user: GESTOR, origem: 'Fazenda Boa Vista', destino: 'Porto Seco',
    pontosColeta: [
      { nome: 'Fazenda Boa Vista', endereco: 'Estrada vicinal km 12', peso_kg: 30000 },
      { nome: 'Fazenda Santa Rita', peso_kg: 10000 },
    ],
    equipamento: 'Graneleiro', exigirEquipamento: true, valorPorCaminhao: 4500,
  });
  assert.equal(chamada.caminhoes_necessarios, 2);
  const ofertaM1 = chamada.ofertas.find((o) => o.motorista_id === 'm1');
  const ofertaM2 = chamada.ofertas.find((o) => o.motorista_id === 'm2');

  const aceite1 = await service.aceitarOferta(supabase, {
    empresaId: EMPRESA, offerId: ofertaM1.id, motoristaId: 'm1', user: { uid: 'm1' },
  });
  assert.deepEqual(aceite1.fracoes, [
    { ponto_nome: 'Fazenda Boa Vista', endereco: 'Estrada vicinal km 12', peso_kg: 20000, sequencia: 1 },
  ]);
  assert.equal(aceite1.peso_atribuido_kg, 20000);
  assert.equal(fretesCriados[0].body.origem, 'Fazenda Boa Vista (Estrada vicinal km 12)');
  assert.equal(fretesCriados[0].body.toneladas, 20);

  const aceite2 = await service.aceitarOferta(supabase, {
    empresaId: EMPRESA, offerId: ofertaM2.id, motoristaId: 'm2', user: { uid: 'm2' },
  });
  // Ponto 1 fracionado entre os dois caminhões; ponto 2 inteiro no segundo.
  assert.deepEqual(aceite2.fracoes, [
    { ponto_nome: 'Fazenda Boa Vista', endereco: 'Estrada vicinal km 12', peso_kg: 10000, sequencia: 1 },
    { ponto_nome: 'Fazenda Santa Rita', endereco: null, peso_kg: 10000, sequencia: 2 },
  ]);
  assert.equal(aceite2.chamada_status, 'preenchida');
  assert.equal(fretesCriados[1].body.toneladas, 20);

  // Consolidação na chamada-mãe + frações visíveis dos dois lados.
  const [listada] = await service.listarChamadas(supabase, { empresaId: EMPRESA });
  assert.equal(listada.peso_atribuido_kg, 40000);
  assert.equal(listada.peso_restante_kg, 0);
  assert.equal(listada.equipamento, 'Graneleiro');
  assert.equal(listada.ofertas.find((o) => o.motorista_id === 'm2').fracoes.length, 2);

  const minhas = await service.minhasOfertas(supabase, { empresaId: EMPRESA, motoristaId: 'm2' });
  assert.equal(minhas[0].fracoes.length, 2);
  assert.equal(minhas[0].equipamento, 'Graneleiro');
  assert.equal(minhas[0].chamada.pontos_coleta.length, 2);
  assert.equal(minhas[0].chamada.equipamento, 'Graneleiro');

  // Replay do aceite devolve as frações existentes, sem realocar nem duplicar frete.
  const replay = await service.aceitarOferta(supabase, {
    empresaId: EMPRESA, offerId: ofertaM2.id, motoristaId: 'm2', user: { uid: 'm2' },
  });
  assert.deepEqual(replay.fracoes, aceite2.fracoes);
  assert.equal(fretesCriados.length, 2);
});

test('aceite com capacidade desconhecida: um ponto inteiro; restante visível na chamada-mãe', async () => {
  limparRegistros();
  const supabase = makeSupabase(seedMotoristas([
    { id: 'm1', disponivel: true, capacidade: null },
    { id: 'm2', disponivel: true, capacidade: 10000 },
    { id: 'm3', disponivel: true, capacidade: 10000 },
  ]));
  const chamada = await service.criarChamada(supabase, {
    empresaId: EMPRESA, user: GESTOR, origem: 'Fazenda A', destino: 'Porto Seco',
    pontosColeta: [
      { nome: 'Fazenda A', peso_kg: 8000 },
      { nome: 'Fazenda B', peso_kg: 12000 },
    ],
  });
  assert.equal(chamada.caminhoes_necessarios, 2);
  const ofertaM1 = chamada.ofertas.find((o) => o.motorista_id === 'm1');
  const ofertaM2 = chamada.ofertas.find((o) => o.motorista_id === 'm2');

  // Sem capacidade conhecida e sem ser a última vaga: primeiro ponto inteiro.
  const aceite1 = await service.aceitarOferta(supabase, {
    empresaId: EMPRESA, offerId: ofertaM1.id, motoristaId: 'm1', user: { uid: 'm1' },
  });
  assert.deepEqual(aceite1.fracoes, [
    { ponto_nome: 'Fazenda A', endereco: null, peso_kg: 8000, sequencia: 1 },
  ]);
  assert.equal(fretesCriados[0].body.origem, 'Fazenda A');
  assert.equal(fretesCriados[0].body.toneladas, 8);

  // Última vaga com capacidade conhecida menor que o restante: não estoura a
  // capacidade; os 2.000 kg restantes ficam visíveis para nova chamada.
  const aceite2 = await service.aceitarOferta(supabase, {
    empresaId: EMPRESA, offerId: ofertaM2.id, motoristaId: 'm2', user: { uid: 'm2' },
  });
  assert.deepEqual(aceite2.fracoes, [
    { ponto_nome: 'Fazenda B', endereco: null, peso_kg: 10000, sequencia: 2 },
  ]);
  const [listada] = await service.listarChamadas(supabase, { empresaId: EMPRESA });
  assert.equal(listada.status, 'preenchida');
  assert.equal(listada.peso_atribuido_kg, 18000);
  assert.equal(listada.peso_restante_kg, 2000);
});

test('disponibilidade (compatibilidade): sem cadastro na carreta, capacidade/tipo são desconhecidos (declarado não entra)', async () => {
  const supabase = makeSupabase(seedMotoristas([{
    id: 'm1', disponivel: false,
    capacidade_declarada: 30000, tipo_carreta_declarado: 'Graneleiro',
  }]));
  assert.deepEqual(await service.obterDisponibilidade(supabase, { empresaId: EMPRESA, motoristaId: 'm1' }),
    { disponivel: true, ativado: true, capacidade_carga_kg: null, tipo_carreta: null, desde: null, status: 'disponivel', ate: null, horario_inicio_min: null, horario_fim_min: null, pausa_automatica_descanso: true, pode_receber_chamada: true, motivo_indisponibilidade: null, schema_139_pendente: false });

  // Declarar pelo app antigo não cria capacidade/tipo para a chamada.
  const put = await service.atualizarDisponibilidade(supabase, {
    empresaId: EMPRESA, motoristaId: 'm1', disponivel: true,
    capacidadeCargaKg: 30000, tipoCarreta: 'Graneleiro',
  });
  assert.equal(put.capacidade_carga_kg, null);
  assert.equal(put.tipo_carreta, null);
});

// ---------------------------------------------------------------------------
// Motoristas ativados por padrão + capacidade/tipo só do cadastro da carreta
// (pedido do Jordão, 2026-12-19)
// ---------------------------------------------------------------------------

test('aprovado e ativo sem toggle é candidato, recebe a chamada e aceita (fluxo Uber)', async () => {
  limparRegistros();
  const supabase = makeSupabase(seedMotoristas([
    { id: 'm1', nome: 'Sem Toggle', disponivel: false, capacidade: 20000 },
  ]));
  const preview = await service.preview(supabase, {
    empresaId: EMPRESA, pesoTotalKg: 10000, somenteDisponiveis: true,
  });
  assert.deepEqual(preview.candidatos.map((c) => c.motorista_id), ['m1']);
  assert.equal(preview.candidatos[0].ativado, true);

  const chamada = await service.criarChamada(supabase, {
    empresaId: EMPRESA, user: GESTOR, origem: 'Fazenda Boa Vista', destino: 'Porto Seco',
    pesoTotalKg: 10000, valorPorCaminhao: 4500, somenteDisponiveis: true,
  });
  assert.equal(chamada.ofertas.length, 1);
  assert.equal(chamada.ofertas[0].motorista_id, 'm1');
  assert.equal(notificacoesUsuario.length, 1);
  assert.equal(notificacoesUsuario[0].usuarioId, 'm1');

  const aceite = await service.aceitarOferta(supabase, {
    empresaId: EMPRESA, offerId: chamada.ofertas[0].id, motoristaId: 'm1', user: { uid: 'm1' },
  });
  assert.equal(aceite.chamada_status, 'preenchida');
  // Frente F: peso atribuído = min(capacidade 20 t, peso total 10 t) —
  // capacidade maior que a carga não é o peso dela.
  assert.equal(fretesCriados[0].body.toneladas, 10);
});

test('aceite valor fixo sem capacidade conhecida: materializa com o peso total (35 t, Frente F)', async () => {
  limparRegistros();
  const supabase = makeSupabase(seedMotoristas([
    { id: 'm1', disponivel: true, capacidade: null },
  ]));
  const chamada = await service.criarChamada(supabase, {
    empresaId: EMPRESA, user: GESTOR, origem: 'Luís Eduardo Magalhães', destino: 'Barreiras',
    pesoTotalKg: 35000, valorPorCaminhao: 5000,
  });
  assert.equal(chamada.caminhoes_necessarios, 1);
  const aceite = await service.aceitarOferta(supabase, {
    empresaId: EMPRESA, offerId: chamada.ofertas[0].id, motoristaId: 'm1', user: { uid: 'm1' },
  });
  assert.equal(aceite.chamada_status, 'preenchida');
  assert.equal(fretesCriados[0].body.modalidade_calculo, 'valor_fixo');
  assert.equal(fretesCriados[0].body.toneladas, 35);
});

test('aceite valor fixo com capacidade menor que o peso: materializa min(capacidade, total) (Frente F)', async () => {
  limparRegistros();
  const supabase = makeSupabase(seedMotoristas([
    { id: 'm1', disponivel: true, capacidade: 20000 },
    { id: 'm2', disponivel: true, capacidade: 20000 },
  ]));
  const chamada = await service.criarChamada(supabase, {
    empresaId: EMPRESA, user: GESTOR, origem: 'Fazenda Boa Vista', destino: 'Porto Seco',
    pesoTotalKg: 35000, valorPorCaminhao: 5000,
  });
  await service.aceitarOferta(supabase, {
    empresaId: EMPRESA, offerId: chamada.ofertas[0].id, motoristaId: chamada.ofertas[0].motorista_id,
    user: { uid: chamada.ofertas[0].motorista_id },
  });
  assert.equal(fretesCriados[0].body.toneladas, 20);
});

test('capacidade declarada no motorista NÃO é usada; sem cadastro na carreta é desconhecida e a chamada abre com 1 vaga', async () => {
  limparRegistros();
  const supabase = makeSupabase(seedMotoristas([
    { id: 'm1', disponivel: true, capacidade_declarada: 30000 },
  ]));
  const preview = await service.preview(supabase, { empresaId: EMPRESA, pesoTotalKg: 10000 });
  assert.equal(preview.candidatos[0].capacidade_kg, null);
  assert.equal(preview.caminhoes_necessarios, null);
  assert.equal(preview.estimativa_sem_capacidade, true);

  const chamada = await service.criarChamada(supabase, {
    empresaId: EMPRESA, user: GESTOR, origem: 'Origem X', destino: 'Destino Y', pesoTotalKg: 10000,
  });
  assert.equal(chamada.caminhoes_necessarios, 1);
  assert.equal(chamada.estimativa_sem_capacidade, true);
  assert.equal(chamada.ofertas[0].capacidade_kg, null);
});

test('capacidade da composição vinculada é usada quando não há ativo com capacidade', async () => {
  const supabase = makeSupabase({
    ...seedMotoristas([{ id: 'm1', disponivel: false, capacidade_declarada: 30000 }]),
    driver_vehicle_assignments: [{
      driver_id: 'm1', asset_id: null, composition_id: 'comp-1',
      empresa_id: EMPRESA, assignment_status: 'active', valid_until: null,
    }],
    vehicle_compositions: [{
      id: 'comp-1', empresa_id: EMPRESA, status: 'active',
      metadata: { capacity_kg: 18000, tipo_carreta: 'Basculante' },
    }],
  });
  const preview = await service.preview(supabase, { empresaId: EMPRESA, pesoTotalKg: 15000 });
  assert.equal(preview.candidatos[0].capacidade_kg, 18000);
  assert.equal(preview.candidatos[0].equipamento, 'Basculante');
  assert.equal(preview.caminhoes_necessarios, 1);
});

test('capacidade e tipo vêm da carreta membro da composição (cavalo+carreta)', async () => {
  const supabase = makeSupabase({
    ...seedMotoristas([{ id: 'm1', disponivel: false }]),
    driver_vehicle_assignments: [{
      driver_id: 'm1', asset_id: null, composition_id: 'comp-1',
      empresa_id: EMPRESA, assignment_status: 'active', valid_until: null,
    }],
    vehicle_compositions: [{ id: 'comp-1', empresa_id: EMPRESA, status: 'active', metadata: {} }],
    vehicle_composition_members: [
      { composition_id: 'comp-1', asset_id: 'cavalo-1', member_role: 'primary_power', valid_until: null, empresa_id: EMPRESA },
      { composition_id: 'comp-1', asset_id: 'carreta-1', member_role: 'trailer', valid_until: null, empresa_id: EMPRESA },
    ],
    fleet_assets: [
      { id: 'cavalo-1', empresa_id: EMPRESA, status: 'active', plate: 'AAA1A11', useful_capacity_kg: null, metadata: {} },
      { id: 'carreta-1', empresa_id: EMPRESA, status: 'active', plate: 'BBB2B22', useful_capacity_kg: 30000, metadata: { tipo_carreta: 'Graneleiro' } },
    ],
  });
  const preview = await service.preview(supabase, { empresaId: EMPRESA, pesoTotalKg: 25000 });
  assert.equal(preview.candidatos[0].capacidade_kg, 30000);
  assert.equal(preview.candidatos[0].equipamento, 'Graneleiro');
  assert.equal(preview.candidatos[0].placa, 'BBB2B22');
  assert.equal(preview.caminhoes_necessarios, 1);
  assert.equal(preview.suficiente, true);
});

test('capacidade cadastrada no cavalo da composição vale quando a carreta não traz (caso Pedro 50t)', async () => {
  const supabase = makeSupabase({
    ...seedMotoristas([{ id: 'm1', disponivel: false }]),
    driver_vehicle_assignments: [{
      driver_id: 'm1', asset_id: null, composition_id: 'comp-1',
      empresa_id: EMPRESA, assignment_status: 'active', valid_until: null,
    }],
    vehicle_compositions: [{ id: 'comp-1', empresa_id: EMPRESA, status: 'active', metadata: {} }],
    vehicle_composition_members: [
      { composition_id: 'comp-1', asset_id: 'cavalo-1', member_role: 'primary_power', valid_until: null, empresa_id: EMPRESA },
      { composition_id: 'comp-1', asset_id: 'carreta-1', member_role: 'trailer', valid_until: null, empresa_id: EMPRESA },
    ],
    fleet_assets: [
      { id: 'cavalo-1', empresa_id: EMPRESA, status: 'active', plate: 'TST1A11', useful_capacity_kg: 50000, metadata: { tipo_carreta: 'Graneleiro' } },
      { id: 'carreta-1', empresa_id: EMPRESA, status: 'active', plate: 'BBB2B22', useful_capacity_kg: null, metadata: {} },
    ],
  });
  const r = await service.preview(supabase, { empresaId: EMPRESA, pesoTotalKg: 5000 });
  assert.equal(r.candidatos[0].capacidade_kg, 50000);
  assert.equal(r.candidatos[0].equipamento, 'Graneleiro');
  assert.equal(r.caminhoes_necessarios, 1);
  assert.equal(r.suficiente, true);
});

test('preview nomeia excluído em viagem em vez de sumir com o candidato', async () => {
  const supabase = makeSupabase({
    ...seedMotoristas([{ id: 'm1', disponivel: true, capacidade: 50000 }]),
    fretes: [{ id: 'f1', empresa_id: EMPRESA, motorista_id: 'm1', status: 'ativo' }],
  });
  const r = await service.preview(supabase, { empresaId: EMPRESA, pesoTotalKg: 5000 });
  assert.equal(r.candidatos.length, 0);
  assert.equal(r.excluidos_em_viagem.length, 1);
  assert.equal(r.excluidos_em_viagem[0].motorista_id, 'm1');
  assert.equal(r.excluidos_em_viagem[0].capacidade_kg, 50000);
});

test('tipo de carreta só do ativo: declarado não compatibiliza equipamento exigido e o erro orienta o cadastro da carreta', async () => {
  const supabase = makeSupabase(seedMotoristas([
    { id: 'm1', disponivel: true, capacidade_declarada: 30000, tipo_carreta_declarado: 'Graneleiro' },
    { id: 'm2', disponivel: false, capacidade: 20000, tipo_carreta: 'Graneleiro' },
  ]));
  const exigido = await service.preview(supabase, {
    empresaId: EMPRESA, pesoTotalKg: 10000, equipamento: 'Graneleiro', exigirEquipamento: true,
  });
  assert.deepEqual(exigido.candidatos.map((c) => c.motorista_id), ['m2']);
  assert.deepEqual(exigido.excluidos_equipamento, ['m1']);

  const preferencial = await service.preview(supabase, {
    empresaId: EMPRESA, pesoTotalKg: 10000, equipamento: 'Graneleiro',
  });
  assert.equal(preferencial.candidatos.find((c) => c.motorista_id === 'm1').equipamento, null);
  assert.equal(preferencial.candidatos.find((c) => c.motorista_id === 'm1').capacidade_kg, null);

  // Ninguém com o equipamento no cadastro da carreta: 422 orientando o
  // cadastro da carreta/ativo, nunca o app do motorista.
  const semCompativel = makeSupabase(seedMotoristas([
    { id: 'm1', disponivel: true, capacidade_declarada: 30000, tipo_carreta_declarado: 'Graneleiro' },
  ]));
  await assert.rejects(
    service.criarChamada(semCompativel, {
      empresaId: EMPRESA, user: GESTOR, origem: 'Origem X', destino: 'Destino Y',
      pesoTotalKg: 10000, equipamento: 'Graneleiro', exigirEquipamento: true,
    }),
    (e) => e.status === 422 && e.code === 'sem_motoristas_disponiveis'
      && /cadastro da carreta/.test(e.message)
      && !/se declararem|no aplicativo/.test(e.message),
  );
});

test('remuneração: tonelada, comissão por motorista, sem comissão oculta e externo integral', () => {
  const base = { modalidadeValor: 'valor_por_tonelada', valorUnitario: 100, pesoTotalKg: 35000, empresaChamadoraId: EMPRESA };
  const com = service.remuneracaoOferta({ ...base, candidato: { empresa_id: EMPRESA, capacidade_kg: 50000, paga_comissao: true, percentual_comissao: 10 } });
  assert.equal(com.valor_bruto_estimado, 3500); assert.equal(com.valor_motorista_estimado, 350); assert.equal(com.mostrar_valor, true);
  const sem = service.remuneracaoOferta({ ...base, candidato: { empresa_id: EMPRESA, capacidade_kg: 50000, paga_comissao: false, percentual_comissao: 10 } });
  assert.equal(sem.mostrar_valor, false); assert.equal(sem.valor_motorista_estimado, null);
  const ext = service.remuneracaoOferta({ ...base, candidato: { empresa_id: 'outra', empresa_tipo: 'autonomo', capacidade_kg: 20000 } });
  assert.equal(ext.vinculo_tipo, 'externo_autonomo'); assert.equal(ext.valor_motorista_estimado, 2000);
  assert.ok(service.distanciaKm(0,0,0,1) > 111 && service.distanciaKm(0,0,0,1) < 112);
});


// ---------------------------------------------------------------------------
// Sala de guerra 2026-12-19 (Frente B): diagnóstico de schema × grant e
// fallback pré-migration 132.
// ---------------------------------------------------------------------------

test('ehSchemaAusente: permission denied (42501) na RPC NÃO é migration 129 ausente', () => {
  // Caso aceite/Pedro: a mensagem cita freight_call_accept, mas o código é
  // de permissão (grant/RLS) — antes virava "migration 129 não aplicada".
  assert.equal(service.ehSchemaAusente({
    code: '42501', message: 'permission denied for function freight_call_accept',
  }), false);
  assert.equal(service.ehSchemaAusente({
    code: '42501', message: 'permission denied for table freight_calls',
  }), false);
  // Objeto realmente ausente continua schema ausente.
  assert.equal(service.ehSchemaAusente({
    code: '42883', message: 'function public.freight_call_accept(uuid, uuid) does not exist',
  }), true);
  assert.equal(service.ehSchemaAusente({
    code: 'PGRST202', message: 'Could not find the function public.freight_call_accept in the schema cache',
  }), true);
  assert.equal(service.ehSchemaAusente({
    code: '42P01', message: 'relation "public.freight_calls" does not exist',
  }), true);
  // Código de ausência de OUTRA tabela não é a migration 129.
  assert.equal(service.ehSchemaAusente({
    code: '42P01', message: 'relation "public.outra_tabela" does not exist',
  }), false);
  // Sem código real, mensagem sozinha não classifica.
  assert.equal(service.ehSchemaAusente({ message: 'freight_calls exploded' }), false);
  assert.equal(service.ehSchemaAusente(null), false);
});

test('aceitarOferta: permission denied na RPC responde 500 com db_code, nunca 503 schema', async () => {
  const supabase = {
    // Pré-checagem de disponibilidade lê a oferta; de outro motorista, ela
    // não bloqueia e a RPC decide (aqui, permission denied).
    from: () => {
      const b = {
        select: () => b, eq: () => b,
        maybeSingle: async () => ({
          data: { id: 'oferta-1', motorista_id: 'outro', call_id: 'c1', status: 'pendente', empresa_id: EMPRESA },
          error: null,
        }),
      };
      return b;
    },
    rpc: async () => ({
      data: null,
      error: { code: '42501', message: 'permission denied for function freight_call_accept' },
    }),
  };
  await assert.rejects(
    service.aceitarOferta(supabase, { empresaId: EMPRESA, offerId: 'oferta-1', motoristaId: 'm1', user: { uid: 'm1' } }),
    (e) => e instanceof FreightCallError && e.status === 500
      && e.code === 'freight_call_database_error' && e.details.db_code === '42501',
  );
});

test('ehColuna132Ausente e sanitizarMensagemDb', () => {
  assert.equal(service.ehColuna132Ausente({
    code: 'PGRST204', message: "Could not find the 'modalidade_valor' column of 'freight_calls' in the schema cache",
  }), true);
  assert.equal(service.ehColuna132Ausente({
    code: '42703', message: 'column freight_call_offers.mostrar_valor does not exist',
  }), true);
  assert.equal(service.ehColuna132Ausente({
    code: '42501', message: 'permission denied for table freight_calls',
  }), false);
  const limpa = service.sanitizarMensagemDb({
    message: 'duplicate key for motorista@exemplo.com cpf 12345678901 token=abc123',
  });
  assert.ok(!limpa.includes('motorista@exemplo.com'));
  assert.ok(!limpa.includes('12345678901'));
  assert.ok(!limpa.includes('abc123'));
});

test('criarChamada pré-132: valor fixo + frota própria grava sem colunas da 132 e sinaliza', async () => {
  limparRegistros();
  const supabase = makeSupabase(seedMotoristas([
    { id: 'm1', disponivel: true, capacidade: 20000 },
  ]), { sem132: true });
  const chamada = await service.criarChamada(supabase, {
    empresaId: EMPRESA, user: GESTOR, origem: 'Fazenda Boa Vista', destino: 'Porto Seco',
    pesoTotalKg: 15000, valorPorCaminhao: 4500,
  });
  assert.equal(chamada.status, 'aberta');
  assert.equal(chamada.schema_132_pendente, true);
  assert.equal(chamada.ofertas.length, 1);
  const gravada = supabase._db.freight_calls[0];
  assert.equal(gravada.valor_por_caminhao, 4500);
  assert.ok(!('modalidade_valor' in gravada) && !('escopo_motoristas' in gravada));
  const ofertaGravada = supabase._db.freight_call_offers[0];
  assert.ok(!('mostrar_valor' in ofertaGravada) && !('motorista_empresa_id' in ofertaGravada));
});

test('criarChamada pré-132: valor por tonelada NÃO degrada — 503 nomeando a migration 132', async () => {
  limparRegistros();
  const supabase = makeSupabase(seedMotoristas([
    { id: 'm1', disponivel: true, capacidade: 20000 },
  ]), { sem132: true });
  await assert.rejects(
    service.criarChamada(supabase, {
      empresaId: EMPRESA, user: GESTOR, origem: 'Fazenda Boa Vista', destino: 'Porto Seco',
      pesoTotalKg: 15000, modalidadeValor: 'valor_por_tonelada', valorUnitario: 300,
    }),
    (e) => e instanceof FreightCallError && e.status === 503
      && e.code === 'freight_call_schema_132_missing' && /132/.test(e.message),
  );
  assert.equal(supabase._db.freight_calls.length, 0);
});

test('criarChamada pós-132: schema_132_pendente false e colunas gravadas', async () => {
  limparRegistros();
  const supabase = makeSupabase(seedMotoristas([
    { id: 'm1', disponivel: true, capacidade: 20000 },
  ]));
  const chamada = await service.criarChamada(supabase, {
    empresaId: EMPRESA, user: GESTOR, origem: 'Fazenda Boa Vista', destino: 'Porto Seco',
    pesoTotalKg: 15000, modalidadeValor: 'valor_por_tonelada', valorUnitario: 300,
  });
  assert.equal(chamada.schema_132_pendente, false);
  assert.equal(supabase._db.freight_calls[0].modalidade_valor, 'valor_por_tonelada');
});

test('disponibilidade: descansando/férias/fora do horário/em viagem não recebe chamada', () => {
  const agora = new Date('2026-12-21T02:00:00Z'); // 23h em UTC-3
  assert.equal(service.avaliarDisponibilidade({ disponibilidade_status: 'descansando' }, agora).disponivel, false);
  assert.equal(service.avaliarDisponibilidade({ disponibilidade_status: 'ferias', disponibilidade_ate: '2027-01-05T00:00:00Z' }, agora).disponivel, false);
  assert.equal(service.avaliarDisponibilidade({ horario_chamada_inicio_min: 360, horario_chamada_fim_min: 1320, fuso_offset_min: -180 }, agora).motivo, 'fora_do_horario');
  assert.equal(service.avaliarDisponibilidade({}, agora, true).disponivel, false);
  assert.equal(service.avaliarDisponibilidade({}, new Date('2026-12-20T13:00:00Z')).disponivel, true);
});

test('listarChamadas: um card por cadeia, vigente com ações e histórico completo', async () => {
  limparRegistros();
  const base = {
    empresa_id: EMPRESA, origem: 'Luís Eduardo Magalhães, Bahia', destino: 'Salvador, Bahia',
    peso_total_kg: 50000, valor_por_caminhao: 14000, caminhoes_necessarios: 1,
    created_by: 'gestor-1',
  };
  const marcador = (n, anterior, resultado) =>
    `[rechamada tentativa:${n} anterior:${anterior} resultado_anterior:${resultado}] Re-chamada`;
  const supabase = makeSupabase({
    ...seedMotoristas([{ id: 'm1', nome: 'Motorista Um', disponivel: true, capacidade: 60000 }]),
    // Ordem desc por created_at, como a query real devolve.
    freight_calls: [
      { ...base, id: 'c4', status: 'aberta', created_at: '2026-12-22T08:00:00Z',
        expires_at: new Date(Date.now() + 3600000).toISOString(),
        observacao_lancamento: marcador(4, 'c3', 'cancelada') },
      { ...base, id: 'c3', status: 'cancelada', created_at: '2026-12-22T07:00:00Z',
        expires_at: '2026-12-22T07:30:00Z', observacao_lancamento: marcador(3, 'c2', 'expirada') },
      { ...base, id: 'c2', status: 'expirada', created_at: '2026-12-22T06:00:00Z',
        expires_at: '2026-12-22T06:30:00Z', observacao_lancamento: marcador(2, 'c1', 'expirada') },
      { ...base, id: 'c1', status: 'expirada', created_at: '2026-12-22T05:00:00Z',
        expires_at: '2026-12-22T05:30:00Z' },
    ],
    freight_call_offers: [
      { id: 'o4', empresa_id: EMPRESA, call_id: 'c4', motorista_id: 'm1', status: 'pendente', created_at: '2026-12-22T08:00:00Z' },
      { id: 'o3', empresa_id: EMPRESA, call_id: 'c3', motorista_id: 'm1', status: 'recusada', created_at: '2026-12-22T07:00:00Z' },
      { id: 'o2', empresa_id: EMPRESA, call_id: 'c2', motorista_id: 'm1', status: 'expirada', created_at: '2026-12-22T06:00:00Z' },
      { id: 'o1', empresa_id: EMPRESA, call_id: 'c1', motorista_id: 'm1', status: 'expirada', created_at: '2026-12-22T05:00:00Z' },
    ],
  });
  const itens = await service.listarChamadas(supabase, { empresaId: EMPRESA });
  assert.equal(itens.length, 1);
  assert.equal(itens[0].id, 'c4');
  assert.equal(itens[0].status_efetivo, 'aberta');
  assert.equal(itens[0].total_tentativas, 4);
  assert.deepEqual(itens[0].historico_tentativas.map((t) => t.tentativa_numero), [1, 2, 3, 4]);
  assert.equal(itens[0].tentativas_expiradas_sem_resposta, 2);
  assert.equal(itens[0].pode_rechamar, false);
  assert.equal(itens[0].ofertas.length, 1);
  assert.equal(itens[0].ofertas[0].id, 'o4');

  // Janela cortada (limit=1 card): anteriores fora dela entram só no
  // histórico, buscadas pela ligação — o card continua único e completo.
  const [cortado] = await service.listarChamadas(supabase, { empresaId: EMPRESA, limit: 1 });
  assert.equal(cortado.id, 'c4');
  assert.equal(cortado.total_tentativas, 4);
  assert.equal(cortado.historico_tentativas.length, 4);
});

// ---------------------------------------------------------------------------
// Disponibilidade 139 (Frente 2, 2027-01-01): sem migration nunca simula
// sucesso; distribuição/aceite/inserção manual respeitam a regra no servidor.
// ---------------------------------------------------------------------------

function janelaForaDeAgora() {
  const local = new Date(Date.now() - 180 * 60000);
  const min = local.getUTCHours() * 60 + local.getUTCMinutes();
  return { horario_inicio_min: (min + 120) % 1440, horario_fim_min: (min + 180) % 1440 };
}

test('ehColuna139Ausente: código+coluna (fixtures literais), outro código não é migration pendente', () => {
  assert.equal(service.ehColuna139Ausente(ERRO_139_PGRST204), true);
  assert.equal(service.ehColuna139Ausente(ERRO_139_42703), true);
  assert.equal(service.ehColuna139Ausente({ code: '42501', message: ERRO_139_42703.message }), false);
  assert.equal(service.ehColuna139Ausente({
    code: 'PGRST204',
    message: "Could not find the 'coluna_qualquer' column of 'motoristas' in the schema cache",
  }), false);
  assert.equal(service.ehColuna139Ausente({ message: ERRO_139_42703.message }), false);
  assert.equal(service.ehColuna139Ausente(null), false);
});

test('sem 139 (PGRST204): PUT novo é 503 explícito e nada grava; GET sinaliza; PUT só-legado é sucesso honesto', async () => {
  const supabase = makeSupabase(
    seedMotoristas([{ id: 'm1', disponivel: true, capacidade: 20000 }]),
    { sem139: true },
  );
  await assert.rejects(
    service.atualizarDisponibilidade(supabase, {
      empresaId: EMPRESA, motoristaId: 'm1', status: 'descansando',
    }),
    (e) => e.status === 503 && e.code === 'freight_call_schema_139_missing'
      && /migration 139/.test(e.message) && e.details.sincronizado === false,
  );
  assert.equal(supabase._db.motoristas[0].disponibilidade_status, 'disponivel');

  const obtido = await service.obterDisponibilidade(supabase, { empresaId: EMPRESA, motoristaId: 'm1' });
  assert.equal(obtido.schema_139_pendente, true);
  assert.equal(obtido.status, 'disponivel'); // padrão, sinalizado — não preferência gravada

  // Cliente antigo: payload só-legado não quebra e não finge gravar status.
  const legado = await service.atualizarDisponibilidade(supabase, {
    empresaId: EMPRESA, motoristaId: 'm1', disponivel: false, capacidadeCargaKg: 30000, tipoCarreta: 'Baú',
  });
  assert.equal(legado.schema_139_pendente, true);
  assert.equal(legado.ativado, true);
});

test('sem 139 (42703): PUT de horário também é 503 migration pendente', async () => {
  const supabase = makeSupabase(
    seedMotoristas([{ id: 'm1', disponivel: true, capacidade: 20000 }]),
    { sem139: true, erro139: ERRO_139_42703 },
  );
  await assert.rejects(
    service.atualizarDisponibilidade(supabase, {
      empresaId: EMPRESA, motoristaId: 'm1', horarioInicioMin: 360, horarioFimMin: 1320,
    }),
    (e) => e.status === 503 && e.code === 'freight_call_schema_139_missing',
  );
});

test('com 139: PUT novo persiste e GET reflete (cliente novo sincronizado)', async () => {
  const supabase = makeSupabase(seedMotoristas([{ id: 'm1', disponivel: true, capacidade: 20000 }]));
  const put = await service.atualizarDisponibilidade(supabase, {
    empresaId: EMPRESA, motoristaId: 'm1', status: 'ferias',
    ate: '2027-02-01T00:00:00.000Z', horarioInicioMin: 360, horarioFimMin: 1320,
    fusoOffsetMin: -180, pausaAutomaticaDescanso: false,
  });
  assert.equal(put.status, 'ferias');
  assert.equal(put.schema_139_pendente, false);
  assert.equal(put.pode_receber_chamada, false);
  assert.equal(put.motivo_indisponibilidade, 'ferias');
  const obtido = await service.obterDisponibilidade(supabase, { empresaId: EMPRESA, motoristaId: 'm1' });
  assert.equal(obtido.status, 'ferias');
  assert.equal(obtido.horario_inicio_min, 360);
  assert.equal(obtido.pausa_automatica_descanso, false);
});

test('distribuição: descansando/férias vigentes/fora do horário ficam fora; férias vencidas volta', async () => {
  limparRegistros();
  const supabase = makeSupabase(seedMotoristas([
    { id: 'm1', disponivel: true, capacidade: 20000 },
    { id: 'm2', disponivel: true, capacidade: 20000, disponibilidade_status: 'descansando' },
    { id: 'm3', disponivel: true, capacidade: 20000, disponibilidade_status: 'ferias', disponibilidade_ate: '2999-01-01T00:00:00.000Z' },
    { id: 'm4', disponivel: true, capacidade: 20000, ...janelaForaDeAgora() },
    { id: 'm5', disponivel: true, capacidade: 20000, disponibilidade_status: 'ferias', disponibilidade_ate: '2000-01-01T00:00:00.000Z' },
  ]));
  const chamada = await service.criarChamada(supabase, {
    empresaId: EMPRESA, user: GESTOR, origem: 'Fazenda Boa Vista', destino: 'Porto Seco',
    pesoTotalKg: 15000, valorPorCaminhao: 4000,
  });
  assert.deepEqual(chamada.ofertas.map((o) => o.motorista_id).sort(), ['m1', 'm5']);
  assert.equal(chamada.schema_139_pendente, false);
});

test('incluir_em_viagem=true dispensa só a pausa em viagem, nunca descansando/fora do horário', async () => {
  limparRegistros();
  const supabase = makeSupabase({
    ...seedMotoristas([
      { id: 'm1', disponivel: true, capacidade: 20000 },
      { id: 'm2', disponivel: true, capacidade: 20000, disponibilidade_status: 'descansando' },
      { id: 'm3', disponivel: true, capacidade: 20000, ...janelaForaDeAgora() },
      { id: 'm4', disponivel: true, capacidade: 20000, pausa_automatica_descanso: false },
    ]),
    fretes: ['m1', 'm2', 'm3', 'm4'].map((id) => ({
      id: `f-${id}`, empresa_id: EMPRESA, motorista_id: id, status: 'ativo',
    })),
  });
  const comIncluir = await service.listarCandidatos(supabase, { empresaId: EMPRESA, incluirEmViagem: true });
  assert.deepEqual(comIncluir.map((c) => c.motorista_id).sort(), ['m1', 'm4']);
  const semIncluir = await service.listarCandidatos(supabase, { empresaId: EMPRESA, incluirEmViagem: false });
  assert.deepEqual(semIncluir, []);
  const chamada = await service.criarChamada(supabase, {
    empresaId: EMPRESA, user: GESTOR, origem: 'Fazenda Boa Vista', destino: 'Porto Seco',
    pesoTotalKg: 15000, valorPorCaminhao: 4000, incluirEmViagem: true,
  });
  assert.deepEqual(chamada.ofertas.map((o) => o.motorista_id).sort(), ['m1', 'm4']);
  assert.equal(supabase._db.freight_calls[0].aprovacao_incluir_em_viagem, true);
});

test('sem 139: distribuição segue no padrão mas sinaliza schema_139_pendente (preview e criação)', async () => {
  limparRegistros();
  const supabase = makeSupabase(
    seedMotoristas([{ id: 'm1', disponivel: true, capacidade: 20000 }]),
    { sem139: true },
  );
  const preview = await service.preview(supabase, { empresaId: EMPRESA, pesoTotalKg: 10000 });
  assert.equal(preview.schema_139_pendente, true);
  assert.deepEqual(preview.candidatos.map((c) => c.motorista_id), ['m1']);
  const chamada = await service.criarChamada(supabase, {
    empresaId: EMPRESA, user: GESTOR, origem: 'Fazenda Boa Vista', destino: 'Porto Seco',
    pesoTotalKg: 10000, valorPorCaminhao: 4000,
  });
  assert.equal(chamada.schema_139_pendente, true);
});

test('distribuição: erro que não é 139 (42501 citando a coluna) propaga, não vira fallback', async () => {
  const supabase = makeSupabase(
    seedMotoristas([{ id: 'm1', disponivel: true, capacidade: 20000 }]),
    { tableErrors: { motoristas: { code: '42501', message: 'permission denied for column disponibilidade_status' } } },
  );
  await assert.rejects(
    service.preview(supabase, { empresaId: EMPRESA, pesoTotalKg: 10000 }),
    (e) => e.status === 500 && e.code === 'freight_call_database_error',
  );
});

test('aceite: descansando depois da oferta é 403 legível, oferta segue pendente e aceita ao voltar', async () => {
  limparRegistros();
  const supabase = makeSupabase(seedMotoristas([
    { id: 'm1', disponivel: true, capacidade: 20000 },
    { id: 'm2', disponivel: true, capacidade: 20000 },
  ]));
  const chamada = await service.criarChamada(supabase, {
    empresaId: EMPRESA, user: GESTOR, origem: 'Fazenda Boa Vista', destino: 'Porto Seco',
    pesoTotalKg: 15000, valorPorCaminhao: 4000,
  });
  const oferta = chamada.ofertas.find((o) => o.motorista_id === 'm1');
  supabase._db.motoristas.find((m) => m.id === 'm1').disponibilidade_status = 'descansando';
  await assert.rejects(
    service.aceitarOferta(supabase, { empresaId: EMPRESA, offerId: oferta.id, motoristaId: 'm1', user: { uid: 'm1' } }),
    (e) => e.status === 403 && e.code === 'motorista_indisponivel'
      && /descansando/.test(e.message) && e.details.motivo_indisponibilidade === 'descansando',
  );
  assert.equal(supabase._db.freight_call_offers.find((o) => o.id === oferta.id).status, 'pendente');
  supabase._db.motoristas.find((m) => m.id === 'm1').disponibilidade_status = 'disponivel';
  const aceite = await service.aceitarOferta(supabase, {
    empresaId: EMPRESA, offerId: oferta.id, motoristaId: 'm1', user: { uid: 'm1' },
  });
  assert.ok(aceite.frete_id);
});

test('aceite: replay ja_aceita nunca é bloqueado por disponibilidade', async () => {
  limparRegistros();
  const supabase = makeSupabase(seedMotoristas([
    { id: 'm1', disponivel: true, capacidade: 20000 },
  ]));
  const chamada = await service.criarChamada(supabase, {
    empresaId: EMPRESA, user: GESTOR, origem: 'Fazenda Boa Vista', destino: 'Porto Seco',
    pesoTotalKg: 10000, valorPorCaminhao: 4000,
  });
  const oferta = chamada.ofertas[0];
  const aceite = await service.aceitarOferta(supabase, {
    empresaId: EMPRESA, offerId: oferta.id, motoristaId: 'm1', user: { uid: 'm1' },
  });
  supabase._db.motoristas[0].disponibilidade_status = 'ferias';
  const replay = await service.aceitarOferta(supabase, {
    empresaId: EMPRESA, offerId: oferta.id, motoristaId: 'm1', user: { uid: 'm1' },
  });
  assert.equal(replay.frete_id, aceite.frete_id);
});

test('aceite: autônomo externo é avaliado pela própria linha; descansando nem recebe oferta', async () => {
  limparRegistros();
  const seed = seedMotoristas([
    { id: 'm1', disponivel: true, capacidade: 20000 },
    { id: 'ext1', disponivel: true, capacidade: 20000, disponibilidade_status: 'descansando' },
  ]);
  const externo = seed.motoristas.find((m) => m.id === 'ext1');
  externo.empresa_id = 'empresa-autonomo';
  externo.empresas = { tipo: 'autonomo' };
  seed.usuarios.find((u) => u.id === 'ext1').empresa_id = 'empresa-autonomo';
  const supabase = makeSupabase(seed);
  const chamada = await service.criarChamada(supabase, {
    empresaId: EMPRESA, user: GESTOR, origem: 'Fazenda Boa Vista', destino: 'Porto Seco',
    pesoTotalKg: 15000, valorPorCaminhao: 4000, escopoMotoristas: 'frota_e_externo',
  });
  assert.deepEqual(chamada.ofertas.map((o) => o.motorista_id), ['m1']);
  // Externo volta a ficar disponível, recebe oferta em nova chamada e então
  // entra em férias: o aceite confere a linha dele, não a da chamadora.
  externo.disponibilidade_status = 'disponivel';
  const chamada2 = await service.criarChamada(supabase, {
    empresaId: EMPRESA, user: GESTOR, origem: 'Fazenda Boa Vista', destino: 'Porto Seco',
    pesoTotalKg: 15000, valorPorCaminhao: 4000, escopoMotoristas: 'frota_e_externo',
  });
  const ofertaExt = chamada2.ofertas.find((o) => o.motorista_id === 'ext1');
  assert.ok(ofertaExt);
  externo.disponibilidade_status = 'ferias';
  await assert.rejects(
    service.aceitarOferta(supabase, { empresaId: EMPRESA, offerId: ofertaExt.id, motoristaId: 'ext1', user: { uid: 'ext1' } }),
    (e) => e.status === 403 && e.code === 'motorista_indisponivel'
      && e.details.motivo_indisponibilidade === 'ferias',
  );
});

test('aceite em viagem: pausa bloqueia sem dispensa e incluir_em_viagem da chamada dispensa', async () => {
  limparRegistros();
  const supabase = makeSupabase(seedMotoristas([
    { id: 'm1', disponivel: true, capacidade: 20000 },
    { id: 'm2', disponivel: true, capacidade: 20000 },
  ]));
  const chamada = await service.criarChamada(supabase, {
    empresaId: EMPRESA, user: GESTOR, origem: 'Fazenda Boa Vista', destino: 'Porto Seco',
    pesoTotalKg: 15000, valorPorCaminhao: 4000,
  });
  const oferta = chamada.ofertas.find((o) => o.motorista_id === 'm1');
  supabase._db.fretes.push({ id: 'f-ativo', empresa_id: EMPRESA, motorista_id: 'm1', status: 'ativo' });
  await assert.rejects(
    service.aceitarOferta(supabase, { empresaId: EMPRESA, offerId: oferta.id, motoristaId: 'm1', user: { uid: 'm1' } }),
    (e) => e.status === 403 && e.details.motivo_indisponibilidade === 'em_viagem_descanso',
  );

  const supabase2 = makeSupabase({
    ...seedMotoristas([{ id: 'm1', disponivel: true, capacidade: 20000 }]),
    fretes: [{ id: 'f-ativo', empresa_id: EMPRESA, motorista_id: 'm1', status: 'ativo' }],
  });
  const chamada2 = await service.criarChamada(supabase2, {
    empresaId: EMPRESA, user: GESTOR, origem: 'Fazenda Boa Vista', destino: 'Porto Seco',
    pesoTotalKg: 10000, valorPorCaminhao: 4000, incluirEmViagem: true,
  });
  const aceite = await service.aceitarOferta(supabase2, {
    empresaId: EMPRESA, offerId: chamada2.ofertas[0].id, motoristaId: 'm1', user: { uid: 'm1' },
  });
  assert.ok(aceite.frete_id);
});

test('inserção manual: descansando bloqueia (409 legível); replay já registrado não bloqueia', async () => {
  limparRegistros();
  const base = {
    ...seedMotoristas([
      { id: 'm1', disponivel: true, capacidade: 20000, disponibilidade_status: 'descansando' },
    ]),
    freight_calls: [{
      id: 'c1', empresa_id: EMPRESA, origem: 'Fazenda Boa Vista', destino: 'Porto Seco',
      peso_total_kg: 20000, valor_por_caminhao: 4000, caminhoes_necessarios: 1,
      status: 'expirada', expires_at: '2000-01-01T00:00:00.000Z', created_by: 'gestor-1',
    }],
    freight_call_offers: [{
      id: 'o1', empresa_id: EMPRESA, call_id: 'c1', motorista_id: 'm1', status: 'expirada',
    }],
  };
  const supabase = makeSupabase(base);
  await assert.rejects(
    service.proporInsercaoManual(supabase, {
      empresaId: EMPRESA, callId: 'c1', user: GESTOR, motoristaId: 'm1',
      motivo: 'Motorista conhecido da rota',
    }),
    (e) => e.status === 409 && e.code === 'motorista_indisponivel' && /descansando/.test(e.message),
  );

  const comReplay = makeSupabase({
    ...base,
    fretes: [{
      id: 'frete-manual', empresa_id: EMPRESA, motorista_id: 'm1', status: 'ativo',
      observacao_lancamento: '[insercao-manual chamada:c1 tentativas_expiradas:2 caminho:apos_duas_expiradas] Inserção manual',
      aprovacao_status: 'aprovada',
    }],
  });
  const replay = await service.proporInsercaoManual(comReplay, {
    empresaId: EMPRESA, callId: 'c1', user: GESTOR, motoristaId: 'm1',
    motivo: 'Motorista conhecido da rota',
  });
  assert.equal(replay.replay, true);
  assert.equal(replay.frete.id, 'frete-manual');
});
