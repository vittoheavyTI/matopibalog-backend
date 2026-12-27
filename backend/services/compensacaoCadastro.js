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

const { randomUUID } = require('crypto');

// passos: [{ etapa, id, executar: async () => ({ error }) }]
// Retorna { completa, falhas: [{ etapa, id, erro, tentativas }], protocolo? }.
//
// B1 (retry curto): cada passo é exclusão idempotente de id criado na
// requisição; repetir em { error }/exceção transitória evita reconciliação
// manual por falha momentânea. Máx. 3 tentativas, espera curta entre elas
// (injetável p/ teste). Erro com `naoRepetir: true` (ex.: referência viva)
// não repete. Delete que afeta 0 linhas conta como sucesso por desenho:
// o objetivo é a AUSÊNCIA do registro (idempotência do retry manual);
// provar existência prévia exigiria .select() em todos os passos, inclusive
// Auth/Storage, sem mudar o estado final desejado.
//
// B2 (correlação): havendo falha, gera `protocolo` (UUID sem dado pessoal)
// presente no log de cada falha e devolvido no resultado/resposta — o
// usuário público cita o protocolo ao suporte sem expor ids internos.
async function executarCompensacao(contexto, passos, opcoes = {}) {
  const log = opcoes.logger || console;
  const maxTentativas = Math.max(1, opcoes.tentativas || 3);
  const dormir = opcoes.dormir
    || ((ms) => new Promise((resolve) => { setTimeout(resolve, ms); }));
  const protocolo = randomUUID();
  const falhas = [];
  for (const passo of passos || []) {
    if (!passo || !passo.id) continue;
    let ultimoErro = null;
    let tentativas = 0;
    while (tentativas < maxTentativas) {
      tentativas += 1;
      try {
        const resultado = await passo.executar();
        const error = resultado && resultado.error;
        if (!error) { ultimoErro = null; break; }
        ultimoErro = error;
        if (error.naoRepetir) break;
      } catch (e) {
        ultimoErro = e;
        if (e && e.naoRepetir) break;
      }
      if (tentativas < maxTentativas) await dormir(100 * tentativas);
    }
    if (ultimoErro) {
      const erro = ultimoErro.message || String(ultimoErro);
      falhas.push({ etapa: passo.etapa, id: passo.id, erro, tentativas });
      log.error(
        `[compensacao:${contexto}] protocolo=${protocolo} exclusão compensatória falhou etapa=${passo.etapa} id=${passo.id} tentativas=${tentativas}: ${erro} — preservar para recuperação`);
    }
  }
  const resultado = { completa: falhas.length === 0, falhas };
  if (falhas.length > 0) resultado.protocolo = protocolo;
  return resultado;
}

// Templates/overrides da empresa compensada (M2): `permission_templates.
// empresa_id` e `user_permission_overrides.empresa_id` são NOT NULL SEM
// FK para `empresas` (migration 072) — apagar a empresa recém-criada
// deixava templates provisionados órfãos e a compensação se declarava
// completa. `permission_template_permissions` tem FK ON DELETE CASCADE
// para o template, então some junto. Ownership: cada linha de template/
// override pertence a UMA empresa (empresa_id NOT NULL, UNIQUE
// (empresa_id, stable_key)); não é compartilhada entre empresas.
// `permission_change_events` é append-only (trigger da 072) e NÃO é
// apagado: é trilha de auditoria, resíduo intencional.
//
// Só apaga com PROVA explícita de nascimento nesta requisição
// (`empresaCriadaNestaRequisicao === true`, declarado por quem criou a
// empresa no mesmo fluxo) e sem referência viva: se algum `usuarios`
// ainda aponta para um template da empresa (usuário preexistente,
// concorrente ou cuja exclusão compensatória falhou), NÃO apaga —
// registra falha para reconciliação. Sem prova, idem: registra, não
// apaga, e a compensação não se declara completa.
//
// Ordem: templates/overrides DEPOIS da empresa. Se a exclusão da
// empresa falhar, eles ficam ligados à empresa sobrevivente (estado
// consistente p/ retry da reconciliação) em vez de a empresa viva
// perder os templates provisionados.
async function apagarTemplatesDaEmpresaCompensada(supabase, empresaId) {
  const { data: templates, error: erroLeitura } = await supabase
    .from('permission_templates')
    .select('id')
    .eq('empresa_id', empresaId);
  if (erroLeitura) return { error: erroLeitura };
  const ids = (templates || []).map((t) => t.id).filter(Boolean);
  if (ids.length > 0) {
    const { data: referenciando, error: erroRef } = await supabase
      .from('usuarios')
      .select('id, empresa_id')
      .in('permission_template_id', ids);
    if (erroRef) return { error: erroRef };
    if ((referenciando || []).length > 0) {
      return {
        error: {
          naoRepetir: true,
          message: 'templates ainda referenciados por usuarios existentes; '
            + 'preservados para reconciliação (não apagar referência viva)',
        },
      };
    }
  }
  const { error } = await supabase
    .from('permission_templates')
    .delete()
    .eq('empresa_id', empresaId);
  return { error: error || null };
}

