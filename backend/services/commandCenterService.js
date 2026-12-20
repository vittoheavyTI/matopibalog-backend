'use strict';

// Serviço canônico da Torre de Controle / Command Center V2.
//
// Fonte ÚNICA de carregamento + classificação de atenção (reusa o engine
// determinístico utils/torreControle). Usado pelo endpoint web E pela tool de IA,
// para NÃO duplicar regras (§12/§72). READ-ONLY: nunca escreve.
//
// Autoridade (tenant/escopo) é aplicada no boundary de query pelo chamador via
// operationalScope já resolvido. financialVisibility controla exposição de valor.

const {
  aplicarEscopoOperacionalQuery,
} = require('./operationalScopeService');
const { montarTorreControle, resumirItensTorre } = require('../utils/torreControle');
const { enriquecerToneladasFretesLegados } = require('./freights/pesoFreteLegado');
const { listCampaigns } = require('./campaign/campaignService');
const { getCampaignProgress } = require('./campaign/campaignProgressService');

const ZERO_UUID = '00000000-0000-0000-0000-000000000000';
const LIMITE_FRETES_PADRAO = 1000;
const STATUS_ATIVOS_FILTRO = ['ativo', 'pendente', 'em_viagem', 'em_andamento'];
const CAMPAIGN_ATTENTION_LIMIT = 25;

function aplicarEmpresasAutorizadasQuery(query, operationalScope, fallbackEmpresaId = null) {
  const empresaIds = operationalScope?.authorized_empresa_ids || [];
  if (empresaIds.length > 1) return query.in('empresa_id', empresaIds);
  if (empresaIds.length === 1) return query.eq('empresa_id', empresaIds[0]);
  if (fallbackEmpresaId) return query.eq('empresa_id', fallbackEmpresaId);
  return query.in('empresa_id', [ZERO_UUID]);
}

// Resumo por categoria estruturada de atenção (§40) — ajuda filtros e IA.
function resumirPorCodigo(itens = []) {
  const mapa = {};
  for (const i of itens) {
    if (i.nivel === 'ok' || i.nivel === 'informativo') continue;
    const c = i.attention_code || 'INFORMATIVO';
    mapa[c] = (mapa[c] || 0) + 1;
  }
  return mapa;
}

