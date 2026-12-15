'use strict';

// Controle real de custos/quotas da IA (migration 113).
//
// Garantia: NENHUMA chamada paga acontece sem reserva atômica prévia no
// Postgres (ai_reservar_uso, lock por mês/empresa). A reserva estima o pior
// caso da chamada (entrada estimada + teto de saída); ao final, o custo real
// do usage do provedor substitui a estimativa no ledger. Sem usage, cobra a
// estimativa (conservador). Reserva expirada (crash) deixa de comprometer o
// teto. Se o controle estiver indisponível (migration não aplicada/erro),
// o gate fecha — provedor pago nunca roda sem teto garantido.
//
// Sem provedor pago (mode fake/disabled) o custo é 0, mas as quotas de
// mensagens/sessões/minutos continuam contadas no ledger persistente.

const { lerConfigEstruturaIA, configDeLinhaControle } = require('./estruturaConfig');

const CODIGOS = Object.freeze({
  TETO: 'teto_mensal_atingido',
  QUOTA_CHAT: 'quota_chat_atingida',
  QUOTA_SESSOES: 'quota_sessoes_atingida',
  QUOTA_VOZ_MINUTOS: 'quota_voz_minutos_atingida',
  CONTROLE_INDISPONIVEL: 'controle_custos_indisponivel',
  PRECOS: 'precos_nao_configurados',
});

const MENSAGENS = Object.freeze({
  [CODIGOS.TETO]: 'O limite mensal do assistente foi atingido. As demais funções do sistema seguem normais.',
  [CODIGOS.QUOTA_CHAT]: 'O limite de mensagens do assistente de hoje foi atingido. Tente novamente amanhã.',
  [CODIGOS.QUOTA_SESSOES]: 'O limite de conversas por voz de hoje foi atingido. Tente novamente amanhã ou fale com o suporte.',
  [CODIGOS.QUOTA_VOZ_MINUTOS]: 'O limite mensal de minutos de voz foi atingido.',
  [CODIGOS.CONTROLE_INDISPONIVEL]: 'O assistente está aguardando ativação do controle de custos.',
  [CODIGOS.PRECOS]: 'O assistente está aguardando configuração de preços para ativação.',
});

// Estimativa conservadora de tokens de entrada: ~4 chars/token + margem de
// 25% + overhead fixo de system/tools. Superestimar protege o teto.
function estimarTokensEntrada({ system = '', messages = [], tools = [] } = {}) {
  let chars = String(system || '').length;
  for (const m of messages || []) {
    chars += String(m?.content || '').length;
    if (m?.tool_calls) chars += JSON.stringify(m.tool_calls).length;
  }
  chars += JSON.stringify(tools || []).length;
  return Math.ceil((chars / 4) * 1.25) + 256;
}

function custoTokensUsd({ tokensEntrada = 0, tokensSaida = 0, precos } = {}) {
  const e = Math.max(0, Number(tokensEntrada) || 0);
  const s = Math.max(0, Number(tokensSaida) || 0);
  return (e * (precos?.entradaUsd1m || 0) + s * (precos?.saidaUsd1m || 0)) / 1_000_000;
}

// Pior caso de UMA chamada: entrada estimada + saída no teto configurado.
function estimarCustoChamadaUsd({ system, messages, tools, cfg } = {}) {
  return custoTokensUsd({
    tokensEntrada: estimarTokensEntrada({ system, messages, tools }),
    tokensSaida: cfg?.maxTokensSaida || 1000,
    precos: cfg?.precos,
  });
}

function precosChatConfigurados(cfg) {
  return (cfg?.precos?.entradaUsd1m || 0) > 0 && (cfg?.precos?.saidaUsd1m || 0) > 0;
}

// Config efetiva: linha ai_controle (painel) quando existe; env como
// fallback. controleDisponivel=false quando a tabela/RPC não responde —
// nesse estado o chamador deve fechar o gate (fail-closed).
async function carregarConfigEfetiva(supabase, env = process.env) {
  try {
    const { data, error } = await supabase
      .from('ai_controle').select('*').eq('id', 1).maybeSingle();
    if (error) throw error;
    if (data) return { cfg: configDeLinhaControle(data), fonte: 'painel', controleDisponivel: true, linha: data };
    return { cfg: lerConfigEstruturaIA(env), fonte: 'env', controleDisponivel: true, linha: null };
  } catch {
    return { cfg: lerConfigEstruturaIA(env), fonte: 'env', controleDisponivel: false, linha: null };
  }
}