// Compensação padrão de identidade recém-criada, na ordem segura de FK:
// motoristas -> usuarios -> Auth -> empresa -> templates/overrides da
// empresa (empresa depois das linhas que a referenciam; templates sem
// FK, por último — ver acima). `tabelas` lista as tabelas de domínio a
// apagar para o uid (subconjunto de ['motoristas','usuarios'] conforme
// o que o fluxo já tinha criado); `empresaId` só quando a empresa
// nasceu NESTA requisição (nunca apagar empresa preexistente), e
// `empresaCriadaNestaRequisicao` é a prova que autoriza apagar a
// empresa E os templates/overrides provisionados para ela. Sem a
// prova, nada da empresa é apagado — nem a linha de `empresas`
// (defesa em profundidade: erro de chamador passando empresa
// preexistente preserva tudo e declara compensação incompleta).
async function compensarIdentidade(supabase, {
  contexto, uid = null, tabelas = [], apagarAuth = true, empresaId = null,
  empresaCriadaNestaRequisicao = false, logger,
} = {}) {
  const log = logger || console;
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
  if (empresaId && empresaCriadaNestaRequisicao) {
    passos.push({
      etapa: 'empresas',
      id: empresaId,
      executar: () => supabase.from('empresas').delete().eq('id', empresaId),
    });
  }
  const resultado = await executarCompensacao(contexto, passos, { logger });
  if (!empresaId) return resultado;

  if (!empresaCriadaNestaRequisicao) {
    // Sem prova de nascimento nesta requisição: não apaga empresa,
    // template nem override (podem ser preexistentes por erro de
    // chamador) — registra p/ reconciliação e não declara rollback
    // completo. A identidade (uid/Auth) acima só é apagada porque o
    // chamador a criou nesta requisição; empresa sem prova, nunca.
    const semProva = [
      { etapa: 'empresas', id: empresaId },
      { etapa: 'permission_templates', id: empresaId },
      { etapa: 'user_permission_overrides', id: empresaId },
    ];
    for (const falha of semProva) {
      log.error(
        `[compensacao:${contexto}] etapa=${falha.etapa} id=${empresaId}: `
        + 'sem prova de nascimento da empresa nesta requisição; '
        + 'preservado para reconciliação (não apagado)');
    }
    return {
      completa: false,
      protocolo: resultado.protocolo || randomUUID(),
      falhas: [
        ...resultado.falhas,
        ...semProva.map((f) => ({ ...f, erro: 'sem_prova_nascimento_empresa' })),
      ],
    };
  }
  const empresaRemovida = !resultado.falhas.some((f) => f.etapa === 'empresas');
  if (!empresaRemovida) {
    // Empresa sobreviveu: templates/overrides seguem ligados a ela.
    // A falha da etapa 'empresas' já marca incompleta e vai p/ a
    // reconciliação, que repete a compensação inteira.
    log.error(
      `[compensacao:${contexto}] empresa não removida id=${empresaId}; `
      + 'templates/overrides preservados junto dela para reconciliação');
    return resultado;
  }
  const resultadoTemplates = await executarCompensacao(contexto, [
    {
      etapa: 'permission_templates',
      id: empresaId,
      executar: () => apagarTemplatesDaEmpresaCompensada(supabase, empresaId),
    },
    {
      etapa: 'user_permission_overrides',
      id: empresaId,
      executar: () => supabase
        .from('user_permission_overrides').delete().eq('empresa_id', empresaId),
    },
  ], { logger });
  const completa = resultado.completa && resultadoTemplates.completa;
  const mesclado = {
    completa,
    falhas: [...resultado.falhas, ...resultadoTemplates.falhas],
  };
  if (!completa) {
    mesclado.protocolo = resultado.protocolo || resultadoTemplates.protocolo;
  }
  return mesclado;
}

