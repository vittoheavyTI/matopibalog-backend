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

// Um card por cadeia de re-chamadas (listarChamadas e recentes do
// gestor): as tentativas 2/3/4 da mesma operação não viram cards
// separados — o card é o da tentativa vigente (estado/contadores/
// ofertas/ações dela) e as anteriores ficam em historico_tentativas +
// total_tentativas, sem perder auditoria. Mesma regra do cliente
// (painel_web/src/utils/cadeiaChamadas.ts), que reagrupa como defesa:
// reagrupar a saída daqui é idempotente (total/histórico preservados).
// Ligação pré/pós-migration 145: coluna chamada_anterior_id, marcador
// na observação ou ids do historico_tentativas já montado. Ramificação
// (duas filhas da mesma anterior) colapsa igual: vigente é a maior
// tentativa (desempate: cabeça da cadeia, depois a mais recente).
// `ehChamada` protege itens que não são chamada (frete de inserção
// manual no acompanhamento continua card próprio, nunca absorvido).
function entradaHistoricoCadeia(item = {}) {
  const ligacao = ligacaoDaChamada(item);
  const necessarios = num(item.caminhoes_necessarios) ?? 1;
  const confirmados = num(item.confirmados) ?? 0;
  const statusEfetivo = texto(item.status_efetivo) || texto(item.status);
  return {
    id: item.id,
    tentativa_numero: ligacao.tentativa_numero,
    chamada_anterior_id: ligacao.chamada_anterior_id,
    resultado_anterior: ligacao.resultado_anterior,
    created_at: item.created_at || null,
    decidida_em: item.decidida_em || null,
    expires_at: item.expires_at || null,
    status_efetivo: statusEfetivo,
    necessarios,
    confirmados,
    pendentes: num(item.pendentes) ?? num(item.aguardando_resposta),
    recusadas: num(item.recusadas) ?? num(item.recusados),
    expirada_sem_resposta:
      ['expirada', 'sem_motoristas'].includes(statusEfetivo || '') && confirmados < necessarios,
  };
}

function agruparCadeiasChamadas(itens = [], { ehChamada = () => true } = {}) {
  const lista = Array.isArray(itens) ? itens : [];
  const indicePorId = new Map();
  lista.forEach((item, i) => {
    if (item?.id && ehChamada(item) && !indicePorId.has(item.id)) indicePorId.set(item.id, i);
  });
  const pai = lista.map((_, i) => i);
  const raiz = (i) => (pai[i] === i ? i : (pai[i] = raiz(pai[i])));
  const unir = (a, b) => {
    const ra = raiz(a); const rb = raiz(b);
    if (ra !== rb) pai[rb] = ra;
  };
  lista.forEach((item, i) => {
    if (!item?.id || !ehChamada(item)) return;
    const anterior = ligacaoDaChamada(item).chamada_anterior_id;
    if (anterior && indicePorId.has(anterior)) unir(i, indicePorId.get(anterior));
    for (const t of Array.isArray(item.historico_tentativas) ? item.historico_tentativas : []) {
      if (t?.id && indicePorId.has(t.id)) unir(i, indicePorId.get(t.id));
      if (t?.chamada_anterior_id && indicePorId.has(t.chamada_anterior_id)) {
        unir(i, indicePorId.get(t.chamada_anterior_id));
      }
    }
  });

  const grupos = new Map();
  lista.forEach((item, i) => {
    const chave = item?.id && ehChamada(item) ? `cadeia-${raiz(i)}` : `solo-${i}`;
    if (!grupos.has(chave)) grupos.set(chave, []);
    grupos.get(chave).push({ item, indice: i });
  });

  const resultado = [];
  for (const membros of grupos.values()) {
    const primeiro = membros[0];
    if (!primeiro.item?.id || !ehChamada(primeiro.item)) {
      resultado.push({ ordem: primeiro.indice, item: primeiro.item });
      continue;
    }
    const referenciados = new Set(membros
      .map(({ item }) => ligacaoDaChamada(item).chamada_anterior_id)
      .filter(Boolean));
    const instante = (item) => {
      const t = new Date(item.created_at || item.decidida_em || 0).getTime();
      return Number.isFinite(t) ? t : 0;
    };
    const vigente = [...membros].sort((a, b) => {
      const la = ligacaoDaChamada(a.item); const lb = ligacaoDaChamada(b.item);
      if (lb.tentativa_numero !== la.tentativa_numero) return lb.tentativa_numero - la.tentativa_numero;
      const cabecaA = referenciados.has(a.item.id) ? 0 : 1;
      const cabecaB = referenciados.has(b.item.id) ? 0 : 1;
      if (cabecaB !== cabecaA) return cabecaB - cabecaA;
      if (instante(b.item) !== instante(a.item)) return instante(b.item) - instante(a.item);
      return a.indice - b.indice;
    })[0].item;

    const historicoPorChave = new Map();
    const membrosAsc = [...membros].sort((a, b) =>
      ligacaoDaChamada(a.item).tentativa_numero - ligacaoDaChamada(b.item).tentativa_numero);
    for (const { item } of membrosAsc) {
      historicoPorChave.set(item.id, { ...historicoPorChave.get(item.id), ...entradaHistoricoCadeia(item) });
      for (const t of Array.isArray(item.historico_tentativas) ? item.historico_tentativas : []) {
        if (!t || (t.id == null && t.tentativa_numero == null)) continue;
        const chave = t.id || `tentativa:${t.tentativa_numero}`;
        const anteriorEntrada = historicoPorChave.get(chave);
        historicoPorChave.set(chave, {
          ...anteriorEntrada,
          ...t,
          pendentes: t.pendentes ?? anteriorEntrada?.pendentes ?? null,
          recusadas: t.recusadas ?? anteriorEntrada?.recusadas ?? null,
          expirada_sem_resposta: t.expirada_sem_resposta === true
            || anteriorEntrada?.expirada_sem_resposta === true
            || (['expirada', 'sem_motoristas'].includes(t.status_efetivo || '')
              && (num(t.confirmados) ?? 0) < (num(t.necessarios) ?? 1)),
        });
      }
    }
    const historico = [...historicoPorChave.values()].sort((a, b) =>
      (num(a.tentativa_numero) ?? 0) - (num(b.tentativa_numero) ?? 0)
      || String(a.created_at || '').localeCompare(String(b.created_at || '')));
    const maiorTentativa = Math.max(1,
      ...historico.map((t) => num(t.tentativa_numero) ?? 1),
      ...membros.map(({ item }) => ligacaoDaChamada(item).tentativa_numero),
      // Já agrupado antes: total_tentativas pode contar anteriores que
      // não vieram como item nem no histórico conhecido.
      ...membros.map(({ item }) => num(item.total_tentativas) ?? 1));
    const expiradasHistorico = historico.filter((t) => t.expirada_sem_resposta).length;
    resultado.push({
      ordem: Math.min(...membros.map((m) => m.indice)),
      item: {
        ...vigente,
        cadeia_id: historico[0]?.id || vigente.id,
        vigente_id: vigente.id,
        total_tentativas: Math.max(historico.length, maiorTentativa),
        tentativas_ids: historico.map((t) => t.id).filter(Boolean),
        historico_tentativas: historico,
        tentativas_expiradas_sem_resposta: Math.max(
          num(vigente.tentativas_expiradas_sem_resposta) ?? 0, expiradasHistorico),
      },
    });
  }
  return resultado.sort((a, b) => a.ordem - b.ordem).map(({ item }) => item);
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
  agruparCadeiasChamadas,
};
