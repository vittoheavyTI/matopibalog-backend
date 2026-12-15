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
  // Lentidão é da rota, não do status: 200/403 lentos na mesma rota são o
  // mesmo problema e não podem virar dois incidentes/notificações.
  const statusBase = kind === 'lentidao' ? '-' : (statusCode || '-');
  const base = [kind, method || '-', normalizarPath(path), statusBase].join('|');
  return crypto.createHash('sha256').update(base).digest('hex').slice(0, 32);
}

function severidadeDe({ kind, statusCode }) {
  if (kind === 'excecao') return 'critica';
  if (kind === 'lentidao') return 'media';
  if (kind === 'teste') return 'media';
  return statusCode >= 500 ? 'alta' : 'media';
}

function destinatariosAlerta(env = process.env) {
  // Sem segredo novo: aceita OBS_ALERT_EMAILS ou, se já existir no ambiente,
  // um e-mail administrativo já configurado (ADMIN_EMAIL/EMAIL_ADMIN).
  return String(env.OBS_ALERT_EMAILS || env.ADMIN_EMAIL || env.EMAIL_ADMIN || '')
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


// Agrupa incidentes repetidos (mesmo fingerprint + status) para a lista não
// virar 27 linhas iguais de lentidão: 1 linha com ocorrências/primeira/última.
function agruparIncidentes(lista = []) {
  const grupos = new Map();
  for (const inc of lista) {
    const chave = inc.kind === 'lentidao'
      ? `lentidao|${inc.method || '-'}|${inc.path || '-'}|${inc.status}`
      : `${inc.fingerprint || inc.id}|${inc.status}`;
    const g = grupos.get(chave);
    if (!g) {
      grupos.set(chave, {
        ...inc,
        ocorrencias: 1,
        primeira_em: inc.created_at,
        ultima_em: inc.created_at,
        duracao_max_ms: inc.duration_ms ?? null,
        duracao_media_ms: inc.duration_ms ?? null,
        empresas_afetadas: inc.empresa_id ? [inc.empresa_id] : [],
      });
      continue;
    }
    g.ocorrencias += 1;
    if (inc.created_at < g.primeira_em) g.primeira_em = inc.created_at;
    if (inc.created_at > g.ultima_em) { g.ultima_em = inc.created_at; }
    if (inc.duration_ms != null) {
      g.duracao_max_ms = Math.max(g.duracao_max_ms ?? 0, inc.duration_ms);
      const n = g.ocorrencias;
      g.duracao_media_ms = Math.round(((g.duracao_media_ms ?? inc.duration_ms) * (n - 1) + inc.duration_ms) / n);
    }
    if (inc.empresa_id && !g.empresas_afetadas.includes(inc.empresa_id)) g.empresas_afetadas.push(inc.empresa_id);
  }
  return [...grupos.values()].sort((a, b) => String(b.ultima_em).localeCompare(String(a.ultima_em)));
}

// Sugestão de ação determinística (sem IA): orienta o primeiro passo por tipo.
function sugestaoDe(incidente = {}, ocorrencias = 1) {
  if (incidente.kind === 'teste') return 'Incidente de teste: pode marcar como resolvido. Se o alerta diz "não configurado", defina OBS_ALERT_EMAILS no servidor.';
  if (incidente.kind === 'lentidao') {
    return ocorrencias >= 5
      ? `Lentidão repetida (${ocorrencias}×) nesta rota: revisar consultas/índices e latência Railway × Supabase; considerar cache/paginação.`
      : 'Lentidão pontual: acompanhar; se repetir, revisar consultas da rota e latência Railway × Supabase.';
  }
  if (incidente.kind === 'excecao') return 'Exceção não tratada: abrir logs do backend no horário, reproduzir a rota e corrigir a causa raiz antes de resolver.';
  if ((incidente.status_code || 0) >= 500) return 'Erro 5xx: conferir logs do backend e incidentes da mesma rota/empresa; contatar a empresa afetada se persistir.';
  return 'Acompanhar recorrência; resolver quando a causa estiver corrigida.';
}

// Saúde da Operação é exclusiva do super-admin (dono da plataforma):
// menu, rota e API fechados para gestor/administrador da empresa.
function somenteSuperAdmin(req, res, next) {
  if (req.user?.is_super_admin === true) return next();
  return res.status(403).json({ message: 'Saúde da Operação é exclusiva do super-admin.' });
}

// Notificação de incidente (Saúde da Operação) é exclusiva do super-admin:
// nunca cliente/gestor. As já entregues a não-super-admins ficam ocultas na
// listagem/contagem do sino (limpeza reversível, sem apagar histórico).
function ehNotificacaoObservabilidade(notificacao) {
  const m = notificacao?.metadata;
  if (!m || typeof m !== 'object') return false;
  return m.modulo === 'observabilidade'
    || (typeof m.link === 'string' && m.link.startsWith('/saude-operacao'));
}

function filtrarNotificacoesVisiveis(lista, { isSuperAdmin = false } = {}) {
  const itens = Array.isArray(lista) ? lista : [];
  if (isSuperAdmin) return itens;
  return itens.filter((n) => !ehNotificacaoObservabilidade(n));
}

// Notificação interna (§14): crítica/alta/teste avisam somente super-admins
// (a página é exclusiva deles); lentidão avisa agrupada (1× por janela longa).
// Anti-ruído por dedupe_key com janela: mesma rota não spamma o sino.
function janelaNotificacaoMs(incidente) {
  return incidente.kind === 'lentidao' ? 6 * 60 * 60 * 1000 : 60 * 60 * 1000;
}

const LENTIDAO_MIN_OCORRENCIAS = 3;
const LENTIDAO_JANELA_OCORRENCIAS_MS = 60 * 60 * 1000;

async function notificarInterno(incidente, deps = {}) {
  try {
    const client = deps.supabase || require('../config/supabase');
    const agora = deps.agora || Date.now();
    // O título promete "repetida": uma lentidão isolada fica registrada e
    // agrupada na Saúde da Operação, mas só toca o sino quando repete
    // (3× em 1h na mesma rota). Incidente real continua visível sempre.
    let ocorrenciasRecentes = null;
    if (incidente.kind === 'lentidao') {
      try {
        const desde = new Date(agora - LENTIDAO_JANELA_OCORRENCIAS_MS).toISOString();
        const { data: recentes, error: recentesError } = await client
          .from('system_incidents')
          .select('id')
          .eq('fingerprint', incidente.fingerprint)
          .eq('kind', 'lentidao')
          .gte('created_at', desde)
          .limit(LENTIDAO_MIN_OCORRENCIAS);
        if (!recentesError) ocorrenciasRecentes = (recentes || []).length;
      } catch (_) { /* fail-open: sem contagem, avisa em vez de esconder */ }
      if (ocorrenciasRecentes !== null && ocorrenciasRecentes < LENTIDAO_MIN_OCORRENCIAS) {
        return { notificadas: 0, destinatarios: 0, suprimido: true, ocorrencias: ocorrenciasRecentes };
      }
    }
    const bucket = Math.floor(agora / janelaNotificacaoMs(incidente));
    const dedupe = `obs:${incidente.fingerprint}:${bucket}`;
    const titulo = incidente.kind === 'lentidao'
      ? 'Lentidão repetida detectada'
      : `Incidente ${incidente.severity} na operação`;
    const sufixo = incidente.kind === 'lentidao' && ocorrenciasRecentes
      ? ` (${ocorrenciasRecentes}× na última hora)` : '';
    const mensagem = `${incidente.method || ''} ${incidente.path || incidente.kind} — ${incidente.message}${sufixo}`.slice(0, 300);
    const dados = {
      tipo: 'sistema', titulo, mensagem,
      entidade_tipo: 'system_incident', entidade_id: deps.incidenteId || null,
      metadata: { link: '/saude-operacao', modulo: 'observabilidade', fingerprint: incidente.fingerprint },
      dedupe_key: dedupe,
    };
    const destinatarios = new Set();
    const { data: supers } = await client.from('usuarios').select('id')
      .eq('is_super_admin', true).eq('status', 'ativo').limit(20);
    (supers || []).forEach((u) => destinatarios.add(u.id));
    if (destinatarios.size === 0) return { notificadas: 0, destinatarios: 0 };
    // Require preguiçoso: notificacaoService carrega config/supabase, que
    // exige SUPABASE_URL/KEY e encerra o processo sem elas (CI/teste).
    // Só carregar quando há destinatário real para avisar.
    const notificar = deps.notificar || require('./notificacaoService').criarParaUsuario;
    // Cooldown rolante (não bucket fixo): lentidão às 05:59 e 06:01 não
    // gera dois avisos só porque cruzou a fronteira da janela de 6h.
    let jaAvisados = new Set();
    try {
      const desde = new Date(agora - janelaNotificacaoMs(incidente)).toISOString();
      const { data: recentes, error: recentesError } = await client
        .from('notificacoes')
        .select('usuario_id')
        .in('usuario_id', [...destinatarios])
        .eq('metadata->>fingerprint', incidente.fingerprint)
        .gte('created_at', desde)
        .limit(50);
      if (!recentesError) jaAvisados = new Set((recentes || []).map((n) => n.usuario_id));
    } catch (_) { /* dedupe_key por bucket segue como trava */ }
    let enviadas = 0;
    for (const usuarioId of destinatarios) {
      if (jaAvisados.has(usuarioId)) continue;
      const r = await notificar(usuarioId, { ...dados, empresa_id: incidente.empresa_id || null });
      if (r) enviadas += 1;
    }
    return { notificadas: enviadas, destinatarios: destinatarios.size };
  } catch (_) {
    return { notificadas: 0, destinatarios: 0 };
  }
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
    // Notificação interna é best-effort e não atrasa a operação: só aguarda
    // quando injetada (teste); em produção roda em segundo plano.
    let notificacao = null;
    if (deps.notificar) {
      notificacao = await notificarInterno(incidente, { ...deps, supabase: client, incidenteId: data && data.id });
    } else if (!deps.supabase) {
      // Produção (sem cliente injetado): segundo plano com o cliente real.
      // Cliente injetado sem `notificar` é mock de teste isolado: não
      // carregar notificacaoService/config-supabase (exige SUPABASE_URL/KEY
      // e faz process.exit sem elas — quebrava o CI).
      notificarInterno(incidente, { ...deps, supabase: client, incidenteId: data && data.id }).catch(() => {});
    }
    return { registrado: true, id: data && data.id, incidente, notificacao };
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
  agruparIncidentes,
  sugestaoDe,
  notificarInterno,
  somenteSuperAdmin,
  ehNotificacaoObservabilidade,
  filtrarNotificacoesVisiveis,
  registrarIncidente,
  _ultimosAlertas: ultimosAlertas,
  JANELA_ALERTA_MS_PADRAO,
  LENTIDAO_MIN_OCORRENCIAS,
};
