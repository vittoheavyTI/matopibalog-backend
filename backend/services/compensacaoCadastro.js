'use strict';

// Compensação de cadastro (auditoria 2026-12-27, frente PR #918):
// quando uma etapa posterior à criação de identidade Auth / linha em
// `usuarios` / linha em `motoristas` / empresa falha, o fluxo desfaz o
// que criou. O defeito corrigido aqui: vários rollbacks só tratavam
// EXCEÇÃO (`try/catch` ou `.catch(() => {})`), mas o cliente Supabase
// sinaliza falha de delete retornando `{ error }` SEM lançar — a
// compensação "passava" e sobrava órfão em silêncio, com a resposta
// declarando rollback integral ("Nenhum acesso foi criado").
//
// Contrato deste módulo:
//  - cada passo de compensação verifica EXPLICITAMENTE `{ error }` e
//    também exceção; um passo que falha NÃO impede os demais;
//  - falha é registrada com contexto, etapa e identificador, para
//    recuperação manual/reconciliação;
//  - o resultado diz se a compensação foi completa; quem chama NÃO
//    declara rollback integral quando `completa === false` — informa
//    `compensacao_incompleta: true` (e os ids, quando o chamador é
//    autenticado) na resposta;
//  - nunca lança: compensação não mascara o erro original do cadastro.

const MENSAGEM_COMPENSACAO_INCOMPLETA =
  'A reversão do cadastro ficou incompleta; contate o suporte para reconciliar o registro antes de tentar de novo.';

// passos: [{ etapa, id, executar: async () => ({ error }) }]
// Retorna { completa, falhas: [{ etapa, id, erro }] }.
async function executarCompensacao(contexto, passos, opcoes = {}) {
  const log = opcoes.logger || console;
  const falhas = [];
  for (const passo of passos || []) {
    if (!passo || !passo.id) continue;
    try {
      const resultado = await passo.executar();
      const error = resultado && resultado.error;
      if (error) {
        const erro = error.message || String(error);
        falhas.push({ etapa: passo.etapa, id: passo.id, erro });
        log.error(
          `[compensacao:${contexto}] exclusão compensatória falhou etapa=${passo.etapa} id=${passo.id}: ${erro} — preservar para recuperação`);
      }
    } catch (e) {
      const erro = (e && e.message) || String(e);
      falhas.push({ etapa: passo.etapa, id: passo.id, erro });
      log.error(
        `[compensacao:${contexto}] exclusão compensatória excepcionou etapa=${passo.etapa} id=${passo.id}: ${erro} — preservar para recuperação`);
    }
  }
  return { completa: falhas.length === 0, falhas };
}

// Compensação padrão de identidade recém-criada, na ordem segura de FK:
// motoristas -> usuarios -> Auth -> empresa (empresa por último: as
// linhas acima referenciam a empresa). `tabelas` lista as tabelas de
// domínio a apagar para o uid (subconjunto de ['motoristas','usuarios']
// conforme o que o fluxo já tinha criado); `empresaId` só quando a
// empresa nasceu NESTA requisição (nunca apagar empresa preexistente).
async function compensarIdentidade(supabase, {
  contexto, uid = null, tabelas = [], apagarAuth = true, empresaId = null, logger,
} = {}) {
  const passos = [];
  for (const tabela of tabelas) {
    if (uid) {
      passos.push({
        etapa: tabela,
        id: uid,
        executar: () => supabase.from(tabela).delete().eq('id', uid),
      });
    }
  }
  if (uid && apagarAuth) {
    passos.push({
      etapa: 'auth',
      id: uid,
      executar: () => supabase.auth.admin.deleteUser(uid),
    });
  }
  if (empresaId) {
    passos.push({
      etapa: 'empresas',
      id: empresaId,
      executar: () => supabase.from('empresas').delete().eq('id', empresaId),
    });
  }
  return executarCompensacao(contexto, passos, { logger });
}

// Campos para mesclar na resposta de erro quando a compensação não foi
// integral. `incluirIds` só para chamador autenticado (admin/importação):
// em fluxo público, os identificadores ficam no log para recuperação e
// a resposta informa apenas que a reversão ficou incompleta.
function camposCompensacaoIncompleta(resultado, { incluirIds = false } = {}) {
  if (!resultado || resultado.completa) return {};
  const campos = { compensacao_incompleta: true };
  if (incluirIds) {
    campos.recuperacao = resultado.falhas.map((f) => ({ etapa: f.etapa, id: f.id }));
  }
  return campos;
}

// Acrescenta o aviso de compensação incompleta à mensagem — a resposta
// nunca afirma rollback integral quando ele não aconteceu.
function mensagemComCompensacao(mensagem, resultado) {
  if (!resultado || resultado.completa) return mensagem;
  return `${mensagem} ${MENSAGEM_COMPENSACAO_INCOMPLETA}`;
}

module.exports = {
  executarCompensacao,
  compensarIdentidade,
  camposCompensacaoIncompleta,
  mensagemComCompensacao,
  MENSAGEM_COMPENSACAO_INCOMPLETA,
};
