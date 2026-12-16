'use strict';

// Estrutura IA (app + plataforma) — gates de ativação, custo e piloto.
//
// Estado padrão: TUDO FECHADO. Implantar este código não liga IA, não chama
// provedor e não gera gasto. Para abrir uma superfície é preciso, ao mesmo
// tempo: AI_ENABLED=true, teto mensal > 0, empresa dentro do piloto (quando
// a lista está preenchida) e, para voz, AI_VOICE_ENABLED=true + URL válida.
//
// Variáveis de ambiente (nenhuma é segredo; valores nunca são devolvidos ao
// cliente, exceto quotas e o motivo seguro em pt-BR):
//   AI_ENABLED                    kill-switch global ('true' liga; resto fecha)
//   AI_MONTHLY_BUDGET_USD         teto mensal em USD; 0/ausente/inválido = fechado
//   AI_VOICE_ENABLED              liga a superfície de voz ('true')
//   AI_VOICE_WS_URL               ws:// ou wss:// do serviço de voz (VPS)
//   AI_PILOT_COMPANY_IDS          ids de empresas do piloto, separados por vírgula;
//                                 vazio = sem restrição de piloto (todas)
//   AI_CHAT_QUOTA_MESSAGES_DAY    mensagens de chat/dia por empresa (padrão 200)
//   AI_VOICE_QUOTA_MINUTES_MONTH  minutos de voz/mês por empresa (padrão 120)
//   AI_VOICE_QUOTA_SESSIONS_DAY   sessões de voz/dia por empresa (padrão 30)
//   AI_VOICE_SESSION_MAX_MINUTES  duração máxima de uma sessão (padrão 10)
//   AI_PRICE_INPUT_USD_PER_1M     preço de entrada do modelo (USD/1M tokens)
//   AI_PRICE_OUTPUT_USD_PER_1M    preço de saída do modelo (USD/1M tokens)
//   AI_VOICE_PRICE_USD_PER_MINUTE preço legado da voz (USD/minuto); só vale
//                                 se nenhum componente abaixo estiver > 0
//   AI_VOICE_PRICE_MODEL_USD_PER_MINUTE        modelo de linguagem na voz
//   AI_VOICE_PRICE_STT_USD_PER_MINUTE          transcrição (speech-to-text)
//   AI_VOICE_PRICE_TTS_USD_PER_MINUTE          síntese de voz (text-to-speech)
//   AI_VOICE_PRICE_TELEPHONY_USD_PER_MINUTE    telefonia (0 se só internet)
//   AI_VOICE_PRICE_INFRA_USD_PER_MINUTE        VPS/processamento/armazenamento/tráfego
//   AI_VOICE_ZERO_COST_CONFIRMED  'true' só se o custo total for realmente 0
//                                 (inclusive infraestrutura alocada em outro lugar)
//   AI_MONTHLY_BUDGET_COMPANY_USD teto mensal padrão por empresa; 0 = sem
//                                 teto individual (vale só o global)
//   AI_MAX_OUTPUT_TOKENS          teto de tokens de saída por chamada (1000)
//
// A linha ai_controle (migration 113), editável no painel super-admin, é a
// fonte da verdade quando existe; env é o fallback antes da migration.
//
// Módulo puro (sem express/banco/rede) para ser testável isolado.

const QUOTAS_PADRAO = Object.freeze({
  chat_mensagens_dia: 200,
  voz_minutos_mes: 120,
  voz_sessoes_dia: 30,
  voz_duracao_max_minutos: 10,
});

function lerBooleano(valor) {
  if (typeof valor !== 'string') return false;
  return ['true', '1', 'sim', 'on'].includes(valor.trim().toLowerCase());
}

// Número >= 0; ausente/inválido/negativo vira `padrao` (fail-closed quando o
// padrão é 0, como no teto de gasto).
function lerNumero(valor, padrao) {
  if (valor === undefined || valor === null || String(valor).trim() === '') return padrao;
  const n = Number(String(valor).trim().replace(',', '.'));
  if (!Number.isFinite(n) || n < 0) return padrao;
  return n;
}

function lerInteiro(valor, padrao) {
  return Math.floor(lerNumero(valor, padrao));
}

function lerAllowlist(valor) {
  if (typeof valor !== 'string') return [];
  return [...new Set(valor.split(',').map((s) => s.trim()).filter(Boolean))];
}

function urlWsValida(valor) {
  if (typeof valor !== 'string' || !valor.trim()) return null;
  try {
    const u = new URL(valor.trim());
    if (u.protocol !== 'ws:' && u.protocol !== 'wss:') return null;
    // URL de voz não pode carregar credencial embutida.
    if (u.username || u.password) return null;
    return u.toString();
  } catch {
    return null;
  }
}

