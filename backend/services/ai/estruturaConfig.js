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

function lerConfigEstruturaIA(env = process.env) {
  const e = env || {};
  return {
    habilitada: lerBooleano(e.AI_ENABLED),
    tetoMensalUsd: lerNumero(e.AI_MONTHLY_BUDGET_USD, 0),
    vozHabilitada: lerBooleano(e.AI_VOICE_ENABLED),
    vozWsUrl: urlWsValida(e.AI_VOICE_WS_URL),
    empresasPiloto: lerAllowlist(e.AI_PILOT_COMPANY_IDS),
    quotas: {
      chat_mensagens_dia: lerInteiro(e.AI_CHAT_QUOTA_MESSAGES_DAY, QUOTAS_PADRAO.chat_mensagens_dia),
      voz_minutos_mes: lerInteiro(e.AI_VOICE_QUOTA_MINUTES_MONTH, QUOTAS_PADRAO.voz_minutos_mes),
      voz_sessoes_dia: lerInteiro(e.AI_VOICE_QUOTA_SESSIONS_DAY, QUOTAS_PADRAO.voz_sessoes_dia),
      voz_duracao_max_minutos: lerInteiro(e.AI_VOICE_SESSION_MAX_MINUTES, QUOTAS_PADRAO.voz_duracao_max_minutos),
    },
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
function avaliarGateIA({ empresaId = null, superficie = 'chat', isSuperAdmin = false, env = process.env } = {}) {
  const cfg = lerConfigEstruturaIA(env);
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
function resumoEstruturaIA({ empresaId = null, isSuperAdmin = false, env = process.env } = {}) {
  const chat = avaliarGateIA({ empresaId, superficie: 'chat', isSuperAdmin, env });
  const voz = avaliarGateIA({ empresaId, superficie: 'voz', isSuperAdmin, env });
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

module.exports = {
  QUOTAS_PADRAO,
  lerConfigEstruturaIA,
  avaliarGateIA,
  resumoEstruturaIA,
};
