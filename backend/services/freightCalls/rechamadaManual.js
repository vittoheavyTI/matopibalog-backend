'use strict';

// Re-chamada e inserção manual anti-fraude (decisão do Jordão 2026-12-22).
// Regras puras, sem dependência de banco, para teste direto:
//
// 1. Chamada expirada/encerrada sem preencher pode ser re-chamada com os
//    mesmos dados. Dados inalterados e já aprovados (ou empresa sem
//    aprovação) NÃO exigem nova aprovação do gestor; alterar valor, rota
//    ou peso volta para aprovação quando a empresa a exige.
// 2. Inserção manual de motorista: de imediato exige aprovação do gestor
//    (quando a empresa exige aprovação e quem propõe não pode aprovar);
//    após DUAS chamadas expiradas sem resposta, pode inserir sem nova
//    aprovação — sempre com motivo obrigatório, auditoria completa e
//    notificação ao gestor para ciência. Empresa sem aprovação segue
//    direto, registrado.
//
// A ligação entre tentativas mora nas colunas da migration 145
// (tentativa_numero/chamada_anterior_id/rechamada_por/resultado_anterior
// e fretes.insercao_manual). Antes dela, o mesmo registro vai no marcador
// da observação de lançamento, parseável aqui — a auditoria não depende
// da migration para existir.

const TENTATIVAS_PARA_MANUAL_SEM_GESTOR = 2;

const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const texto = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);

// --- Marcadores de auditoria na observação (pré-migration 145) ---
function marcadorRechamada({ tentativa, anteriorId, resultadoAnterior }) {
  return `[rechamada tentativa:${tentativa} anterior:${anteriorId} resultado_anterior:${resultadoAnterior}]`;
}
function marcadorInsercaoManual({ chamadaId, tentativasExpiradas, caminho }) {
  return `[insercao-manual chamada:${chamadaId} tentativas_expiradas:${tentativasExpiradas} caminho:${caminho}]`;
}
function parseMarcadorRechamada(observacao) {
  const m = /\[rechamada tentativa:(\d+) anterior:([\w-]+) resultado_anterior:([\w-]+)\]/.exec(String(observacao || ''));
  return m ? { tentativa_numero: Number(m[1]), chamada_anterior_id: m[2], resultado_anterior: m[3] } : null;
}
function parseMarcadorInsercaoManual(observacao) {
  const m = /\[insercao-manual chamada:([\w-]+) tentativas_expiradas:(\d+) caminho:([\w-]+)\]/.exec(String(observacao || ''));
  return m ? { chamada_id: m[1], tentativas_expiradas: Number(m[2]), caminho: m[3] } : null;
}

// Tentativa/ligação de uma chamada: coluna da 145 vence; marcador cobre o antes.
function ligacaoDaChamada(chamada = {}) {
  const marcador = parseMarcadorRechamada(chamada.observacao_lancamento);
  return {
    tentativa_numero: num(chamada.tentativa_numero) || marcador?.tentativa_numero || 1,
    chamada_anterior_id: texto(chamada.chamada_anterior_id) || marcador?.chamada_anterior_id || null,
    resultado_anterior: texto(chamada.resultado_anterior) || marcador?.resultado_anterior || null,
    rechamada_por: texto(chamada.rechamada_por) || null,
  };
}

// Estado efetivo para decidir re-chamada/manual: expirada (persistida ou
// vencida) ou encerrada sem motoristas, sem preencher as vagas.
function estadoParaRechamada(chamada = {}, ofertas = [], agora = Date.now()) {
  const necessarios = num(chamada.caminhoes_necessarios) || 1;
  const confirmados = ofertas.filter((o) => o.status === 'aceita').length;
  const pendentes = ofertas.filter((o) => o.status === 'pendente').length;
  const recusadas = ofertas.filter((o) => o.status === 'recusada').length;
  const vencida = chamada.expires_at && new Date(chamada.expires_at).getTime() <= agora;
  let statusEfetivo = chamada.status || null;
  if (chamada.status === 'aberta' && vencida && confirmados < necessarios) statusEfetivo = 'expirada';
  if (chamada.status === 'sem_motoristas'
    || (chamada.status === 'aberta' && !vencida && ofertas.length > 0 && pendentes === 0
      && recusadas > 0 && confirmados < necessarios)) statusEfetivo = 'sem_motoristas';
  // Cancelada sem preencher também re-chama/insere manual (caso real
  // 2026-12-22: tentativa 2 cancelada após recusa no app ficou sem botões
  // e o clique na tentativa 1 devolvia a tentativa morta). Recusa do
  // gestor ('recusada'/aprovação) continua bloqueada: não se contorna o
  // gestor re-chamando.
  const encerradaSemPreencher = ['expirada', 'sem_motoristas', 'cancelada'].includes(statusEfetivo)
    && confirmados < necessarios;
  // "Expirada sem resposta": ninguém aceitou o suficiente e a chamada
  // encerrou por prazo ou por recusa de todos — conta para a regra das
  // duas tentativas da inserção manual. Cancelamento do operador NÃO
  // conta como expirada para essa regra.
  const expiradaSemResposta = ['expirada', 'sem_motoristas'].includes(statusEfetivo)
    && confirmados < necessarios;
  return {
    status_efetivo: statusEfetivo, necessarios, confirmados, pendentes, recusadas,
    vagas_restantes: Math.max(0, necessarios - confirmados),
    encerrada_sem_preencher: encerradaSemPreencher,
    expirada_sem_resposta: expiradaSemResposta,
    pode_rechamar: encerradaSemPreencher,
    pode_inserir_manual: encerradaSemPreencher,
  };
}

