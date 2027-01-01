'use strict';

// Harness compartilhado dos testes de simulação da chamada Uber (Frente A2,
// 2026-12-19). NÃO é arquivo de teste (sem sufixo .test.js): só intercepta as
// dependências com efeito colateral do freightCallService (notificações,
// materialização do frete, realtime) e oferece um Supabase fake em memória +
// RPCs que espelham a semântica do SQL da migration 129. A atomicidade REAL
// da RPC é provada em tests-pg/freightCallRpc129.pgtest.mjs (Postgres real);
// aqui provamos o comportamento do service sobre essa semântica.

const Module = require('node:module');
const crypto = require('node:crypto');
const originalLoad = Module._load;

const notificacoesUsuario = [];
const notificacoesEmpresa = [];
const fretesCriados = [];
const sinaisRealtime = [];
let falharMaterializacao = false;
let falharNotificacaoEmpresa = false;

Module._load = function (request, parent, isMain) {
  if (request === '../notificacaoService' || /[\\/]services[\\/]notificacaoService$/.test(request)) {
    return {
      criarParaUsuario: async (usuarioId, dados) => { notificacoesUsuario.push({ usuarioId, dados }); return null; },
      criarParaEmpresa: async (empresaId, dados, opcoes) => { if (falharNotificacaoEmpresa) throw new Error('falha simulada de notificação'); notificacoesEmpresa.push({ empresaId, dados, opcoes }); return []; },
    };
  }
  if (/freights[\\/]freightCreationService$/.test(request)) {
    return {
      createFreight: async (supabase, { user, body, motoristaId, forcedId, empresaIdOverride }) => {
        if (falharMaterializacao) {
          const erro = new Error('Erro ao inserir frete.');
          erro.status = 500;
          erro.code = 'freight_insert_failed';
          throw erro;
        }
        fretesCriados.push({ user, body, motoristaId, forcedId, empresaIdOverride });
        return { data: { id: forcedId, motorista_id: motoristaId, ...body }, replay: false };
      },
    };
  }
  if (request === '../realtimeBus' || /[\\/]services[\\/]realtimeBus$/.test(request)) {
    return { publish: (evento) => { sinaisRealtime.push(evento); } };
  }
  return originalLoad.call(this, request, parent, isMain);
};

const service = require('../services/freightCalls/freightCallService');

Module._load = originalLoad;

function limparRegistros() {
  notificacoesUsuario.length = 0;
  notificacoesEmpresa.length = 0;
  fretesCriados.length = 0;
  sinaisRealtime.length = 0;
  falharMaterializacao = false;
  falharNotificacaoEmpresa = false;
}

const COLUNAS_139_FAKE = ['disponibilidade_status', 'disponibilidade_ate',
  'horario_chamada_inicio_min', 'horario_chamada_fim_min', 'fuso_offset_min',
  'pausa_automatica_descanso'];
const ERRO_139_FAKE = {
  code: 'PGRST204',
  message: "Could not find the 'disponibilidade_status' column of 'motoristas' in the schema cache",
  details: null, hint: null,
};

