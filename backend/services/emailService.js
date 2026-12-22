'use strict';
// E-mail transacional fail-closed.
// Canal geral: Resend somente com EMAIL_ENVIO_HABILITADO=true + chave + remetente.
// Assinaturas: pode reutilizar a configuração já salva em Integrações
// (SMTP da plataforma ou Resend da empresa), sem expor segredo e sem ligar
// automaticamente os demais e-mails do sistema.

const optInEmail = (env) => String(env?.EMAIL_ENVIO_HABILITADO || '').trim().toLowerCase() === 'true';
const texto = (v) => String(v || '').trim();
const remetenteValido = (v) => /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(texto(v).replace(/^.*<([^>]+)>$/, '$1'));

function statusEmail(env = process.env) {
  const envio_habilitado = optInEmail(env);
  const provedor_configurado = Boolean(texto(env?.RESEND_API_KEY));
  const remetente_configurado = remetenteValido(env?.EMAIL_REMETENTE);
  return {
    envio_habilitado, provedor_configurado, remetente_configurado,
    pronto: envio_habilitado && provedor_configurado && remetente_configurado,
  };
}
function habilitado(env = process.env) { return statusEmail(env).pronto; }

function normalizarSmtp(config = {}, env = process.env) {
  const host = texto(config.host || env?.SMTP_HOST);
  const port = Number(config.port || env?.SMTP_PORT || 587);
  const user = texto(config.user || config.usuario || env?.SMTP_USER);
  const pass = texto(config.pass || config.senha || env?.SMTP_PASS);
  const from = texto(config.from || config.remetente || env?.SMTP_FROM || env?.EMAIL_REMETENTE || (remetenteValido(user) ? user : ''));
  const completo = Boolean(host && Number.isInteger(port) && port > 0 && port <= 65535 && user && pass && remetenteValido(from));
  return { host, port, user, pass, from, completo };
}

function descriptografar(campo, valor) {
  if (!valor) return valor;
  return require('../utils/integrationsCrypto').maybeDecryptIntegrationField(campo, valor, true);
}

async function lerSmtpSalvo(supabase) {
  const db = supabase || require('../config/supabase');
  const { data, error } = await db.from('configuracoes').select('dados').eq('id', 1).maybeSingle();
  if (error) throw error;
  const salvo = data?.dados?.integracao_smtp || {};
  return { ...salvo, pass: salvo.pass ? descriptografar('pass', salvo.pass) : salvo.pass };
}

async function lerEmailEmpresa(supabase, empresaId) {
  if (!empresaId) return null;
  const db = supabase || require('../config/supabase');
  const { data, error } = await db.from('empresa_integracoes_api').select('config,status')
    .eq('empresa_id', empresaId).eq('servico', 'email_empresa').maybeSingle();
  if (error) throw error;
  if (!data?.config) return null;
  const c = data.config;
  return {
    provedor: texto(c.provedor).toLowerCase(),
    remetente: texto(c.remetente),
    apiKey: c.api_key ? descriptografar('api_key', c.api_key) : '',
  };
}

async function resolverCanais({ env = process.env, supabase = null, empresaId = null, usarSmtpSalvo = false } = {}) {
  const canais = { resendEnv: statusEmail(env), resendEmpresa: null, smtp: normalizarSmtp({}, env) };
  if (!usarSmtpSalvo) return canais;
  try {
    const empresa = await lerEmailEmpresa(supabase, empresaId);
    if (empresa?.provedor.includes('resend') && empresa.apiKey && remetenteValido(empresa.remetente)) {
      canais.resendEmpresa = empresa;
    }
  } catch { /* tenta SMTP da plataforma */ }
  if (!canais.smtp.completo) {
    try { canais.smtp = normalizarSmtp(await lerSmtpSalvo(supabase), env); } catch { /* fail-closed */ }
  }
  return canais;
}

async function statusEmailAssinaturas(deps = {}) {
  const canais = await resolverCanais({ ...deps, usarSmtpSalvo: true });
  const resend_pronto = canais.resendEnv.pronto || Boolean(canais.resendEmpresa);
  const smtp_pronto = canais.smtp.completo;
  return {
    ...canais.resendEnv,
    resend_pronto,
    smtp_configurado: Boolean(canais.smtp.host || canais.smtp.user),
    smtp_pronto,
    canal: resend_pronto ? 'resend' : (smtp_pronto ? 'smtp' : null),
    pronto: resend_pronto || smtp_pronto,
  };
}