// Cadeia de tentativas a partir de um mapa id -> {chamada, ofertas}:
// sobe pelos anteriores (com trava contra ciclo) e devolve da mais
// antiga para a atual, com o estado de cada uma.
function cadeiaTentativas(atualId, porId = {}, agora = Date.now()) {
  const cadeia = [];
  const vistos = new Set();
  let id = atualId;
  while (id && porId[id] && !vistos.has(id) && cadeia.length < 50) {
    vistos.add(id);
    const { chamada, ofertas = [] } = porId[id];
    const ligacao = ligacaoDaChamada(chamada);
    cadeia.unshift({
      id: chamada.id,
      tentativa_numero: ligacao.tentativa_numero,
      chamada_anterior_id: ligacao.chamada_anterior_id,
      resultado_anterior: ligacao.resultado_anterior,
      rechamada_por: ligacao.rechamada_por,
      created_by: chamada.created_by || null,
      created_at: chamada.created_at || null,
      expires_at: chamada.expires_at || null,
      ...estadoParaRechamada(chamada, ofertas, agora),
    });
    id = ligacao.chamada_anterior_id;
  }
  return cadeia;
}

// Clique em tentativa antiga cuja filha já encerrou sem preencher:
// avançar a cadeia (criar tentativa nova) em vez de replay da morta.
function decidirReplayRechamada(estadoFilha = {}) {
  return estadoFilha.encerrada_sem_preencher ? 'avancar_cadeia' : 'replay';
}

function contarExpiradasSemResposta(cadeia = []) {
  return cadeia.filter((t) => t.expirada_sem_resposta).length;
}

// Alteração material na re-chamada: valor, rota ou peso diferentes do
// lançamento aprovado. Campo ausente na alteração = mantém o original.
function detectarAlteracao(original = {}, alteracoes = {}) {
  const campos = [];
  const difTexto = (campo, atual) => {
    const novo = texto(alteracoes[campo]);
    if (novo && novo !== texto(atual)) campos.push(campo);
  };
  const difNum = (campo, atual) => {
    const novo = num(alteracoes[campo]);
    if (novo !== null && novo !== num(atual)) campos.push(campo);
  };
  difTexto('origem', original.origem);
  difTexto('destino', original.destino);
  difNum('peso_total_kg', original.peso_total_kg);
  difNum('valor_unitario', original.valor_unitario ?? original.valor_por_caminhao);
  difNum('valor_por_caminhao', original.valor_por_caminhao ?? original.valor_unitario);
  return { alterou: campos.length > 0, campos_alterados: [...new Set(campos)] };
}

// Decisão da re-chamada: 'aguardando' volta ao gestor; 'aprovada' reusa a
// aprovação anterior (dados inalterados) ou a de quem pode aprovar;
// 'nao_exigida' empresa sem aprovação.
function decidirRechamada({ exige = false, criadorPodeAprovar = false, alterou = false, aprovacaoAnterior = null } = {}) {
  if (!exige) return { aprovacao_status: 'nao_exigida', exige_nova_aprovacao: false, motivo: 'empresa_sem_aprovacao' };
  if (criadorPodeAprovar) return { aprovacao_status: 'aprovada', exige_nova_aprovacao: false, motivo: 'quem_rechama_pode_aprovar' };
  if (!alterou && aprovacaoAnterior === 'aprovada') {
    return { aprovacao_status: 'aprovada', exige_nova_aprovacao: false, motivo: 'dados_inalterados_ja_aprovados' };
  }
  return {
    aprovacao_status: 'aguardando', exige_nova_aprovacao: true,
    motivo: alterou ? 'dados_alterados' : 'sem_aprovacao_anterior',
  };
}

// Decisão da inserção manual (regra final do Jordão): imediato com
// aprovação ligada e sem poder aprovar -> gestor decide; após duas
// expiradas sem resposta -> direto com ciência ao gestor; quem pode
// aprovar -> autoaprovação registrada; sem aprovação na empresa -> direto.
function decidirInsercaoManual({ exige = false, criadorPodeAprovar = false, tentativasExpiradasSemResposta = 0 } = {}) {
  if (!exige) {
    return { caminho: 'sem_aprovacao_empresa', exige_gestor: false, aprovacao_status: 'nao_exigida', notificar_gestor_ciencia: true };
  }
  if (tentativasExpiradasSemResposta >= TENTATIVAS_PARA_MANUAL_SEM_GESTOR) {
    return { caminho: 'apos_duas_expiradas', exige_gestor: false, aprovacao_status: 'nao_exigida', notificar_gestor_ciencia: true };
  }
  if (criadorPodeAprovar) {
    return { caminho: 'imediato_autoaprovado', exige_gestor: false, aprovacao_status: 'aprovada', notificar_gestor_ciencia: true };
  }
  return { caminho: 'imediato_com_gestor', exige_gestor: true, aprovacao_status: 'aguardando', notificar_gestor_ciencia: false };
}

module.exports = {
  TENTATIVAS_PARA_MANUAL_SEM_GESTOR,
  marcadorRechamada,
  marcadorInsercaoManual,
  parseMarcadorRechamada,
  parseMarcadorInsercaoManual,
  ligacaoDaChamada,
  estadoParaRechamada,
  cadeiaTentativas,
  decidirReplayRechamada,
  contarExpiradasSemResposta,
  detectarAlteracao,
  decidirRechamada,
  decidirInsercaoManual,
};