// Carrega e classifica. `filtros`: { inicio, fim, motorista_id, status, nivel }.
// `operationalScope` já resolvido; `financialVisibility` já decidido pelo chamador.
async function carregarCommandCenter(supabase, {
  empresaAlvo = null,
  operationalScope,
  filtros = {},
  financialVisibility = false,
  limite = LIMITE_FRETES_PADRAO,
} = {}) {
  const { inicio, fim, motorista_id, status, nivel } = filtros;
  // Lote 6 (Torre lote 1): modo "agora" = abertos sem recorte de mês +
  // finalizados com pendência; período vira filtro secundário (modo periodo).
  const modo = filtros.modo === 'periodo' ? 'periodo' : 'agora';
  const pagina = Math.max(1, Number(filtros.pagina) || 1);
  const tamanho = Math.min(200, Math.max(10, Number(filtros.tamanho) || 100));

  const montarQueryFretes = (comContagem = false) => {
    let q = supabase.from('fretes').select(
      'id, empresa_id, motorista_id, data, origem, destino, placa, status, valor_frete, toneladas',
      comContagem ? { count: 'exact', head: true } : undefined,
    );
    q = aplicarEscopoOperacionalQuery(q, operationalScope);
    if (modo === 'periodo') {
      if (inicio) q = q.gte('data', inicio);
      if (fim) q = q.lte('data', fim);
    }
    if (motorista_id) q = q.eq('motorista_id', motorista_id);
    if (status === 'em_andamento') q = q.in('status', STATUS_ATIVOS_FILTRO);
    else if (status) q = q.eq('status', status);
    else if (modo === 'agora') q = q.in('status', [...STATUS_ATIVOS_FILTRO, 'finalizado']);
    return q;
  };

  // Total REAL no servidor (sem truncamento silencioso): contagem exata com
  // os mesmos filtros; o resumo declara quando a lista foi limitada.
  let totalReal = null;
  try {
    const { count, error: countErr } = await montarQueryFretes(true);
    if (!countErr && typeof count === 'number') totalReal = count;
  } catch { totalReal = null; }

  const { data: fretesRaw, error: fretesErr } = await montarQueryFretes()
    .order('data', { ascending: false }).limit(limite);
  if (fretesErr) throw fretesErr;
  const fretesBase = fretesRaw || [];

  const motoristasIds = [...new Set(fretesBase.map((f) => f.motorista_id).filter(Boolean))];
  let motoristasPorId = new Map();
  if (motoristasIds.length) {
    let mq = supabase.from('motoristas').select('id, empresa_id, usuarios(nome)').in('id', motoristasIds);
    mq = aplicarEmpresasAutorizadasQuery(mq, operationalScope, empresaAlvo);
    const { data: motoristasRaw, error: motoristasErr } = await mq;
    if (motoristasErr) throw motoristasErr;
    motoristasPorId = new Map((motoristasRaw || []).map((m) => [m.id, m]));
  }

  // Frete legado sem toneladas (aceite anterior à Frente F): deriva o
  // peso da oferta aceita, somente leitura. Só com visibilidade
  // financeira — sem ela o campo nem é exposto, então nem consulta.
  const fretesComPeso = financialVisibility
    ? await enriquecerToneladasFretesLegados(supabase, fretesBase)
    : fretesBase;
  const fretes = fretesComPeso.map((f) => ({ ...f, motoristas: motoristasPorId.get(f.motorista_id) || null }));
  const ids = fretes.map((f) => f.id).filter(Boolean);

  let ocorrencias = []; let epods = []; let evidencias = []; let localizacoes = []; let localizacaoEstados = [];
  if (ids.length) {
    const [ocRes, epodRes, evidRes, locRes, locEstadoRes] = await Promise.all([
      aplicarEmpresasAutorizadasQuery(supabase.from('frete_ocorrencias').select('id, frete_id, empresa_id, tipo, status, impacto, ocorrido_em, created_at'), operationalScope, empresaAlvo).in('frete_id', ids),
      aplicarEmpresasAutorizadasQuery(supabase.from('frete_epod').select('id, frete_id, empresa_id, status, comprovado_em, validado_em'), operationalScope, empresaAlvo).in('frete_id', ids),
      aplicarEmpresasAutorizadasQuery(supabase.from('frete_epod_evidencias').select('id, frete_id, empresa_id, status, created_at'), operationalScope, empresaAlvo).in('frete_id', ids),
      aplicarEmpresasAutorizadasQuery(supabase.from('frete_ultima_localizacao').select('frete_id, empresa_id, motorista_id, latitude, longitude, accuracy_m, bateria_pct, carregando, velocidade_kmh, captured_at, received_at'), operationalScope, empresaAlvo).in('frete_id', ids),
      aplicarEmpresasAutorizadasQuery(supabase.from('frete_localizacao_estado').select('frete_id, empresa_id, motorista_id, estado, detalhe, atualizado_em, ultima_localizacao_em'), operationalScope, empresaAlvo).in('frete_id', ids),
    ]);
    // Migration 134 (bateria/velocidade) pode nao estar aplicada ainda:
    // repete a leitura da ultima posicao sem telemetria em vez de derrubar a Torre.
    let locFinal = locRes;
    if (locFinal.error && /PGRST204|42703|bateria_pct|carregando|velocidade_kmh/.test(`${locFinal.error.code || ''} ${locFinal.error.message || ''}`)) {
      locFinal = await aplicarEmpresasAutorizadasQuery(supabase.from('frete_ultima_localizacao').select('frete_id, empresa_id, motorista_id, latitude, longitude, accuracy_m, captured_at, received_at'), operationalScope, empresaAlvo).in('frete_id', ids);
    }
    for (const r of [ocRes, epodRes, evidRes, locFinal, locEstadoRes]) { if (r.error) throw r.error; }
    ocorrencias = ocRes.data || []; epods = epodRes.data || []; evidencias = evidRes.data || [];
    localizacoes = locFinal.data || []; localizacaoEstados = locEstadoRes.data || [];
  }

  let torre = montarTorreControle({ fretes, ocorrencias, epods, evidencias, localizacoes, localizacaoEstados, financialVisibility });
  if (modo === 'agora' && !status) {
    // Finalizados só ficam se tiverem pendência (alerta ativo); concluído
    // limpo sai do "agora" (continua no modo período).
    const itensAgora = torre.itens.filter((item) => item.status !== 'finalizado' || (item.alertas || []).length > 0);
    torre = { ...torre, resumo: resumirItensTorre(itensAgora), itens: itensAgora };
  }
  if (nivel) {
    const itensFiltrados = torre.itens.filter((item) => item.nivel === nivel);
    torre = { ...torre, resumo: resumirItensTorre(itensFiltrados), itens: itensFiltrados };
  }

  // dados_ate: evento-fonte mais novo carregado (frescor honesto na tela).
  const fontes = [
    ...ocorrencias.map((o) => o.ocorrido_em || o.created_at),
    ...epods.map((e) => e.validado_em || e.comprovado_em),
    ...localizacoes.map((l) => l.received_at || l.captured_at),
    ...fretesBase.map((f) => f.data),
  ].filter(Boolean).sort();
  const dadosAte = fontes.length ? fontes[fontes.length - 1] : null;

  // Ranking por empresa (super-admin, todas as empresas): severidade × idade.
  const porEmpresa = new Map();
  for (const item of torre.itens) {
    if (!item.empresa_id) continue;
    if (!porEmpresa.has(item.empresa_id)) {
      porEmpresa.set(item.empresa_id, { empresa_id: item.empresa_id, criticos: 0, atencao: 0, alertas: 0, idade_max_min: 0 });
    }
    const r = porEmpresa.get(item.empresa_id);
    if (item.nivel === 'critico') r.criticos += 1;
    if (item.nivel === 'atencao') r.atencao += 1;
    r.alertas += (item.alertas || []).length;
    r.idade_max_min = Math.max(r.idade_max_min, ...((item.alertas || []).map((a) => a.idade_min || 0)), 0);
  }
  const rankingEmpresas = [...porEmpresa.values()]
    .sort((a, b) => (b.criticos - a.criticos) || (b.atencao - a.atencao) || (b.idade_max_min - a.idade_max_min));

  const totalItens = torre.itens.length;
  const itensPagina = torre.itens.slice((pagina - 1) * tamanho, pagina * tamanho);
  return {
    resumo: torre.resumo,
    attention_summary: resumirPorCodigo(torre.itens),
    itens: itensPagina,
    modo,
    total_real: totalReal,
    carregados: fretesBase.length,
    limite_aplicado: fretesBase.length >= limite,
    dados_ate: dadosAte,
    ranking_empresas: rankingEmpresas,
    paginacao: {
      pagina, tamanho, total_itens: totalItens,
      total_paginas: Math.max(1, Math.ceil(totalItens / tamanho)),
    },
  };
}

