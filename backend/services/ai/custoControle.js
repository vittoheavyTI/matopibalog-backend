'use strict';

// Controle real de custos/quotas da IA (migration 113).
//
// Garantia: NENHUMA chamada paga acontece sem reserva atômica prévia no
// Postgres (ai_reservar_uso, lock por mês/empresa). A reserva estima o pior
// caso da chamada (entrada estimada + teto de saída); ao final, o custo real
// do usage do provedor substitui a estimativa no ledger. Sem usage, cobra a
// estimativa (conservador). Expiração NUNCA apaga compromisso incerto
// (migration 115): reservada expirada e incerta seguem comprometendo teto e
// quotas pela estimativa até finalização comprovada ou reconciliação
// auditada. Se o controle estiver indisponível (migration não aplicada/erro),
// o gate fecha — provedor pago nunca roda sem teto garantido.
//
// Sem provedor pago (mode fake/disabled) o custo é 0, mas as quotas de
// mensagens/sessões/minutos continuam contadas no ledger persistente.

const { lerConfigEstruturaIA, configDeLinhaControle } = require('./estruturaConfig');

const CODIGOS = Object.freeze({
  TETO: 'teto_mensal_atingido',
  TETO_EMPRESA: 'teto_empresa_atingido',
  QUOTA_CHAT: 'quota_chat_atingida',
  QUOTA_SESSOES: 'quota_sessoes_atingida',
  QUOTA_VOZ_MINUTOS: 'quota_voz_minutos_atingida',
  CONTROLE_INDISPONIVEL: 'controle_custos_indisponivel',
  PRECOS: 'precos_nao_configurados',
});