function makeSupabase(tabelas = {}, { tableErrors = {}, sem139 = false, erro139 = ERRO_139_FAKE } = {}) {
  const db = {
    motoristas: [], usuarios: [], fretes: [], driver_vehicle_assignments: [],
    fleet_assets: [], vehicle_compositions: [], vehicle_composition_members: [],
    freight_calls: [], freight_call_offers: [], frete_ultima_localizacao: [],
    ...tabelas,
  };

  function builder(tabela) {
    const estado = {
      op: 'select', filtros: [], patch: null, linhas: null, limite: null, comSelect: false,
      ordens: [], colunasSelect: '',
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
      // Honra a ordenação como o PostgREST (Frente O: varredura do job de
      // expiração ordena por expires_at; sem isso o teto pegaria a ordem
      // de inserção e o teste provaria o fake, não o job).
      order(col, { ascending = true, nullsFirst = false } = {}) {
        estado.ordens.push({ col, ascending, nullsFirst });
        return b;
      },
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
          const toca139 = COLUNAS_139_FAKE.some((c) => estado.colunasSelect.includes(c))
            || (estado.patch && COLUNAS_139_FAKE.some((c) => c in estado.patch));
          if (toca139) return { data: null, error: erro139 };
        }
        const rows = db[tabela] || (db[tabela] = []);
        const filtradas = () => rows.filter((r) => estado.filtros.every((f) => f(r)));
        if (estado.op === 'insert') {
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
        if (estado.ordens.length) {
          resultado = [...resultado].sort((a, b2) => {
            for (const { col, ascending, nullsFirst } of estado.ordens) {
              const va = a[col] ?? null;
              const vb = b2[col] ?? null;
              if (va === vb) continue;
              if (va === null) return nullsFirst ? -1 : 1;
              if (vb === null) return nullsFirst ? 1 : -1;
              const cmp = va < vb ? -1 : 1;
              return ascending ? cmp : -cmp;
            }
            return 0;
          });
        }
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

  // Espelha a atribuição de frações do SQL (migration 129, seção 5).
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

const EMPRESA = 'empresa-a';
const EMPRESA_B = 'empresa-b';
const GESTOR = { uid: 'gestor-a', role: 'admin' };

// def: { id, empresa_id?, empresa_tipo?, status_cadastro?, usuario_status?,
//        capacidade? (cadastro da carreta/ativo), tipo_carreta? (metadata do
//        ativo), paga_comissao?, percentual_comissao?, localizacao? {lat,lng} }
function seedMotoristas(defs) {
  const motoristas = [];
  const usuarios = [];
  const driverVehicleAssignments = [];
  const fleetAssets = [];
  const localizacoes = [];
  for (const def of defs) {
    const empresaId = def.empresa_id || EMPRESA;
    motoristas.push({
      id: def.id, empresa_id: empresaId,
      status_cadastro: def.status_cadastro || 'aprovado',
      placa_veiculo: def.placa || null, unidade_operacional_id: null,
      disponivel_desde: null,
      paga_comissao: def.paga_comissao ?? null,
      percentual_comissao: def.percentual_comissao ?? null,
      disponibilidade_status: def.disponibilidade_status || 'disponivel',
      disponibilidade_ate: def.disponibilidade_ate ?? null,
      horario_chamada_inicio_min: def.horario_inicio_min ?? null,
      horario_chamada_fim_min: def.horario_fim_min ?? null,
      fuso_offset_min: def.fuso_offset_min ?? -180,
      pausa_automatica_descanso: def.pausa_automatica_descanso !== false,
      empresas: { tipo: def.empresa_tipo || 'transportadora' },
    });
    usuarios.push({
      id: def.id, empresa_id: empresaId, nome: def.nome || `Motorista ${def.id}`,
      status: def.usuario_status || 'ativo',
    });
    if (def.capacidade != null || def.tipo_carreta != null) {
      const assetId = `asset-${def.id}`;
      fleetAssets.push({
        id: assetId, empresa_id: empresaId, status: 'active',
        plate: def.placa_ativo || null,
        useful_capacity_kg: def.capacidade ?? null,
        metadata: def.tipo_carreta ? { equipamento: def.tipo_carreta } : {},
      });
      driverVehicleAssignments.push({
        driver_id: def.id, asset_id: assetId, composition_id: null,
        empresa_id: empresaId, assignment_status: 'active', valid_until: null,
      });
    }
    if (def.localizacao) {
      localizacoes.push({
        motorista_id: def.id,
        latitude: def.localizacao.lat, longitude: def.localizacao.lng,
        captured_at: def.localizacao.captured_at || '2026-12-19T12:00:00.000Z',
      });
    }
  }
  return {
    motoristas, usuarios,
    driver_vehicle_assignments: driverVehicleAssignments,
    fleet_assets: fleetAssets,
    vehicle_compositions: [],
    vehicle_composition_members: [],
    frete_ultima_localizacao: localizacoes,
  };
}

module.exports = {
  service,
  FreightCallError: service.FreightCallError,
  makeSupabase,
  seedMotoristas,
  limparRegistros,
  notificacoesUsuario,
  notificacoesEmpresa,
  fretesCriados,
  sinaisRealtime,
  EMPRESA,
  EMPRESA_B,
  GESTOR,
  setFalharMaterializacao: (v) => { falharMaterializacao = v === true; },
  setFalharNotificacaoEmpresa: (v) => { falharNotificacaoEmpresa = v === true; },
};