async function reservar(supabase, { empresaId, usuarioId, superficie, tipo, custoEstimadoUsd = 0, vozMinutos = 0, expiraMinutos = 15, correlationId = null, cfg }) {
  const { data, error } = await supabase.rpc('ai_reservar_uso', {
    p_empresa_id: empresaId || null,
    p_usuario_id: usuarioId || null,
    p_superficie: superficie,
    p_tipo: tipo,
    p_custo_estimado_usd: custoEstimadoUsd,
    p_teto_global_usd: cfg.tetoMensalUsd,
    p_quota_chat_dia: cfg.quotas.chat_mensagens_dia,
    p_quota_voz_minutos_mes: cfg.quotas.voz_minutos_mes,
    p_quota_voz_sessoes_dia: cfg.quotas.voz_sessoes_dia,
    p_voz_minutos_reservados: vozMinutos,
    p_expira_minutos: expiraMinutos,
    p_correlation_id: correlationId,
  });
  if (error) return { ok: false, codigo: CODIGOS.CONTROLE_INDISPONIVEL };
  return data || { ok: false, codigo: CODIGOS.CONTROLE_INDISPONIVEL };
}

async function finalizar(supabase, reservaId, { status = 'consumida', custoFinalUsd = null, tokensEntrada = null, tokensSaida = null, modelo = null, vozMinutosReais = null, detalhe = null } = {}) {
  if (!reservaId) return { ok: false, codigo: 'sem_reserva' };
  const { data, error } = await supabase.rpc('ai_finalizar_uso', {
    p_reserva_id: reservaId,
    p_status: status,
    p_custo_final_usd: custoFinalUsd,
    p_tokens_entrada: tokensEntrada,
    p_tokens_saida: tokensSaida,
    p_modelo: modelo,
    p_voz_minutos_reais: vozMinutosReais,
    p_detalhe: detalhe,
  });
  if (error) return { ok: false, codigo: CODIGOS.CONTROLE_INDISPONIVEL };
  return data || { ok: false, codigo: CODIGOS.CONTROLE_INDISPONIVEL };
}

// Guarda de uso para o orquestrador: reserva antes de cada chamada ao
// provedor e finaliza com o usage real. pago=false (fake) => custo 0, mas a
// reserva ainda conta para o ledger/quotas quando aplicável.
function criarGuardaUso({ supabase, cfg, empresaId, usuarioId, correlationId = null, pago = true, modelo = null }) {
  return {
    async antesDaChamada({ system, messages, tools }) {
      const estimado = pago ? estimarCustoChamadaUsd({ system, messages, tools, cfg }) : 0;
      const r = await reservar(supabase, {
        empresaId, usuarioId, superficie: 'chat', tipo: 'chat_chamada',
        custoEstimadoUsd: estimado, expiraMinutos: 10, correlationId, cfg,
      });
      if (!r.ok) return { ok: false, codigo: r.codigo || CODIGOS.CONTROLE_INDISPONIVEL };
      return { ok: true, reservaId: r.reserva_id, estimadoUsd: estimado };
    },
    async depoisDaChamada(reserva, usage) {
      if (!reserva?.reservaId) return;
      const entrada = usage?.prompt_tokens ?? usage?.input_tokens ?? null;
      const saida = usage?.completion_tokens ?? usage?.output_tokens ?? null;
      if (!pago) {
        await finalizar(supabase, reserva.reservaId, { custoFinalUsd: 0, tokensEntrada: entrada, tokensSaida: saida, modelo, detalhe: 'sem_custo' });
        return;
      }
      if (entrada === null && saida === null) {
        // Sem usage do provedor: cobra a estimativa reservada (conservador).
        await finalizar(supabase, reserva.reservaId, { custoFinalUsd: reserva.estimadoUsd, modelo, detalhe: 'usage_ausente_cobrada_estimativa' });
        return;
      }
      await finalizar(supabase, reserva.reservaId, {
        custoFinalUsd: custoTokensUsd({ tokensEntrada: entrada || 0, tokensSaida: saida || 0, precos: cfg.precos }),
        tokensEntrada: entrada, tokensSaida: saida, modelo,
      });
    },
    async liberar(reserva, detalhe = 'chamada_falhou') {
      if (!reserva?.reservaId) return;
      await finalizar(supabase, reserva.reservaId, { status: 'liberada', detalhe });
    },
  };
}

module.exports = {
  CODIGOS, MENSAGENS,
  estimarTokensEntrada, custoTokensUsd, estimarCustoChamadaUsd, precosChatConfigurados,
  carregarConfigEfetiva, reservar, finalizar, criarGuardaUso,
};