// Custo de voz por componente: modelo, STT, TTS, telefonia e
// infraestrutura/tráfego. Modelo local/gratuito não zera a conta: VPS,
// processamento, armazenamento e tráfego entram em infraestrutura.
// O preço único legado só vale quando nenhum componente foi configurado.
function precosComComponentesVoz(precos) {
  const componentes = {
    modelo: Math.max(0, Number(precos?.vozComponentes?.modelo) || 0),
    stt: Math.max(0, Number(precos?.vozComponentes?.stt) || 0),
    tts: Math.max(0, Number(precos?.vozComponentes?.tts) || 0),
    telefonia: Math.max(0, Number(precos?.vozComponentes?.telefonia) || 0),
    infraestrutura: Math.max(0, Number(precos?.vozComponentes?.infraestrutura) || 0),
  };
  const soma = Object.values(componentes).reduce((a, b) => a + b, 0);
  return {
    entradaUsd1m: Math.max(0, Number(precos?.entradaUsd1m) || 0),
    saidaUsd1m: Math.max(0, Number(precos?.saidaUsd1m) || 0),
    vozComponentes: componentes,
    vozLegadoUsdMinuto: Math.max(0, Number(precos?.vozLegadoUsdMinuto) || 0),
    vozUsdMinuto: soma > 0 ? soma : Math.max(0, Number(precos?.vozLegadoUsdMinuto) || 0),
  };
}

function lerConfigEstruturaIA(env = process.env) {
  const e = env || {};
  return {
    habilitada: lerBooleano(e.AI_ENABLED),
    tetoMensalUsd: lerNumero(e.AI_MONTHLY_BUDGET_USD, 0),
    tetoMensalEmpresaUsd: lerNumero(e.AI_MONTHLY_BUDGET_COMPANY_USD, 0),
    vozCustoZeroConfirmado: lerBooleano(e.AI_VOICE_ZERO_COST_CONFIRMED),
    vozHabilitada: lerBooleano(e.AI_VOICE_ENABLED),
    vozWsUrl: urlWsValida(e.AI_VOICE_WS_URL),
    empresasPiloto: lerAllowlist(e.AI_PILOT_COMPANY_IDS),
    quotas: {
      chat_mensagens_dia: lerInteiro(e.AI_CHAT_QUOTA_MESSAGES_DAY, QUOTAS_PADRAO.chat_mensagens_dia),
      voz_minutos_mes: lerInteiro(e.AI_VOICE_QUOTA_MINUTES_MONTH, QUOTAS_PADRAO.voz_minutos_mes),
      voz_sessoes_dia: lerInteiro(e.AI_VOICE_QUOTA_SESSIONS_DAY, QUOTAS_PADRAO.voz_sessoes_dia),
      voz_duracao_max_minutos: lerInteiro(e.AI_VOICE_SESSION_MAX_MINUTES, QUOTAS_PADRAO.voz_duracao_max_minutos),
    },
    precos: precosComComponentesVoz({
      entradaUsd1m: lerNumero(e.AI_PRICE_INPUT_USD_PER_1M, 0),
      saidaUsd1m: lerNumero(e.AI_PRICE_OUTPUT_USD_PER_1M, 0),
      vozLegadoUsdMinuto: lerNumero(e.AI_VOICE_PRICE_USD_PER_MINUTE, 0),
      vozComponentes: {
        modelo: lerNumero(e.AI_VOICE_PRICE_MODEL_USD_PER_MINUTE, 0),
        stt: lerNumero(e.AI_VOICE_PRICE_STT_USD_PER_MINUTE, 0),
        tts: lerNumero(e.AI_VOICE_PRICE_TTS_USD_PER_MINUTE, 0),
        telefonia: lerNumero(e.AI_VOICE_PRICE_TELEPHONY_USD_PER_MINUTE, 0),
        infraestrutura: lerNumero(e.AI_VOICE_PRICE_INFRA_USD_PER_MINUTE, 0),
      },
    }),
    maxTokensSaida: Math.max(1, lerInteiro(e.AI_MAX_OUTPUT_TOKENS, 1000)),
  };
}

function normalizarSuperficie(superficie) {
  const s = String(superficie || 'chat').trim().toLowerCase();
  if (s === 'chat' || s === 'texto') return 'chat';
  if (s === 'voz' || s === 'voice') return 'voz';
  return null;
}

const MOTIVOS = Object.freeze({
  ok: null,
  superficie_invalida: 'Superfície de IA inválida.',
  ia_desligada: 'O assistente está desligado no momento. As demais funções do sistema seguem normais.',
  orcamento_fechado: 'O assistente está aguardando ativação. As demais funções do sistema seguem normais.',
  empresa_fora_do_piloto: 'O assistente ainda não está disponível para a sua empresa.',
  voz_desligada: 'A conversa por voz está em preparação e ainda não foi liberada.',
  voz_sem_url: 'A conversa por voz está em preparação e ainda não foi liberada.',
  quota_zerada: 'O limite de uso do assistente está zerado no momento.',
});

