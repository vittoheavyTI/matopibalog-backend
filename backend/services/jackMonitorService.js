'use strict';

// Conector de monitoramento do Jack (2026-12-21, pedido do Jordão).
// Escopo fechado: monitorar chamados/incidentes e registrar atuação em
// algo QUEBRADO (correção/report). Não implanta funcionalidade nova, não
// cobra, não exclui, não lê segredo. Toda atuação vira registro auditado
// (jack_monitor_acoes, migration 141) + evento/nota no chamado quando há.
//
// Autenticação (fail-closed):
//  - token de serviço no header X-Jack-Monitor-Token, comparado em tempo
//    constante com JACK_MONITOR_TOKEN (mín. 32 chars; sem env = desligado); ou
//  - usuário logado super-admin/analista de suporte (tickets.view_all).
// Provisionar o usuário Jack é só super-admin logado, nunca pelo token.

const crypto = require('crypto');

const TOKEN_MIN = 32;
const ACOES = Object.freeze([
  'observacao',        // só registra o que foi visto
  'assumir_chamado',   // assume chamado sem responsável (ou já dele)
  'nota_interna',      // nota interna no chamado (cliente não vê)
  'relatorio_correcao',// correção de algo quebrado já feita (PR/deploy)
]);

function tokenValido(recebido, esperado = process.env.JACK_MONITOR_TOKEN) {
  const rec = String(recebido || '');
  const esp = String(esperado || '');
  if (esp.length < TOKEN_MIN || rec.length < TOKEN_MIN) return false;
  const a = Buffer.from(rec);
  const b = Buffer.from(esp);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

const ABERTOS = ['novo', 'em_atendimento', 'aguardando_cliente', 'aguardando_gestor', 'escalado', 'reaberto'];

function resumirChamados(tickets = [], agora = new Date()) {
  const abertos = tickets.filter((t) => ABERTOS.includes(t.status));
  const porSeveridade = { S1: 0, S2: 0, S3: 0, S4: 0 };
  const porStatus = {};
  let semResponsavel = 0;
  let slaEstourado = 0;
  let slaVencendo2h = 0;
  for (const t of abertos) {
    if (porSeveridade[t.severidade] != null) porSeveridade[t.severidade] += 1;
    porStatus[t.status] = (porStatus[t.status] || 0) + 1;
    if (!t.responsavel_id) semResponsavel += 1;
    if (t.resolucao_ate && !t.pausado_em) {
      const restanteMin = (new Date(t.resolucao_ate) - agora) / 60000;
      if (restanteMin < 0) slaEstourado += 1;
      else if (restanteMin <= 120) slaVencendo2h += 1;
    }
  }
  return {
    abertos: abertos.length, sem_responsavel: semResponsavel,
    sla_estourado: slaEstourado, sla_vencendo_2h: slaVencendo2h,
    por_severidade: porSeveridade, por_status: porStatus,
  };
}

function resumirIncidentes(incidentes = []) {
  const abertos = incidentes.filter((i) => i.status === 'aberto');
  const porSeveridade = { critica: 0, alta: 0, media: 0 };
  const fingerprints = new Set();
  for (const i of abertos) {
    if (porSeveridade[i.severity] != null) porSeveridade[i.severity] += 1;
    if (i.fingerprint) fingerprints.add(i.fingerprint);
  }
  return { abertos: abertos.length, grupos: fingerprints.size, por_severidade: porSeveridade };
}

// Campos mínimos do chamado para o monitoramento: sem descrição, sem
// e-mail/telefone do solicitante (PII fica na tela do suporte).
function chamadoMinimo(t) {
  return {
    id: t.id, numero: t.numero, empresa_id: t.empresa_id,
    status: t.status, severidade: t.severidade, tipo: t.tipo,
    categoria: t.categoria, assunto: t.assunto,
    responsavel_id: t.responsavel_id || null,
    criado_em: t.criado_em, atualizado_em: t.atualizado_em,
    resolucao_ate: t.resolucao_ate || null,
  };
}

function incidenteMinimo(i) {
  return {
    id: i.id, fingerprint: i.fingerprint || null, severity: i.severity,
    kind: i.kind, status: i.status, method: i.method || null,
    path: i.path || null, status_code: i.status_code || null,
    empresa_id: i.empresa_id || null, created_at: i.created_at,
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function validarAcao(body = {}) {
  const erros = [];
  const tipo = String(body.tipo || '');
  if (!ACOES.includes(tipo)) erros.push(`Tipo de ação inválido. Use: ${ACOES.join(', ')}.`);
  const descricao = String(body.descricao || '').trim();
  if (descricao.length < 10) erros.push('Descreva a atuação (mín. 10 caracteres) — é o registro de auditoria.');
  if (descricao.length > 4000) erros.push('Descrição longa demais (máx. 4000 caracteres).');
  const ticketId = body.ticket_id ? String(body.ticket_id) : null;
  if (['assumir_chamado', 'nota_interna'].includes(tipo) && !ticketId) {
    erros.push('Informe o ticket_id para esta ação.');
  }
  if (ticketId && !UUID.test(ticketId)) erros.push('ticket_id inválido.');
  const referencia = body.referencia ? String(body.referencia).trim().slice(0, 500) : null;
  return { erros, tipo, descricao, ticketId, referencia };
}

module.exports = {
  TOKEN_MIN, ACOES, ABERTOS, tokenValido, resumirChamados,
  resumirIncidentes, chamadoMinimo, incidenteMinimo, validarAcao,
};
