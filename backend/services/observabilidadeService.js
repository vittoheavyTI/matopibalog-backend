'use strict';

// Observabilidade Fase 1 (Ver): erro 5xx, exceção e lentidão viram incidente
// em public.system_incidents (migration 102), visível no painel Saúde da
// Operação, com alerta por e-mail antes de o cliente ligar.
//
// Travas:
// - Fail-open: registrar incidente nunca derruba nem atrasa a operação.
// - Sem segredo: mensagem redigida (token/senha/CPF/e-mail) e truncada.
// - Alerta fail-closed: só sai com EMAIL_ENVIO_HABILITADO + RESEND_API_KEY +
//   OBS_ALERT_EMAILS configurados (emailService); sem isso fica registrado
//   como sem_configuracao no próprio incidente — nunca finge que avisou.
// - Anti-ruído: mesmo fingerprint alerta no máximo 1x por janela
//   (OBS_ALERT_THROTTLE_MIN, padrão 15 min); lentidão não alerta por e-mail.

const crypto = require('crypto');

const JANELA_ALERTA_MS_PADRAO = 15 * 60 * 1000;
const ultimosAlertas = new Map(); // fingerprint -> epoch ms (por instância)
let avisouTabelaAusente = false;

function redigirMensagem(texto) {
  let msg = String(texto == null ? '' : texto);
  msg = msg.replace(/(bearer\s+)[A-Za-z0-9._-]+/gi, '$1[redigido]');
  msg = msg.replace(/((?:senha|password|token|secret|api[_-]?key|authorization)\s*[:=]\s*)\S+/gi, '$1[redigido]');
  msg = msg.replace(/\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/g, '[cpf redigido]');
  msg = msg.replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '[e-mail redigido]');
  msg = msg.replace(/\s+/g, ' ').trim();
  return (msg || 'Erro sem mensagem').slice(0, 500);
}

function normalizarPath(path) {
  return String(path || '/')
    .split('?')[0]
    .replace(/[0-9a-f]{8}-[0-9a-f-]{27,}/gi, ':id')
    .replace(/\/\d+(?=\/|$)/g, '/:id')
    .slice(0, 300);
}

function fingerprintDe({ kind, method, path, statusCode }) {
  const base = [kind, method || '-', normalizarPath(path), statusCode || '-'].join('|');
  return crypto.createHash('sha256').update(base).digest('hex').slice(0, 32);
}

function severidadeDe({ kind, statusCode }) {
  if (kind === 'excecao') return 'critica';
  if (kind === 'lentidao') return 'media';
  if (kind === 'teste') return 'media';
  return statusCode >= 500 ? 'alta' : 'media';
}

function destinatariosAlerta(env = process.env) {
  return String(env.OBS_ALERT_EMAILS || '')
    .split(',')
    .map((e) => e.trim())
    .filter((e) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e));
}

function montarIncidente(entrada = {}) {
  const kind = entrada.kind || 'erro_5xx';
  const statusCode = entrada.statusCode != null ? Number(entrada.statusCode) : null;
  return {
    fingerprint: fingerprintDe({ kind, method: entrada.method, path: entrada.path, statusCode }),
    severity: entrada.severity || severidadeDe({ kind, statusCode }),
    source: entrada.source || 'api',
    kind,
    method: entrada.method ? String(entrada.method).slice(0, 10) : null,
    path: entrada.path ? normalizarPath(entrada.path) : null,
    status_code: statusCode,
    empresa_id: entrada.empresaId || null,
    actor_user_id: entrada.actorUserId || null,
    correlation_id: entrada.correlationId ? String(entrada.correlationId).slice(0, 100) : null,
    message: redigirMensagem(entrada.message),
    duration_ms: entrada.durationMs != null ? Math.max(0, Math.round(entrada.durationMs)) : null,
    status: 'aberto',
  };
}

async function tentarAlerta(incidente, { env = process.env, enviarEmail = null, agora = Date.now() } = {}) {
  if (incidente.kind === 'lentidao') {
    return { alert_status: 'suprimido', alert_detail: 'Lentidão não alerta por e-mail (anti-ruído).' };
  }
  const janela = Math.max(1, Number(env.OBS_ALERT_THROTTLE_MIN) || 15) * 60 * 1000;
  const ultimo = ultimosAlertas.get(incidente.fingerprint) || 0;
  if (agora - ultimo < janela) {
    return { alert_status: 'suprimido', alert_detail: 'Alerta igual já enviado na janela de anti-ruído.' };
  }
  const para = destinatariosAlerta(env);
  if (para.length === 0) {
    return { alert_status: 'sem_configuracao', alert_detail: 'OBS_ALERT_EMAILS não configurado no servidor.' };
  }
  const enviar = enviarEmail || require('./emailService').enviarEmail;
  const assunto = `[Matopiba Log] Incidente ${incidente.severity}: ${incidente.method || ''} ${incidente.path || incidente.kind}`.trim();
  const texto = [
    `Incidente ${incidente.severity} no Matopiba Log (${incidente.kind}).`,
    `Rota: ${incidente.method || '-'} ${incidente.path || '-'}`,
    `Status: ${incidente.status_code || '-'}`,
    `Mensagem: ${incidente.message}`,
    incidente.empresa_id ? `Empresa afetada: ${incidente.empresa_id}` : 'Empresa afetada: não identificada (falha global ou sem tenant).',
    'Detalhes no painel Saúde da Operação.',
  ].join('\n');
  let enviados = 0;
  let ultimoMotivo = null;
  for (const destinatario of para) {
    const r = await enviar({ para: destinatario, assunto, texto }, { env });
    if (r && r.enviado) enviados += 1;
    else ultimoMotivo = (r && r.motivo) || 'erro_envio';
  }
  if (enviados > 0) {
    ultimosAlertas.set(incidente.fingerprint, agora);
    return { alert_status: 'enviado', alert_detail: `Alerta enviado para ${enviados} destinatário(s).`, alerted_at: new Date(agora).toISOString() };
  }
  const semConfig = ['desabilitado', 'sem_api_key', 'sem_remetente'].includes(ultimoMotivo);
  return {
    alert_status: semConfig ? 'sem_configuracao' : 'erro',
    alert_detail: `Alerta não enviado: ${ultimoMotivo || 'erro_envio'}.`,
  };
}

// Registra o incidente e tenta alertar. Nunca lança.
async function registrarIncidente(entrada, deps = {}) {
  const incidente = montarIncidente(entrada);
  try {
    const alerta = await tentarAlerta(incidente, deps);
    Object.assign(incidente, alerta);
  } catch (err) {
    incidente.alert_status = 'erro';
    incidente.alert_detail = `Falha ao alertar: ${redigirMensagem(err && err.message)}`;
  }
  try {
    const client = deps.supabase || require('../config/supabase');
    const { data, error } = await client
      .from('system_incidents')
      .insert(incidente)
      .select('id, created_at')
      .single();
    if (error) throw error;
    return { registrado: true, id: data && data.id, incidente };
  } catch (err) {
    if (!avisouTabelaAusente) {
      avisouTabelaAusente = true;
      console.warn('[observabilidade] insert falhou (migration 102 aplicada?):', err && err.message);
    }
    return { registrado: false, motivo: err && err.message, incidente };
  }
}

module.exports = {
  redigirMensagem,
  normalizarPath,
  fingerprintDe,
  severidadeDe,
  destinatariosAlerta,
  montarIncidente,
  tentarAlerta,
  registrarIncidente,
  _ultimosAlertas: ultimosAlertas,
  JANELA_ALERTA_MS_PADRAO,
};
