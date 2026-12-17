// backend/services/emailService.js
// Pacote 3 — Adapter de e-mail (Resend), FAIL-CLOSED e DESLIGADO por padrão.
//
// Decisão de produto: neste pacote NÃO se envia e-mail real a cliente. Este módulo
// deixa o canal PRONTO tecnicamente para ligar depois (com autorização explícita),
// mas só dispara quando DUAS travas estiverem satisfeitas ao mesmo tempo:
//   1. EMAIL_ENVIO_HABILITADO === 'true'   (opt-in explícito por ambiente);
//   2. RESEND_API_KEY presente             (credencial configurada);
//   3. EMAIL_REMETENTE válido              (remetente verificado no Resend).
// Sem as três, retorna { enviado:false, motivo } SEM tocar a rede. Nunca lança —
// é best-effort, igual ao pushService. Não expõe a API key em log.
//
// Uso futuro (quando liberado): wire no domínio/job de inadimplência como canal
// adicional (as notificações internas seguem sendo a fonte da verdade).

const optInEmail = (env) => String(env?.EMAIL_ENVIO_HABILITADO || '').trim().toLowerCase() === 'true';
const remetenteValido = (v) => /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(String(v || '').trim().replace(/^.*<([^>]+)>$/, '$1'));

// Status seguro para diagnóstico: só booleanos, nunca chave nem remetente.
function statusEmail(env = process.env) {
  const envio_habilitado = optInEmail(env);
  const provedor_configurado = Boolean(String(env?.RESEND_API_KEY || '').trim());
  const remetente_configurado = remetenteValido(env?.EMAIL_REMETENTE);
  return {
    envio_habilitado, provedor_configurado, remetente_configurado,
    pronto: envio_habilitado && provedor_configurado && remetente_configurado,
  };
}

// As três travas: opt-in por env + credencial + remetente. Fail-closed.
function habilitado(env = process.env) {
  return statusEmail(env).pronto;
}

/**
 * Envia um e-mail transacional via Resend — SOMENTE se habilitado() (opt-in +
 * credencial). Best-effort: nunca lança; devolve um resumo simples.
 *
 * @param {object} msg  { para, assunto, html?, texto?, de? }
 * @param {object} [deps] { http?, env? } — injeção para teste (nunca toca rede real).
 * @returns {Promise<{ enviado: boolean, motivo?: string, id?: string|null }>}
 */
async function enviarEmail({ para, assunto, html = null, texto = null, de = null, responderPara = null, anexos = null, copia = null } = {}, { http = null, env = process.env } = {}) {
  if (!para || !assunto || (!html && !texto)) {
    return { enviado: false, motivo: 'payload_invalido' };
  }
  // Trava 1: opt-in explícito. Fora isso, NUNCA envia (nem constrói cliente HTTP).
  if (!optInEmail(env)) {
    return { enviado: false, motivo: 'desabilitado' };
  }
  // Trava 2: credencial presente.
  const apiKey = env.RESEND_API_KEY;
  if (!apiKey || !String(apiKey).trim()) {
    return { enviado: false, motivo: 'sem_api_key' };
  }
  const remetente = de || env.EMAIL_REMETENTE || null;
  if (!remetenteValido(remetente)) {
    return { enviado: false, motivo: 'sem_remetente' };
  }

  try {
    // require tardio do axios: sem custo/dependência quando o canal está desligado.
    const client = http || require('axios');
    const resposta = await client.post(
      'https://api.resend.com/emails',
      {
        from: remetente,
        to: para,
        subject: assunto,
        ...(html ? { html } : {}),
        ...(texto ? { text: texto } : {}),
        ...(responderPara ? { reply_to: responderPara } : {}),
        ...(Array.isArray(copia) && copia.length ? { cc: copia } : {}),
        ...(Array.isArray(anexos) && anexos.length
          ? { attachments: anexos.map((a) => ({ filename: a.filename, content: a.content })) }
          : {}),
      },
      {
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        timeout: 10000,
      },
    );
    const id = resposta?.data?.id || null;
    // HTTP 2xx sem id do provedor (ou com error no corpo) NÃO é sucesso:
    // propagar enviado:false para a tela nunca afirmar "código enviado".
    if (!id || resposta?.data?.error) {
      return { enviado: false, motivo: 'erro_provedor', codigo: resposta?.data?.error?.name || null };
    }
    return { enviado: true, id };
  } catch (error) {
    // Não vazar credencial, destinatário nem corpo do provedor: só status/código.
    return {
      enviado: false, motivo: 'erro_envio',
      codigo: error?.response?.data?.name || error?.code || null,
      status_http: error?.response?.status || null,
    };
  }
}

module.exports = {
  enviarEmail,
  habilitado,
  statusEmail,
};