// Avalia se a IA pode ser usada. Nunca devolve teto, URL, allowlist ou
// qualquer segredo — só permitido/código/motivo seguro/quotas.
// Super admin ignora apenas a restrição de piloto; kill-switch, teto e
// voz desligada valem para todos, sem exceção.
function avaliarGateIA({ empresaId = null, superficie = 'chat', isSuperAdmin = false, env = process.env, cfg = null } = {}) {
  cfg = cfg || lerConfigEstruturaIA(env);
  const sup = normalizarSuperficie(superficie);
  const resultado = (permitido, codigo) => ({
    permitido,
    codigo,
    motivo: MOTIVOS[codigo] || null,
    superficie: sup,
    quotas: { ...cfg.quotas },
  });

  if (!sup) return resultado(false, 'superficie_invalida');
  if (!cfg.habilitada) return resultado(false, 'ia_desligada');
  if (!(cfg.tetoMensalUsd > 0)) return resultado(false, 'orcamento_fechado');

  if (cfg.empresasPiloto.length > 0 && !isSuperAdmin) {
    const id = empresaId === null || empresaId === undefined ? '' : String(empresaId).trim();
    if (!id || !cfg.empresasPiloto.includes(id)) return resultado(false, 'empresa_fora_do_piloto');
  }

  if (sup === 'voz') {
    if (!cfg.vozHabilitada) return resultado(false, 'voz_desligada');
    if (!cfg.vozWsUrl) return resultado(false, 'voz_sem_url');
    if (cfg.quotas.voz_minutos_mes <= 0 || cfg.quotas.voz_sessoes_dia <= 0 || cfg.quotas.voz_duracao_max_minutos <= 0) {
      return resultado(false, 'quota_zerada');
    }
  } else if (cfg.quotas.chat_mensagens_dia <= 0) {
    return resultado(false, 'quota_zerada');
  }

  return resultado(true, 'ok');
}

// Resumo público para GET /ai/capabilities: estado do chat e da voz,
// motivo do gate e quotas. Sem teto, sem URL, sem allowlist.
function resumoEstruturaIA({ empresaId = null, isSuperAdmin = false, env = process.env, cfg = null } = {}) {
  const chat = avaliarGateIA({ empresaId, superficie: 'chat', isSuperAdmin, env, cfg });
  const voz = avaliarGateIA({ empresaId, superficie: 'voz', isSuperAdmin, env, cfg });
  return {
    chat: { permitido: chat.permitido, codigo: chat.codigo, motivo: chat.motivo },
    voz: {
      permitido: voz.permitido,
      codigo: voz.codigo,
      motivo: voz.motivo,
      estado: voz.permitido ? 'disponivel' : 'em_preparacao',
    },
    gate_motivo: chat.permitido ? null : chat.motivo,
    quotas: { ...chat.quotas },
  };
}

// Converte a linha ai_controle (painel super-admin) no mesmo formato do env.
// Valores inválidos viram fail-closed (0/false), nunca abrem o gate.
function configDeLinhaControle(row) {
  if (!row || typeof row !== 'object') return null;
  const num = (v) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : 0; };
  const inteiro = (v, padrao) => { const n = Math.floor(Number(v)); return Number.isFinite(n) && n >= 0 ? n : padrao; };
  return {
    habilitada: row.habilitada === true,
    tetoMensalUsd: num(row.teto_mensal_usd),
    tetoMensalEmpresaUsd: num(row.teto_mensal_empresa_usd),
    vozCustoZeroConfirmado: row.voz_custo_zero_confirmado === true,
    vozHabilitada: row.voz_habilitada === true,
    vozWsUrl: urlWsValida(row.voz_ws_url),
    empresasPiloto: Array.isArray(row.empresas_piloto)
      ? [...new Set(row.empresas_piloto.map((x) => String(x).trim()).filter(Boolean))] : [],
    quotas: {
      chat_mensagens_dia: inteiro(row.chat_mensagens_dia, QUOTAS_PADRAO.chat_mensagens_dia),
      voz_minutos_mes: inteiro(row.voz_minutos_mes, QUOTAS_PADRAO.voz_minutos_mes),
      voz_sessoes_dia: inteiro(row.voz_sessoes_dia, QUOTAS_PADRAO.voz_sessoes_dia),
      voz_duracao_max_minutos: inteiro(row.voz_duracao_max_minutos, QUOTAS_PADRAO.voz_duracao_max_minutos),
    },
    precos: precosComComponentesVoz({
      entradaUsd1m: num(row.preco_entrada_usd_1m),
      saidaUsd1m: num(row.preco_saida_usd_1m),
      vozLegadoUsdMinuto: num(row.preco_voz_usd_minuto),
      vozComponentes: {
        modelo: num(row.preco_voz_modelo_usd_minuto),
        stt: num(row.preco_voz_stt_usd_minuto),
        tts: num(row.preco_voz_tts_usd_minuto),
        telefonia: num(row.preco_voz_telefonia_usd_minuto),
        infraestrutura: num(row.preco_voz_infraestrutura_usd_minuto),
      },
    }),
    maxTokensSaida: Math.max(1, inteiro(row.max_tokens_saida, 1000)),
  };
}

module.exports = {
  configDeLinhaControle,
  precosComComponentesVoz,
  QUOTAS_PADRAO,
  lerConfigEstruturaIA,
  avaliarGateIA,
  resumoEstruturaIA,
};