// Atenção de Campaign para a Torre de Controle (§89-93). REUSA a autoridade
// canônica campaignProgressService (§91 — nunca recalcula saúde de campanha por
// conta própria). READ-ONLY e LIMITADO (§108 — não explode cross-product): só as
// campanhas APROVADAS do escopo, top-N, e apenas as que estão em ATTENTION/CRITICAL
// ou pedem replanejamento aparecem. Financeiro nunca é exposto aqui.
async function carregarCampaignAttention(supabase, { empresaId, operationalScope, limite = CAMPAIGN_ATTENTION_LIMIT } = {}) {
  let campaigns = [];
  try {
    campaigns = await listCampaigns(supabase, { empresaId, operationalScope });
  } catch {
    return { total_campaigns: 0, attention: [], summary_by_state: {} };
  }
  const aprovadas = campaigns.filter((c) => c.status === 'APPROVED').slice(0, limite);

  const attention = [];
  const summary_by_state = {};
  for (const c of aprovadas) {
    let progress;
    try {
      progress = await getCampaignProgress(supabase, { empresaId, campaignId: c.id, operationalScope });
    } catch {
      continue; // defensivo: uma campanha problemática não derruba a Torre
    }
    const state = progress.health?.state;
    summary_by_state[state] = (summary_by_state[state] || 0) + 1;
    const precisaAtencao = state === 'ATTENTION' || state === 'CRITICAL'
      || (progress.replan && progress.replan.status !== 'REPLAN_NOT_NEEDED');
    if (!precisaAtencao) continue;
    attention.push({
      campaign_id: progress.campaign.id,
      reference_code: progress.campaign.reference_code,
      name: progress.campaign.name,
      health_state: state,
      reason_code: progress.health?.reason_code || null,
      replan_status: progress.replan?.status || null,
      blocked: progress.progress.trips.blocked,
      not_materialized: progress.progress.trips.not_materialized,
      cancelled: progress.progress.trips.cancelled,
    });
  }

  // Ordem determinística: CRITICAL antes de ATTENTION; depois por código.
  const order = { CRITICAL: 0, ATTENTION: 1 };
  attention.sort((a, b) => {
    const oa = order[a.health_state] ?? 2;
    const ob = order[b.health_state] ?? 2;
    if (oa !== ob) return oa - ob;
    return String(a.reference_code).localeCompare(String(b.reference_code));
  });

  return { total_campaigns: aprovadas.length, attention, summary_by_state };
}

module.exports = { carregarCommandCenter, carregarCampaignAttention, resumirPorCodigo, LIMITE_FRETES_PADRAO };