const MENSAGENS = Object.freeze({
  [CODIGOS.TETO]: 'O limite mensal do assistente foi atingido. As demais funções do sistema seguem normais.',
  [CODIGOS.TETO_EMPRESA]: 'O limite mensal do assistente para a sua empresa foi atingido. As demais funções do sistema seguem normais.',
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

const COMPONENTES_CUSTO = Object.freeze(['modelo', 'stt', 'tts', 'telefonia', 'infraestrutura']);

// Voz só abre com custo total configurado por componente (ou legado) ou
// com confirmação explícita de custo zero — modelo local/gratuito ainda
// tem VPS/processamento/armazenamento/tráfego em infraestrutura.
function precosVozConfigurados(cfg) {
  return (cfg?.precos?.vozUsdMinuto || 0) > 0 || cfg?.vozCustoZeroConfirmado === true;
}

// Breakdown estimado/final de uma sessão de voz por componente. Com preço
// legado (sem componentes), o total fica em infraestrutura? Não: fica como
// não discriminado no painel — aqui devolve null para não inventar rateio.
function custoVozComponentesUsd(cfg, minutos) {
  const componentes = cfg?.precos?.vozComponentes || {};
  const soma = COMPONENTES_CUSTO.reduce((a, c) => a + (Number(componentes[c]) || 0), 0);
  if (!(soma > 0)) return null;
  const m = Math.max(0, Number(minutos) || 0);
  return Object.fromEntries(COMPONENTES_CUSTO.map((c) => [c, (Number(componentes[c]) || 0) * m]));
}

function componentesModeloUsd(valorUsd) {
  return { modelo: Math.max(0, Number(valorUsd) || 0), stt: 0, tts: 0, telefonia: 0, infraestrutura: 0 };
}

// Grava o breakdown no ledger (migration 115). O total reservado/final é a
// garantia financeira; o breakdown é o detalhe contábil. Falha aqui é
// registrada e aparece como não discriminado no painel, sem liberar nada.
async function registrarComponentes(supabase, reservaId, campo, componentes) {
  if (!reservaId || !componentes || typeof supabase?.from !== 'function') return { ok: false };
  try {
    const { error } = await supabase.from('ai_usage_reservations')
      .update({ [campo]: componentes }).eq('id', reservaId);
    if (error) throw error;
    return { ok: true };
  } catch {
    console.error('[ai:custo] breakdown por componente nao gravado', { reserva_id: reservaId, campo });
    return { ok: false };
  }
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

const espera = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Finalização com retry curto: falha transitória de gravação não pode
// transformar custo cobrado em reserva esquecida.
async function finalizarComRetry(supabase, reservaId, args = {}, { tentativas = 3, atrasoMs = 150 } = {}) {
  let ultimo = { ok: false, codigo: CODIGOS.CONTROLE_INDISPONIVEL };
  for (let i = 0; i < Math.max(1, tentativas); i += 1) {
    ultimo = await finalizar(supabase, reservaId, args);
    if (ultimo.ok) return ultimo;
    if (i + 1 < tentativas && atrasoMs > 0) await espera(atrasoMs * (i + 1));
  }
  return ultimo;
}

// Marca a reserva como incerta (migration 115): continua comprometendo o
// orçamento até reconciliação. Se até marcar falhar, registra incidente no
// log e a reserva permanece 'reservada' — que, após a 115, também conta
// mesmo expirada. Nunca silêncio.
async function marcarIncerta(supabase, reservaId, motivo = 'finalizacao_falhou', { tentativas = 3, atrasoMs = 150 } = {}) {
  if (!reservaId) return { ok: false, codigo: 'sem_reserva' };
  let ultimo = { ok: false, codigo: CODIGOS.CONTROLE_INDISPONIVEL };
  for (let i = 0; i < Math.max(1, tentativas); i += 1) {
    const { data, error } = await supabase.rpc('ai_marcar_reserva_incerta', {
      p_reserva_id: reservaId, p_motivo: motivo,
    });
    ultimo = error ? { ok: false, codigo: CODIGOS.CONTROLE_INDISPONIVEL } : (data || ultimo);
    if (ultimo.ok) return ultimo;
    if (i + 1 < tentativas && atrasoMs > 0) await espera(atrasoMs * (i + 1));
  }
  console.error('[ai:custo] reserva incerta nao marcada; segue comprometendo como reservada', {
    reserva_id: reservaId, motivo,
  });
  return ultimo;
}

// Erro comprovadamente pré-cobrança pode liberar a reserva. Timeout, rede,
// 5xx e resposta inválida são ambíguos (o provedor pode ter cobrado):
// nunca liberam — marcam incerta.
const ERROS_PRE_COBRANCA = new Set(['DISABLED', 'NOT_CONFIGURED', 'RATE_LIMIT', 'BUDGET_EXCEEDED']);
function erroPreCobrancaComprovado(err) {
  return ERROS_PRE_COBRANCA.has(err?.code);
}

// Resumo puro do painel: incerta e reservada expirada contam como
// comprometido (incerto), nunca somem do teto/restante.
function resumirLinhasIA(linhas, { tetoMensalUsd = 0, agora = Date.now() } = {}) {
  const mes = { consumido_usd: 0, reservado_usd: 0, incerto_usd: 0, incertas: 0, componentes: { modelo: 0, stt: 0, tts: 0, telefonia: 0, infraestrutura: 0, nao_discriminado: 0 }, chamadas: 0, mensagens_hoje: 0, sessoes_voz_hoje: 0, minutos_voz_mes: 0, tokens_entrada: 0, tokens_saida: 0 };
  const hojeSP = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date(agora));
  const porEmpresa = new Map();
  for (const l of linhas || []) {
    if (!['consumida', 'reservada', 'incerta'].includes(l.status)) continue;
    const expirada = l.status === 'reservada' && new Date(l.expira_em).getTime() <= agora;
    const incerta = l.status === 'incerta' || expirada;
    const valor = l.status === 'consumida'
      ? Number(l.custo_final_usd ?? l.custo_estimado_usd) || 0
      : Number(l.custo_estimado_usd) || 0;
    if (l.status === 'consumida') mes.consumido_usd += valor;
    else if (incerta) { mes.incerto_usd += valor; mes.incertas += 1; }
    else mes.reservado_usd += valor;
    const breakdown = l.componentes_finais || l.componentes_estimados;
    if (breakdown && typeof breakdown === 'object') {
      let somaBreakdown = 0;
      for (const c of COMPONENTES_CUSTO) {
        const v = Number(breakdown[c]) || 0;
        mes.componentes[c] += v;
        somaBreakdown += v;
      }
      // Diferença entre total e breakdown nunca some: não discriminado.
      mes.componentes.nao_discriminado += Math.max(0, valor - somaBreakdown);
    } else {
      mes.componentes.nao_discriminado += valor;
    }
    if (l.tipo === 'chat_chamada') mes.chamadas += 1;
    const dia = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date(l.criada_em));
    if (l.tipo === 'chat_mensagem' && dia === hojeSP) mes.mensagens_hoje += 1;
    if (l.tipo === 'voz_sessao') {
      if (dia === hojeSP) mes.sessoes_voz_hoje += 1;
      mes.minutos_voz_mes += Number(l.status === 'consumida' ? (l.voz_minutos_reais ?? l.voz_minutos_reservados) : l.voz_minutos_reservados) || 0;
    }
    mes.tokens_entrada += l.tokens_entrada || 0;
    mes.tokens_saida += l.tokens_saida || 0;
    const chave = l.empresa_id || 'plataforma';
    const agg = porEmpresa.get(chave) || { empresa_id: l.empresa_id, consumido_usd: 0, reservado_usd: 0, incerto_usd: 0, chamadas: 0, minutos_voz: 0 };
    if (l.status === 'consumida') agg.consumido_usd += valor;
    else if (incerta) agg.incerto_usd += valor;
    else agg.reservado_usd += valor;
    if (l.tipo === 'chat_chamada') agg.chamadas += 1;
    if (l.tipo === 'voz_sessao') agg.minutos_voz += Number(l.status === 'consumida' ? (l.voz_minutos_reais ?? l.voz_minutos_reservados) : l.voz_minutos_reservados) || 0;
    porEmpresa.set(chave, agg);
  }
  mes.comprometido_usd = mes.consumido_usd + mes.reservado_usd + mes.incerto_usd;
  mes.restante_usd = Math.max(0, tetoMensalUsd - mes.comprometido_usd);
  return { mes, porEmpresa: [...porEmpresa.values()] };
}

// Guarda de uso para o orquestrador: reserva antes de cada chamada ao
// provedor e finaliza com o usage real. pago=false (fake) => custo 0, mas a
// reserva ainda conta para o ledger/quotas quando aplicável.
function criarGuardaUso({ supabase, cfg, empresaId, usuarioId, correlationId = null, pago = true, modelo = null, atrasoRetryMs = 150 }) {
  return {
    async antesDaChamada({ system, messages, tools }) {
      const estimado = pago ? estimarCustoChamadaUsd({ system, messages, tools, cfg }) : 0;
      const r = await reservar(supabase, {
        empresaId, usuarioId, superficie: 'chat', tipo: 'chat_chamada',
        custoEstimadoUsd: estimado, expiraMinutos: 10, correlationId, cfg,
      });
      if (!r.ok) return { ok: false, codigo: r.codigo || CODIGOS.CONTROLE_INDISPONIVEL };
      await registrarComponentes(supabase, r.reserva_id, 'componentes_estimados', componentesModeloUsd(estimado));
      return { ok: true, reservaId: r.reserva_id, estimadoUsd: estimado };
    },
    async depoisDaChamada(reserva, usage) {
      if (!reserva?.reservaId) return { ok: false, codigo: 'sem_reserva' };
      const entrada = usage?.prompt_tokens ?? usage?.input_tokens ?? null;
      const saida = usage?.completion_tokens ?? usage?.output_tokens ?? null;
      let args;
      if (!pago) {
        args = { custoFinalUsd: 0, tokensEntrada: entrada, tokensSaida: saida, modelo, detalhe: 'sem_custo' };
      } else if (entrada === null && saida === null) {
        // Sem usage do provedor: cobra a estimativa reservada (conservador).
        args = { custoFinalUsd: reserva.estimadoUsd, modelo, detalhe: 'usage_ausente_cobrada_estimativa' };
      } else {
        args = {
          custoFinalUsd: custoTokensUsd({ tokensEntrada: entrada || 0, tokensSaida: saida || 0, precos: cfg.precos }),
          tokensEntrada: entrada, tokensSaida: saida, modelo,
        };
      }
      const fim = await finalizarComRetry(supabase, reserva.reservaId, args, { atrasoMs: atrasoRetryMs });
      if (fim.ok) {
        await registrarComponentes(supabase, reserva.reservaId, 'componentes_finais', componentesModeloUsd(args.custoFinalUsd));
        return { ok: true, status: fim.status };
      }
      // Resposta já recebida/cobrança possível: nunca liberar nem sumir.
      console.error('[ai:custo] finalizacao falhou apos resposta do provedor; reserva incerta', {
        reserva_id: reserva.reservaId, codigo: fim.codigo || null,
      });
      const marcada = await marcarIncerta(supabase, reserva.reservaId, 'finalizacao_falhou_apos_resposta', { atrasoMs: atrasoRetryMs });
      return { ok: false, incerta: true, marcada: marcada.ok === true, codigo: fim.codigo };
    },
    async marcarIncerta(reserva, motivo = 'erro_ambiguo_provedor') {
      if (!reserva?.reservaId) return { ok: false, codigo: 'sem_reserva' };
      return marcarIncerta(supabase, reserva.reservaId, motivo, { atrasoMs: atrasoRetryMs });
    },
    // Só para erro comprovadamente pré-cobrança (ver erroPreCobrancaComprovado).
    async liberar(reserva, detalhe = 'chamada_falhou_pre_cobranca') {
      if (!reserva?.reservaId) return { ok: false, codigo: 'sem_reserva' };
      return finalizarComRetry(supabase, reserva.reservaId, { status: 'liberada', detalhe }, { atrasoMs: atrasoRetryMs });
    },
  };
}

module.exports = {
  CODIGOS, MENSAGENS,
  estimarTokensEntrada, custoTokensUsd, estimarCustoChamadaUsd, precosChatConfigurados,
  carregarConfigEfetiva, reservar, finalizar, finalizarComRetry, marcarIncerta,
  erroPreCobrancaComprovado, resumirLinhasIA, criarGuardaUso,
  COMPONENTES_CUSTO, precosVozConfigurados, custoVozComponentesUsd, registrarComponentes,
};
