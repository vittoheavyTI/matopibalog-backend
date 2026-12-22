'use strict';
// E-mail em fio único por frete/chamada: cada passo responde no mesmo fio
// (Message-ID raiz determinístico por entidade, persistido quando a
// migration 144 estiver aplicada; In-Reply-To/References nos passos
// seguintes) e mesmo assunto com identificador. Best-effort: falha de
// e-mail nunca derruba o fluxo operacional.
const emailService = require('../emailService');

const DOMINIO = 'matopibalog.com.br';
const texto = (v) => String(v || '').trim();

function idCurto(id) { return texto(id).replace(/-/g, '').slice(0, 8) || 'sem-id'; }
function messageIdRaiz(entidadeTipo, entidadeId) {
  return `<${entidadeTipo}-${texto(entidadeId)}@${DOMINIO}>`;
}
function messageIdPasso(entidadeTipo, entidadeId, passo, quando = Date.now()) {
  return `<${entidadeTipo}-${texto(entidadeId)}-${texto(passo).replace(/[^a-z0-9_-]/gi, '')}-${quando}@${DOMINIO}>`;
}
function assuntoFio({ entidadeTipo, entidadeId, origem, destino }) {
  const rota = [texto(origem), texto(destino)].filter(Boolean).join(' → ');
  return `Matopiba Log · Frete ${idCurto(entidadeId)}${rota ? ` · ${rota}` : ''}`;
}
function cabecalhosFio({ entidadeTipo, entidadeId, passo, raiz = null, primeiro = false }) {
  const raizId = raiz || messageIdRaiz(entidadeTipo, entidadeId);
  if (primeiro) return { messageId: raizId };
  return {
    messageId: messageIdPasso(entidadeTipo, entidadeId, passo),
    inReplyTo: raizId,
    references: raizId,
  };
}
function montarCorpo({ titulo, detalhes = [], resumo = [] }) {
  const linhas = [titulo, ''];
  for (const d of detalhes.filter(Boolean)) linhas.push(`• ${d}`);
  if (resumo.filter(Boolean).length) {
    linhas.push('', 'Resumo do frete:');
    for (const r of resumo.filter(Boolean)) linhas.push(`• ${r}`);
  }
  linhas.push('', 'Este e-mail faz parte do fio único deste frete: cada passo responde nesta mesma conversa, para registro e segurança.');
  return linhas.join('\n');
}

async function persistirRaiz(supabase, tabela, id, raiz) {
  try {
    await supabase.from(tabela).update({ email_thread_message_id: raiz }).eq('id', id);
  } catch { /* migration 144 pendente: raiz determinística segue valendo */ }
}

async function enviarPassoFrete({
  supabase, empresaId, entidadeTipo, entidadeId, origem, destino,
  passo, titulo, detalhes = [], resumo = [], destinatarios = [], primeiro = false,
  enviar = emailService.enviarEmail,
} = {}) {
  const emails = [...new Set((destinatarios || []).map(texto).filter((e) => e.includes('@')))];
  if (!emails.length || !entidadeId) return { enviado: false, motivo: 'sem_destinatario' };
  const raiz = messageIdRaiz(entidadeTipo, entidadeId);
  if (supabase && primeiro) {
    await persistirRaiz(supabase, entidadeTipo === 'chamada_frete' ? 'freight_calls' : 'fretes', entidadeId, raiz);
  }
  const resultados = [];
  for (const para of emails) {
    resultados.push(await enviar({
      para,
      assunto: assuntoFio({ entidadeTipo, entidadeId, origem, destino }),
      texto: montarCorpo({ titulo, detalhes, resumo }),
      cabecalhos: cabecalhosFio({ entidadeTipo, entidadeId, passo, raiz, primeiro }),
    }, { supabase, empresaId, usarSmtpSalvo: true }).catch(() => ({ enviado: false, motivo: 'erro_envio' })));
  }
  return { enviado: resultados.some((r) => r?.enviado), resultados };
}

async function emailsDeUsuarios(supabase, ids) {
  const unicos = [...new Set((ids || []).filter(Boolean))];
  if (!supabase || !unicos.length) return [];
  try {
    const { data } = await supabase.from('usuarios').select('id, email').in('id', unicos).limit(50);
    return (data || []).map((u) => u.email).filter(Boolean);
  } catch { return []; }
}

module.exports = {
  assuntoFio, cabecalhosFio, montarCorpo, messageIdRaiz,
  enviarPassoFrete, emailsDeUsuarios,
};
