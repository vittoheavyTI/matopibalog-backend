'use strict';

// Modo de trabalho do super-admin (Lotes 3+4, 2026-12-14): assumir o
// trabalho de uma empresa em outra aba é ato registrado (auditoria global
// via req.auditContext) e notificado a quem administra a conta
// (company.settings.manage, excluindo o autor). A chave de dedupe usa
// janela de 1 minuto por ator+empresa: duplo clique / retry não duplica
// notificação, mas assumir de novo depois registra de novo.

const JANELA_DEDUPE_MS = 60_000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function empresaIdValido(id) {
  return typeof id === 'string' && UUID_RE.test(id.trim());
}

function chaveDedupeModoTrabalho({ empresaId, atorId, agora = Date.now() }) {
  const janela = Math.floor(agora / JANELA_DEDUPE_MS);
  return `modo_trabalho:${empresaId}:${atorId || 'super'}:${janela}`;
}

function montarNotificacaoModoTrabalho({ empresa, atorNome }) {
  const quem = atorNome ? ` (${atorNome})` : '';
  return {
    tipo: 'modo_trabalho_assumido',
    titulo: 'Administração da plataforma assumiu o trabalho da conta',
    mensagem: `A administração da plataforma${quem} abriu o modo de trabalho da conta ${empresa?.nome || ''} para operar e conferir a operação. Nenhuma permissão da sua equipe foi alterada.`,
    entidade_tipo: 'empresa',
    entidade_id: empresa?.id || null,
  };
}

module.exports = { JANELA_DEDUPE_MS, empresaIdValido, chaveDedupeModoTrabalho, montarNotificacaoModoTrabalho };