// Campos para mesclar na resposta de erro quando a compensação não foi
// integral. `incluirIds` só para chamador autenticado (admin/importação):
// em fluxo público, os identificadores ficam no log para recuperação e
// a resposta informa apenas que a reversão ficou incompleta.
function camposCompensacaoIncompleta(resultado, { incluirIds = false } = {}) {
  if (!resultado || resultado.completa) return {};
  const campos = { compensacao_incompleta: true };
  // Protocolo é citável em fluxo público (não carrega id interno) e liga
  // a resposta às linhas [compensacao:...] do log (B2).
  if (resultado.protocolo) campos.protocolo_compensacao = resultado.protocolo;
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

// B3 (estados assimétricos): compensação incompleta pode deixar
// identidade Auth sem linha em `usuarios`; a nova tentativa de cadastro
// bate em "e-mail já cadastrado", mas login/recuperação de senha não
// criam o perfil que falta — o usuário fica preso entre os dois estados.
// Retomada self-service (reaproveitar o Auth órfão pelo e-mail) NÃO é
// feita aqui: sem prova de posse do e-mail, reaproveitar identidade
// existente é caminho de tomada de conta (decisão de produto/gate).
// O que este helper faz, sem apagar nem reaproveitar nada: registra a
// ocorrência com protocolo citável e classifica INTERNAMENTE se existe
// perfil em `usuarios` para o e-mail (conta completa × possível órfão de
// compensação incompleta), para a reconciliação assistida encontrar o
// caso pelo protocolo. A resposta pública é idêntica nos dois casos —
// a classificação não vaza para o chamador não autenticado (não vira
// oráculo de existência de perfil). Nunca lança: falha na consulta só
// degrada a classificação para 'desconhecida'.
// Detecção de "e-mail já cadastrado" no erro do Auth, compartilhada por
// register e registerEmpresa (antes assimétrica: um aceitava qualquer 422
// — senha fraca também é 422 e virava "já cadastrado" — e o outro só
// olhava a mensagem). O `code` do GoTrue é o sinal estável
// (email_exists/user_already_exists); a mensagem é fallback p/ versões
// sem code. Status sozinho NUNCA decide.
function ehEmailJaCadastradoAuth(authError) {
  if (!authError) return false;
  const code = String(authError.code || '').toLowerCase();
  if (code === 'email_exists' || code === 'user_already_exists') return true;
  const msg = String(authError.message || '').toLowerCase();
  return msg.includes('already') && (msg.includes('registered') || msg.includes('exists') || msg.includes('in use'));
}

async function registrarEmailDuplicadoParaReconciliacao(supabase, {
  contexto, email, logger, protocolo: protocoloExistente = null,
} = {}) {
  const log = logger || console;
  // Reusa o protocolo da compensação da mesma requisição quando ele já
  // existe: mensagem, campo da resposta e linhas de log citam UM só.
  const protocolo = protocoloExistente || randomUUID();
  let classificacao = 'desconhecida';
  try {
    // Caixa não pode misclassificar: o Auth normaliza o e-mail e
    // `usuarios.email` guarda como foi digitado — eq exato classificaria
    // conta completa como órfã. ilike com %/_/\\ escapados: sem escape,
    // "_" do e-mail casaria qualquer caractere e classificaria órfão
    // como conta com perfil.
    const padrao = String(email || '').trim().toLowerCase()
      .replace(/[\\%_]/g, '\\$&');
    const { data, error } = await supabase
      .from('usuarios')
      .select('id')
      .ilike('email', padrao)
      .limit(1);
    if (!error) {
      classificacao = Array.isArray(data) && data.length > 0
        ? 'conta_com_perfil'
        : 'sem_perfil_usuarios';
    }
  } catch (_) { /* classificação é diagnóstico, nunca bloqueia a resposta */ }
  log.error(
    `[compensacao:${contexto}] protocolo=${protocolo} cadastro recusado por `
    + `e-mail já cadastrado classificacao=${classificacao} `
    + '— se for órfão de compensação incompleta, reconciliar pelo protocolo '
    + '(nenhuma identidade apagada ou reaproveitada automaticamente)');
  return { protocolo, classificacao };
}

module.exports = {
  executarCompensacao,
  compensarIdentidade,
  camposCompensacaoIncompleta,
  mensagemComCompensacao,
  registrarEmailDuplicadoParaReconciliacao,
  ehEmailJaCadastradoAuth,
  MENSAGEM_COMPENSACAO_INCOMPLETA,
};