async function enviarResend(msg, { http, apiKey, remetente }) {
  try {
    const client = http || require('axios');
    const resposta = await client.post('https://api.resend.com/emails', {
      from: remetente, to: msg.para, subject: msg.assunto,
      ...(msg.html ? { html: msg.html } : {}),
      ...(msg.texto ? { text: msg.texto } : {}),
      ...(msg.responderPara ? { reply_to: msg.responderPara } : {}),
      ...(Array.isArray(msg.copia) && msg.copia.length ? { cc: msg.copia } : {}),
      ...(Array.isArray(msg.anexos) && msg.anexos.length
        ? { attachments: msg.anexos.map((a) => ({ filename: a.filename, content: a.content })) } : {}),
      ...(msg.cabecalhos ? { headers: {
        ...(msg.cabecalhos.messageId ? { 'Message-ID': msg.cabecalhos.messageId } : {}),
        ...(msg.cabecalhos.inReplyTo ? { 'In-Reply-To': msg.cabecalhos.inReplyTo } : {}),
        ...(msg.cabecalhos.references ? { References: msg.cabecalhos.references } : {}),
      } } : {}),
    }, { headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' }, timeout: 10000 });
    const id = resposta?.data?.id || null;
    if (!id || resposta?.data?.error) {
      return { enviado: false, motivo: 'erro_provedor', codigo: resposta?.data?.error?.name || null, canal: 'resend' };
    }
    return { enviado: true, id, canal: 'resend' };
  } catch (error) {
    return {
      enviado: false, motivo: 'erro_envio', canal: 'resend',
      codigo: error?.response?.data?.name || error?.code || null,
      status_http: error?.response?.status || null,
    };
  }
}

async function enviarSmtp(msg, { smtp, transporteSmtp = null }) {
  try {
    const transporter = transporteSmtp || require('nodemailer').createTransport({
      host: smtp.host, port: smtp.port, secure: smtp.port === 465,
      auth: { user: smtp.user, pass: smtp.pass },
      connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 10000,
    });
    const info = await transporter.sendMail({
      from: msg.de && remetenteValido(msg.de) ? msg.de : smtp.from,
      to: msg.para, subject: msg.assunto,
      ...(msg.html ? { html: msg.html } : {}),
      ...(msg.texto ? { text: msg.texto } : {}),
      ...(msg.responderPara ? { replyTo: msg.responderPara } : {}),
      ...(Array.isArray(msg.copia) && msg.copia.length ? { cc: msg.copia } : {}),
      ...(Array.isArray(msg.anexos) && msg.anexos.length ? { attachments: msg.anexos } : {}),
      ...(msg.cabecalhos?.messageId ? { messageId: msg.cabecalhos.messageId } : {}),
      ...(msg.cabecalhos?.inReplyTo ? { inReplyTo: msg.cabecalhos.inReplyTo } : {}),
      ...(msg.cabecalhos?.references ? { references: msg.cabecalhos.references } : {}),
    });
    const rejeitados = Array.isArray(info?.rejected) ? info.rejected : [];
    if (!info?.messageId || rejeitados.length) {
      return { enviado: false, motivo: 'erro_provedor', canal: 'smtp', codigo: rejeitados.length ? 'destinatario_rejeitado' : null };
    }
    return { enviado: true, id: info.messageId, canal: 'smtp' };
  } catch (error) {
    return { enviado: false, motivo: 'erro_envio', canal: 'smtp', codigo: error?.code || null };
  }
}

async function enviarEmail(msg = {}, deps = {}) {
  const { http = null, env = process.env, supabase = null, empresaId = null,
    usarSmtpSalvo = false, transporteSmtp = null } = deps;
  if (!msg.para || !msg.assunto || (!msg.html && !msg.texto)) {
    return { enviado: false, motivo: 'payload_invalido' };
  }
  const canais = await resolverCanais({ env, supabase, empresaId, usarSmtpSalvo });
  if (canais.resendEnv.pronto) {
    return enviarResend(msg, { http, apiKey: env.RESEND_API_KEY, remetente: msg.de || env.EMAIL_REMETENTE });
  }
  if (canais.resendEmpresa) {
    return enviarResend(msg, { http, apiKey: canais.resendEmpresa.apiKey, remetente: msg.de || canais.resendEmpresa.remetente });
  }
  if (usarSmtpSalvo && canais.smtp.completo) {
    return enviarSmtp(msg, { smtp: canais.smtp, transporteSmtp });
  }
  if (!optInEmail(env) && !usarSmtpSalvo) return { enviado: false, motivo: 'desabilitado' };
  if (usarSmtpSalvo) return { enviado: false, motivo: 'email_nao_configurado' };
  if (!texto(env?.RESEND_API_KEY)) return { enviado: false, motivo: 'sem_api_key' };
  return { enviado: false, motivo: 'sem_remetente' };
}

module.exports = {
  enviarEmail, habilitado, statusEmail, statusEmailAssinaturas,
  normalizarSmtp, lerSmtpSalvo,
};
