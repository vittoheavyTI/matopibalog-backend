'use strict';

// shipperTrackingService — a AUTORIDADE ÚNICA da projeção de acompanhamento
// para o embarcador (§49). A tela não decide status; ela exibe o que sai daqui.
//
// Princípio que governa este arquivo (§46): o portal NÃO tem máquina de estados
// própria. Ele projeta o estado canônico que já existe — solicitação, Campanha,
// Frete, ePOD — em um vocabulário que faz sentido para quem está de fora e não
// sabe (nem deveria saber) o que é Campaign, Dispatch ou ePOD (§5/§143).
//
// PROVENIÊNCIA, não heurística (§50/§51): a única forma de uma operação aparecer
// para um embarcador é a cadeia explícita
//     solicitação → campaign_id → campaign_trip_freights → fretes.
// Nenhum Frete histórico é associado por semelhança de texto de origem/destino.
// Se não há solicitação de origem, não aparece — mesmo que "pareça" ser dele.

const {
  ShipperPortalError, throwDb, loadPortalContext, scopeRequestsQuery, requireRelationship,
} = require('./shipperBoundaryService');
const { freightStatusToBucket, EXECUTION_BUCKET } = require('../campaign/freightExecutionStatus');
const { getCampaignQuantitySummaryBatch } = require('../campaign/campaignProgressService');
const { ligacaoDaChamada, parseMarcadorRechamada } = require('../freightCalls/rechamadaManual');

// Vocabulário externo. Congelado e testado — adicionar um estado aqui é uma
// decisão consciente, não um efeito colateral.
const EXTERNAL_STATUS = Object.freeze({
  RECEBIDA: 'RECEBIDA',
  EM_ANALISE: 'EM_ANALISE',
  AJUSTES_SOLICITADOS: 'AJUSTES_SOLICITADOS',
  ACEITA: 'ACEITA',
  EM_PLANEJAMENTO: 'EM_PLANEJAMENTO',
  AGENDADA: 'AGENDADA',
  EM_TRANSPORTE: 'EM_TRANSPORTE',
  // Parte da carga chegou, parte ainda não. Estado necessário porque o
  // vocabulário anterior obrigava a escolher entre mentir ("Entregue") e
  // esconder ("Em transporte", com nada rodando).
  PARCIALMENTE_ENTREGUE: 'PARCIALMENTE_ENTREGUE',
  ENTREGUE: 'ENTREGUE',
  COMPROVANTE_DISPONIVEL: 'COMPROVANTE_DISPONIVEL',
  CANCELADA: 'CANCELADA',
  RECUSADA: 'RECUSADA',
  // Estado honesto para quando o interno não diz nada conclusivo. Nunca
  // inventamos progresso: um status desconhecido JAMAIS vira "Em transporte"
  // (§48) — isso faria o embarcador acreditar que a carga saiu quando ninguém
  // sabe se saiu.
  ATUALIZACAO_EM_PROCESSAMENTO: 'ATUALIZACAO_EM_PROCESSAMENTO',
});

const ROTULO = Object.freeze({
  RECEBIDA: 'Pedido recebido',
  EM_ANALISE: 'Em análise pela transportadora',
  AJUSTES_SOLICITADOS: 'Ajustes solicitados',
  ACEITA: 'Pedido aceito',
  EM_PLANEJAMENTO: 'Em planejamento',
  AGENDADA: 'Transporte agendado',
  EM_TRANSPORTE: 'Em transporte',
  PARCIALMENTE_ENTREGUE: 'Entrega parcial',
  ENTREGUE: 'Entrega concluída',
  COMPROVANTE_DISPONIVEL: 'Comprovante disponível',
  CANCELADA: 'Cancelada',
  RECUSADA: 'Não atendida',
  ATUALIZACAO_EM_PROCESSAMENTO: 'Atualização em processamento',
});

// Mapa congelado: status da SOLICITAÇÃO → estado externo. Enquanto não existe
// operação, é a solicitação que manda.
const REQUEST_STATUS_TO_EXTERNAL = Object.freeze({
  DRAFT: EXTERNAL_STATUS.RECEBIDA,
  SUBMITTED: EXTERNAL_STATUS.EM_ANALISE,
  CHANGES_REQUESTED: EXTERNAL_STATUS.AJUSTES_SOLICITADOS,
  ACCEPTED: EXTERNAL_STATUS.ACEITA,
  REJECTED: EXTERNAL_STATUS.RECUSADA,
  CANCELLED: EXTERNAL_STATUS.CANCELADA,
});

// Mapa congelado: status da CAMPANHA → estado externo, usado enquanto ainda não
// há Frete materializado. `CANCELLED` da campanha não vira "cancelada" para o
// embarcador: a solicitação dele foi aceita, e o que a transportadora faz com o
// planejamento interno depois é assunto interno até virar decisão externa.
const CAMPAIGN_STATUS_TO_EXTERNAL = Object.freeze({
  DRAFT: EXTERNAL_STATUS.EM_PLANEJAMENTO,
  PLANNING: EXTERNAL_STATUS.EM_PLANEJAMENTO,
  READY_FOR_REVIEW: EXTERNAL_STATUS.EM_PLANEJAMENTO,
  APPROVED: EXTERNAL_STATUS.AGENDADA,
  CANCELLED: EXTERNAL_STATUS.ATUALIZACAO_EM_PROCESSAMENTO,
});

// Deriva o estado externo a partir da evidência REAL disponível, na ordem de
// autoridade: solicitação (desfechos terminais) > demanda residual > execução.
//
// A REGRA QUE MAIS IMPORTA AQUI (owner review HIGH-04): "entregue" NÃO é "todos
// os fretes materializados terminaram". A versão anterior tratava
// `concluídos + cancelados === total` como entrega — o que significa que uma
// operação com 30 t entregues e 70 t canceladas era anunciada ao cliente como
// ENTREGUE, embora 70 t da carga dele nunca tivessem saído do lugar.
//
// A autoridade agora é a DEMANDA RESIDUAL calculada pelo serviço canônico de
// progresso: só há entrega quando não sobra demanda a atender. Quantidade
// cancelada nunca abate demanda — ela volta para o residual.
// Residual da Mesa: demanda lançada e ainda não atendida. Chamada que não
// preencheu (aberta, aguardando aprovação, expirada, sem motoristas, recusada
// pelo Gestor ou cancelada) e frete cancelado NÃO abatem demanda — mesma
// regra HIGH-04 da Campanha. Exceção: tentativa substituída por re-chamada
// (marcador anterior:<id> na observação) não é residual; quem manda é a
// tentativa atual da cadeia.
// Substituição validada, não texto solto: a relação estruturada da migration
// 145 (chamada_anterior_id) é a autoridade quando presente — marcador que
// discorde dela não vale. Sem ela (145 não aplicada; selecionar as colunas
// quebraria a consulta), o marcador só elimina residual se a cadeia inteira
// conferir: anterior existe NESTA Mesa, encerrou sem preencher
// (expirada/sem_motoristas/cancelada), resultado_anterior = status dela,
// tentativa = anterior+1, substituta criada depois, mesma empresa e mesma
// referência SOL da observação original (preservada na re-chamada), sem
// duplicidade de reivindicação e sem ciclo. Marcador arbitrário de chamada
// preenchida sem relação real não passa nessas conferências.
function substituidasValidadas(chamadas) {
  const porId = new Map(chamadas.filter((c) => c.id).map((c) => [c.id, c]));
  const reivindicacoes = new Map();
  for (const c of chamadas) {
    const lig = ligacaoDaChamada(c);
    if (lig.chamada_anterior_id) {
      if (!reivindicacoes.has(lig.chamada_anterior_id)) reivindicacoes.set(lig.chamada_anterior_id, []);
      reivindicacoes.get(lig.chamada_anterior_id).push(c);
    }
  }
  const validas = new Set();
  for (const c of chamadas) {
    const lig = ligacaoDaChamada(c);
    const anteriorId = lig.chamada_anterior_id;
    if (!anteriorId || anteriorId === c.id) continue;
    const anterior = porId.get(anteriorId);
    if (!anterior) continue;
    if (reivindicacoes.get(anteriorId).length !== 1) continue; // duplicado: ninguém elimina
    const marcador = parseMarcadorRechamada(c.observacao_lancamento);
    if (c.chamada_anterior_id && marcador && marcador.chamada_anterior_id !== c.chamada_anterior_id) continue;
    if (!['expirada', 'sem_motoristas', 'cancelada'].includes(anterior.status)) continue;
    if (lig.resultado_anterior !== anterior.status) continue;
    if (lig.tentativa_numero !== ligacaoDaChamada(anterior).tentativa_numero + 1) continue;
    // Evidência POSITIVA de mesma empresa e mesma solicitação: ausência de
    // empresa_id ou da referência SOL não confirma nada. Em produção
    // carregarMesa seleciona empresa_id e só carrega chamadas cuja
    // observação contém a referência exata, então os dois campos existem.
    if (!c.empresa_id || !anterior.empresa_id || c.empresa_id !== anterior.empresa_id) continue;
    const tNova = Date.parse(c.created_at || c.criado_em || '');
    const tAnt = Date.parse(anterior.created_at || anterior.criado_em || '');
    if (!Number.isFinite(tNova) || !Number.isFinite(tAnt) || tNova <= tAnt) continue;
    const solAnt = /SOL-[A-Za-z0-9-]+/.exec(String(anterior.observacao_lancamento || ''))?.[0];
    if (!solAnt || !referenciaNaObservacao(c.observacao_lancamento, solAnt)) continue;
    // Sem ciclo: subir a cadeia a partir da anterior não pode voltar a c.
    let cursor = anterior; const vistos = new Set([c.id]); let ciclo = false;
    while (cursor) {
      if (vistos.has(cursor.id)) { ciclo = true; break; }
      vistos.add(cursor.id);
      cursor = porId.get(ligacaoDaChamada(cursor).chamada_anterior_id);
    }
    if (ciclo) continue;
    validas.add(anteriorId);
  }
  return validas;
}

function mesaTemResidual(mesa) {
  const chamadas = mesa?.chamadas || [];
  const substituidas = substituidasValidadas(chamadas);
  if (chamadas.some((c) => c.status !== 'preenchida' && !substituidas.has(c.id))) return true;
  return (mesa?.fretes || []).some((f) => f.status === 'cancelado');
}

// Regra ÚNICA de conclusão (status, rótulo, ação, entrega.concluida e linha
// do tempo), sobre os DOIS conjuntos (freights da Campanha + fretes da Mesa):
// só há entrega completa com frete finalizado e NENHUM outro frete fora de
// finalizado — em_viagem/em_andamento/pendente/ativo são IN_EXECUTION e
// desconhecido é UNKNOWN em freightExecutionStatus, e cancelado é residual
// (HIGH-04), nenhum deles conclui. Sem residual da Mesa e — havendo
// medição — quantidade conclusiva com saldo zero. Quantidade conclusiva NÃO
// conclui com caminhão ainda rodando, e a Mesa finalizada NÃO conclui com
// frete operacional aberto em freights.
// Reconciliação ÚNICA dos conjuntos de fretes (Campanha + Mesa): mesmo ID
// com status divergente vale o pior (não-finalizado), nunca o finalizado
// otimista. Status, conclusão e linha do tempo usam esta mesma lista —
// senão a timeline contaria o registro finalizado duplicado e afirmaria
// ENTREGA_PARCIAL de um frete que, reconciliado, ainda está em viagem.
function fretesReconciliados(todos) {
  const porId = new Map();
  (todos || []).forEach((f, i) => {
    const chave = f.id || `idx-${i}`;
    const atual = porId.get(chave);
    if (!atual || freightStatusToBucket(atual.status) === EXECUTION_BUCKET.COMPLETED) {
      porId.set(chave, f);
    }
  });
  return [...porId.values()];
}

function entregaCompleta({ quantidade = null, mesa = null, freights = [] } = {}) {
  const unicos = fretesReconciliados([...(freights || []), ...(mesa?.fretes || [])]);
  if (!unicos.length) return false;
  if (!unicos.every((f) => freightStatusToBucket(f.status) === EXECUTION_BUCKET.COMPLETED)) return false;
  if (mesa && mesaTemResidual(mesa)) return false;
  if (quantidade) {
    return Boolean(quantidade.conclusivo && quantidade.remaining <= 0 && quantidade.completed > 0);
  }
  // Sem medição, a mera existência da Mesa (ou de chamada preenchida =
  // alocação) não comprova entrega: exige evidência de execução na própria
  // Mesa — pelo menos um frete dela, todos finalizados (já garantido acima
  // para os dois conjuntos) e sem residual (idem). Frete externo finalizado
  // sozinho não conclui demanda lançada na Mesa sem medição.
  const fretesMesa = mesa?.fretes || [];
  return fretesMesa.length > 0
    && fretesMesa.every((f) => freightStatusToBucket(f.status) === EXECUTION_BUCKET.COMPLETED);
}

function derivarStatusMesa(mesa, temComprovante) {
  const chamadas = mesa?.chamadas || [];
  const fretes = mesa?.fretes || [];
  if (!chamadas.length && !fretes.length) return null;
  const ativos = fretes.filter((f) => f.status !== 'cancelado');
  if (ativos.length && ativos.every((f) => f.status === 'finalizado')) {
    if (mesaTemResidual(mesa)) return EXTERNAL_STATUS.PARCIALMENTE_ENTREGUE;
    return temComprovante ? EXTERNAL_STATUS.COMPROVANTE_DISPONIVEL : EXTERNAL_STATUS.ENTREGUE;
  }
  if (ativos.some((f) => ['em_viagem', 'em_andamento'].includes(f.status))) return EXTERNAL_STATUS.EM_TRANSPORTE;
  if (ativos.some((f) => ['ativo', 'pendente'].includes(f.status))) return EXTERNAL_STATUS.AGENDADA;
  if (chamadas.some((c) => c.status === 'preenchida')) return EXTERNAL_STATUS.AGENDADA;
  if (chamadas.some((c) => ['aberta', 'aguardando_aprovacao'].includes(c.status)
    || c.aprovacao_status === 'aprovada')) return EXTERNAL_STATUS.EM_PLANEJAMENTO;
  return EXTERNAL_STATUS.ATUALIZACAO_EM_PROCESSAMENTO;
}

function derivarStatusExterno({ request, campaign, freights = [], temComprovante = false, quantidade = null, mesa = null }) {
  const statusSolicitacao = REQUEST_STATUS_TO_EXTERNAL[request.status];

  // Desfechos da própria solicitação são terminais e não são sobrepostos por
  // nada operacional.
  if (request.status === 'CANCELLED') return EXTERNAL_STATUS.CANCELADA;
  if (request.status === 'REJECTED') return EXTERNAL_STATUS.RECUSADA;
  // Ajustes solicitados exigem ação do embarcador: nenhum lançamento na Mesa
  // pode esconder esse estado (senão somem a próxima ação REVISAR, a pendência
  // e a notificação, e o pedido trava sem o cliente saber).
  if (request.status === 'CHANGES_REQUESTED') return EXTERNAL_STATUS.AJUSTES_SOLICITADOS;
  // Lançamento na Mesa (inclusive legado anterior à marcação ACEITA): a
  // chamada/frete vinculado pela referência na observação, escopado na
  // empresa, é evidência real e prevalece sobre "Em análise".
  const statusMesa = derivarStatusMesa(mesa, temComprovante);
  if (statusMesa) {
    // A Mesa NÃO encerra a derivação sozinha: a conclusão passa pela regra
    // única sobre Mesa + freights + quantidade — a mesma da linha do tempo
    // e de entrega.concluida. Mesa finalizada com frete aberto em freights
    // (ou saldo/inconclusiva) não é ENTREGUE; e conclusão comprovada pelos
    // dois conjuntos não fica escondida atrás de um status de planejamento.
    if (entregaCompleta({ quantidade, mesa, freights })) {
      return temComprovante ? EXTERNAL_STATUS.COMPROVANTE_DISPONIVEL : EXTERNAL_STATUS.ENTREGUE;
    }
    if ([EXTERNAL_STATUS.ENTREGUE, EXTERNAL_STATUS.COMPROVANTE_DISPONIVEL].includes(statusMesa)) {
      // Bucket canônico como porta (IN_EXECUTION); dentro dele, só
      // em_viagem/em_andamento é transporte rodando — pendente/ativo é
      // espera, e com parte já entregue o estado honesto é parcial.
      const rodando = (freights || []).some((f) => (
        freightStatusToBucket(f.status) === EXECUTION_BUCKET.IN_EXECUTION
        && ['em_viagem', 'em_andamento'].includes(String(f.status || '').trim().toLowerCase())));
      return rodando ? EXTERNAL_STATUS.EM_TRANSPORTE : EXTERNAL_STATUS.PARCIALMENTE_ENTREGUE;
    }
    return statusMesa;
  }
  if (request.status !== 'ACCEPTED') {
    return statusSolicitacao || EXTERNAL_STATUS.ATUALIZACAO_EM_PROCESSAMENTO;
  }

  // Aceita, mas a operação ainda não existe. Pode ser handoff pendente (§45):
  // o embarcador vê "aceita", nunca um erro interno.
  if (!campaign) return EXTERNAL_STATUS.ACEITA;

  const buckets = freights.map((f) => freightStatusToBucket(f.status));
  const emExecucao = buckets.filter((b) => b === EXECUTION_BUCKET.IN_EXECUTION).length;
  const concluidos = buckets.filter((b) => b === EXECUTION_BUCKET.COMPLETED).length;

  // Entrega exige prova de que a necessidade foi atendida — e só o cálculo
  // canônico de quantidade dá essa prova. Sem medição conclusiva, não afirmamos.
  const podeAfirmarEntrega = Boolean(quantidade && quantidade.conclusivo);
  if (entregaCompleta({ quantidade, mesa, freights })) {
    return temComprovante ? EXTERNAL_STATUS.COMPROVANTE_DISPONIVEL : EXTERNAL_STATUS.ENTREGUE;
  }

  // Há transporte acontecendo agora.
  if (emExecucao > 0) return EXTERNAL_STATUS.EM_TRANSPORTE;

  // Houve entrega parcial mas ainda sobra demanda: NÃO é "entregue", e também
  // não é "em transporte" (nada está rodando). O cliente precisa de um estado
  // honesto, sem jargão interno de replanejamento.
  if (concluidos > 0 && podeAfirmarEntrega && quantidade.remaining > 0) {
    return EXTERNAL_STATUS.PARCIALMENTE_ENTREGUE;
  }

  if (freights.length) {
    // Existe execução materializada, mas nada dela permite concluir progresso.
    if (!podeAfirmarEntrega) return EXTERNAL_STATUS.ATUALIZACAO_EM_PROCESSAMENTO;
    if (concluidos === 0 && quantidade.trips.cancelled > 0) return EXTERNAL_STATUS.ATUALIZACAO_EM_PROCESSAMENTO;
    return EXTERNAL_STATUS.AGENDADA;
  }

  return CAMPAIGN_STATUS_TO_EXTERNAL[campaign.status] || EXTERNAL_STATUS.ATUALIZACAO_EM_PROCESSAMENTO;
}

// A próxima ação em linguagem de quem está de fora (§80). "Status:
// CHANGES_REQUESTED" não é uma instrução — "Corrigir solicitação" é.
function derivarProximaAcao(statusExterno, { requestId }) {
  switch (statusExterno) {
    case EXTERNAL_STATUS.AJUSTES_SOLICITADOS:
      return { rotulo: 'Corrigir pedido', tipo: 'REVISAR', request_id: requestId };
    // "Ver", não "Baixar": desde o preview embutido, abrir o comprovante na
    // própria tela é a ação principal e o download passou a ser secundário.
    case EXTERNAL_STATUS.COMPROVANTE_DISPONIVEL:
      return { rotulo: 'Ver comprovante', tipo: 'VER_COMPROVANTE', request_id: requestId };
    case EXTERNAL_STATUS.EM_TRANSPORTE:
    case EXTERNAL_STATUS.AGENDADA:
    // Entrega parcial ainda é operação em curso do ponto de vista do cliente:
    // parte da carga dele continua esperando.
    case EXTERNAL_STATUS.PARCIALMENTE_ENTREGUE:
      return { rotulo: 'Acompanhar operação', tipo: 'ACOMPANHAR', request_id: requestId };
    default:
      return { rotulo: 'No momento, nenhuma ação é necessária.', tipo: 'NENHUMA', request_id: requestId };
  }
}

// Linha do tempo por whitelist (§54). Marcos derivados de evidência real — nunca
// um despejo de eventos de auditoria interna.
function montarLinhaDoTempo({ request, campaign, freights = [], comprovanteEm = null, quantidade = null, mesa = null }) {
  const marcos = [];
  const push = (chave, rotulo, em) => { if (em) marcos.push({ chave, rotulo, em }); };

  push('SOLICITACAO_ENVIADA', 'Pedido enviado', request.submitted_at || request.created_at);
  if (request.status === 'CHANGES_REQUESTED' || request.revision_count > 0) {
    push('AJUSTES_SOLICITADOS', 'Ajustes solicitados pela transportadora', request.decided_at);
  }
  if (request.status === 'ACCEPTED') push('SOLICITACAO_ACEITA', 'Pedido aceito', request.decided_at);
  if (request.status === 'REJECTED') push('SOLICITACAO_RECUSADA', 'Pedido não atendido', request.decided_at);
  if (request.status === 'CANCELLED') push('SOLICITACAO_CANCELADA', 'Pedido cancelado', request.cancelled_at);

  const mesaRegistros = [...(mesa?.chamadas || []), ...(mesa?.fretes || [])];
  if (mesaRegistros.length) {
    const lancadoEm = mesaRegistros.map((r) => r.created_at || r.criado_em).filter(Boolean).sort()[0];
    push('LANCADO_MESA', 'Pedido lançado pela transportadora', lancadoEm);
    const aprovadoEm = mesaRegistros.filter((r) => r.aprovacao_status === 'aprovada')
      .map((r) => r.aprovacao_decidida_em).filter(Boolean).sort()[0];
    push('APROVADO_TRANSPORTADORA', 'Transporte aprovado pela transportadora', aprovadoEm);
    const fretesMesa = mesa?.fretes || [];
    if (fretesMesa.length) {
      push('MOTORISTA_CONFIRMADO', 'Motorista confirmado',
        fretesMesa.map((f) => f.criado_em || f.created_at).filter(Boolean).sort()[0]);
    }
    freights = [...freights, ...fretesMesa.map((f) => ({
      ...f, created_at: f.criado_em || f.created_at, updated_at: f.updated_at || f.criado_em,
    }))];
  }

  if (campaign && campaign.status === 'APPROVED') {
    push('OPERACAO_PLANEJADA', 'Operação planejada', campaign.approved_at || campaign.updated_at);
  }

  // Evidência de entrega sobre a lista RECONCILIADA (mesma deduplicação da
  // regra de conclusão): ENTREGA_PARCIAL só com frete efetivamente concluído
  // após reconciliar Mesa × Campanha pelo ID.
  const reconciliados = fretesReconciliados(freights);
  const emExecucao = reconciliados.filter((f) => freightStatusToBucket(f.status) === EXECUTION_BUCKET.IN_EXECUTION);
  const concluidos = reconciliados.filter((f) => freightStatusToBucket(f.status) === EXECUTION_BUCKET.COMPLETED);
  if (emExecucao.length) {
    const inicio = emExecucao.map((f) => f.created_at).filter(Boolean).sort()[0];
    push('EM_TRANSPORTE', 'Em transporte', inicio);
  }
  if (concluidos.length) {
    const fim = concluidos.map((f) => f.updated_at || f.created_at).filter(Boolean).sort().pop();
    // "Entrega concluída" só quando a demanda foi realmente satisfeita. Com
    // saldo restante, o marco honesto é a entrega parcial — caso contrário a
    // linha do tempo diria "concluída" com carga do cliente ainda parada.
    // Mesa sem Campanha não tem medição de quantidade: completa só quando
    // todos os fretes vinculados finalizaram e não resta chamada pendente —
    // o mesmo critério de derivarStatusMesa, para status e linha do tempo
    // nunca se contradizerem ("Entregue" × "Parte da carga foi entregue").
    const completa = entregaCompleta({ quantidade, mesa, freights });
    if (completa) push('ENTREGA_CONCLUIDA', 'Entrega concluída', fim);
    else push('ENTREGA_PARCIAL', 'Parte da carga foi entregue', fim);
  }
  push('COMPROVANTE_DISPONIBILIZADO', 'Comprovante disponibilizado', comprovanteEm);

  return marcos.sort((a, b) => new Date(a.em) - new Date(b.em));
}

// Carrega, para um conjunto de solicitações, a operação e os fretes que
// PROVADAMENTE vieram delas.
function referenciaNaObservacao(observacao, referenceCode) {
  if (!observacao || !referenceCode) return false;
  const escapado = String(referenceCode).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^A-Za-z0-9-])${escapado}([^A-Za-z0-9-]|$)`).test(String(observacao));
}

// Proveniência Mesa: observação do lançamento carrega "Solicitação do
// embarcador SOL-..." (pré-preenchida e garantida no front). Busca SEMPRE
// escopada na empresa da solicitação e confirma o código exato em JS —
// nunca por semelhança de rota/carga e nunca com campo financeiro.
async function carregarMesa(supabase, requests) {
  const porRequest = new Map();
  const porEmpresa = new Map();
  for (const r of requests) {
    if (!r.empresa_id || !/^[A-Za-z0-9-]+$/.test(r.reference_code || '')) continue;
    if (!porEmpresa.has(r.empresa_id)) porEmpresa.set(r.empresa_id, []);
    porEmpresa.get(r.empresa_id).push(r);
  }
  for (const [empresaId, reqs] of porEmpresa) {
    const filtro = reqs.map((r) => `observacao_lancamento.ilike.%${r.reference_code}%`).join(',');
    try {
      const [chamadasRes, fretesRes] = await Promise.all([
        supabase.from('freight_calls')
          .select('id, empresa_id, status, aprovacao_status, aprovacao_decidida_em, created_at, observacao_lancamento')
          .eq('empresa_id', empresaId).or(filtro).limit(200),
        supabase.from('fretes')
          .select('id, empresa_id, status, aprovacao_status, aprovacao_decidida_em, criado_em, placa, observacao_lancamento, motoristas(placa_veiculo, usuarios(nome))')
          .eq('empresa_id', empresaId).or(filtro).limit(200),
      ]);
      if (chamadasRes.error || fretesRes.error) continue;
      for (const r of reqs) {
        const chamadas = (chamadasRes.data || []).filter((c) => referenciaNaObservacao(c.observacao_lancamento, r.reference_code));
        const fretes = (fretesRes.data || []).filter((f) => referenciaNaObservacao(f.observacao_lancamento, r.reference_code))
          .map((f) => ({ ...f, motorista_nome: f.motoristas?.usuarios?.nome || null,
            placa_veiculo: f.placa || f.motoristas?.placa_veiculo || null }));
        if (chamadas.length || fretes.length) porRequest.set(r.id, { chamadas, fretes });
      }
    } catch { /* tracking da Mesa é enriquecimento; portal não quebra por ele */ }
  }
  return porRequest;
}

async function carregarOperacoes(supabase, requests) {
  const mesaPorRequest = await carregarMesa(supabase, requests);
  const campaignIds = [...new Set(requests.map((r) => r.campaign_id).filter(Boolean))];
  if (!campaignIds.length) {
    return { campaignsById: new Map(), freightsByCampaign: new Map(), quantidadePorCampanha: new Map(), mesaPorRequest };
  }

  const { data: campaigns, error } = await supabase
    .from('operation_campaigns')
    .select('id, status, planning_status, approved_at, updated_at, planned_start, planned_end')
    .in('id', campaignIds);
  throwDb(error, 'Não foi possível carregar suas operações.');
  const campaignsById = new Map((campaigns || []).map((c) => [c.id, c]));

  // Ponte de materialização: campanha → fretes reais.
  const { data: vinculos, error: vinculoError } = await supabase
    .from('campaign_trip_freights')
    .select('campaign_id, frete_id')
    .in('campaign_id', campaignIds);
  throwDb(vinculoError, 'Não foi possível carregar suas operações.');

  const freteIds = [...new Set((vinculos || []).map((v) => v.frete_id).filter(Boolean))];
  const freightsById = new Map();
  if (freteIds.length) {
    // Projeção mínima: status + motorista/placa confirmados (acompanhamento do embarcador). Nada financeiro.
    const { data: fretes, error: freteError } = await supabase
      .from('fretes')
      .select('id, status, motorista_nome, placa_veiculo, created_at, updated_at')
      .in('id', freteIds);
    throwDb(freteError, 'Não foi possível carregar suas operações.');
    for (const f of fretes || []) freightsById.set(f.id, f);
  }

  const freightsByCampaign = new Map();
  for (const v of vinculos || []) {
    const frete = freightsById.get(v.frete_id);
    if (!frete) continue;
    if (!freightsByCampaign.has(v.campaign_id)) freightsByCampaign.set(v.campaign_id, []);
    freightsByCampaign.get(v.campaign_id).push(frete);
  }

  // Quantidade canônica em LOTE (§137/§38): a autoridade de "quanto foi
  // efetivamente entregue e quanto ainda falta" é o serviço de progresso da
  // Campanha, não uma contagem de fretes feita aqui.
  const empresaIds = [...new Set(requests.map((r) => r.empresa_id).filter(Boolean))];
  const quantidadePorCampanha = new Map();
  for (const empresaId of empresaIds) {
    const idsDaEmpresa = requests
      .filter((r) => r.empresa_id === empresaId).map((r) => r.campaign_id).filter(Boolean);
    if (!idsDaEmpresa.length) continue;
    try {
      const lote = await getCampaignQuantitySummaryBatch(supabase, { empresaId, campaignIds: idsDaEmpresa });
      for (const [cid, resumo] of lote) quantidadePorCampanha.set(cid, resumo);
    } catch (err) {
      // Falha ao medir NÃO pode virar "entregue". Sem resumo, o derivador cai
      // no caminho conservador (§43).
      console.error('[shipperPortal:quantidade]', err?.message || err);
    }
  }

  return { campaignsById, freightsByCampaign, quantidadePorCampanha, mesaPorRequest };
}

// Comprovantes COMPARTILHADOS por solicitação. A existência de um ePOD aprovado
// não basta: só conta o que a transportadora liberou explicitamente (§63/§71).
async function carregarComprovantesCompartilhados(supabase, { shipperOrgId, requestIds }) {
  if (!requestIds.length) return new Map();
  const { data, error } = await supabase
    .from('shipper_document_shares')
    .select('request_id, source_kind, shared_at')
    .eq('shipper_org_id', shipperOrgId)
    .eq('status', 'ACTIVE')
    .eq('source_kind', 'EPOD_EVIDENCIA')
    .in('request_id', requestIds);
  throwDb(error, 'Não foi possível carregar os comprovantes.');
  const porRequest = new Map();
  for (const s of data || []) {
    const atual = porRequest.get(s.request_id);
    if (!atual || new Date(s.shared_at) < new Date(atual)) porRequest.set(s.request_id, s.shared_at);
  }
  return porRequest;
}

// Lista de operações do embarcador (§52). Uma linha por solicitação aceita —
// que é a unidade que ele reconhece, não a Campanha nem o Frete.
function transportesDe(freights) {
  return (freights || []).filter((f) => f.motorista_nome || f.placa_veiculo)
    .map((f) => ({ motorista: f.motorista_nome || null, placa: f.placa_veiculo || null, status: f.status }));
}
async function listarMinhasOperacoes(supabase, { portalUserId, relationshipId = null }) {
  const context = await loadPortalContext(supabase, { portalUserId });
  // Seletor de transportadora FUNCIONAL: filtra no servidor e só aceita
  // relacionamento ativo do próprio embarcador (requireRelationship → 404
  // para relacionamento de outro). Sem seleção, todas as dele.
  let query = scopeRequestsQuery(
    supabase.from('shipper_transport_requests').select('*')
      .order('created_at', { ascending: false }).limit(100),
    context,
  );
  if (relationshipId) query = query.eq('relationship_id', requireRelationship(context, relationshipId).id);
  const { data, error } = await query;
  throwDb(error, 'Não foi possível carregar suas operações.');
  const requests = data || [];
  if (!requests.length) return { itens: [] };

  const { campaignsById, freightsByCampaign, quantidadePorCampanha, mesaPorRequest } = await carregarOperacoes(supabase, requests);
  const comprovantes = await carregarComprovantesCompartilhados(supabase, {
    shipperOrgId: context.shipperOrgId,
    requestIds: requests.map((r) => r.id),
  });

  const { data: origens } = await supabase
    .from('shipper_transport_request_origins')
    .select('request_id, nome, quantidade, quantity_unit, ordem')
    .in('request_id', requests.map((r) => r.id));
  const origensPorRequest = new Map();
  for (const o of origens || []) {
    if (!origensPorRequest.has(o.request_id)) origensPorRequest.set(o.request_id, []);
    origensPorRequest.get(o.request_id).push(o);
  }

  const itens = requests.map((r) => {
    const campaign = r.campaign_id ? campaignsById.get(r.campaign_id) || null : null;
    const freights = campaign ? (freightsByCampaign.get(campaign.id) || []) : [];
    const comprovanteEm = comprovantes.get(r.id) || null;
    const mesa = mesaPorRequest.get(r.id) || null;
    const statusExterno = derivarStatusExterno({
      request: r, campaign, freights, temComprovante: Boolean(comprovanteEm),
      quantidade: campaign ? quantidadePorCampanha.get(campaign.id) || null : null, mesa,
    });
    const mesaRegistros = [...(mesa?.chamadas || []), ...(mesa?.fretes || [])];
    const lista = (origensPorRequest.get(r.id) || []).sort((a, b) => a.ordem - b.ordem);
    return {
      request_id: r.id,
      relationship_id: r.relationship_id,
      reference_code: r.reference_code,
      cargo_name: r.cargo_name,
      destination_name: r.destination_name,
      quantity_unit: r.quantity_unit,
      total_quantidade: lista.reduce((s, o) => s + Number(o.quantidade || 0), 0),
      origens: lista.map((o) => ({ nome: o.nome, quantidade: Number(o.quantidade) })),
      window_start: r.window_start,
      window_end: r.window_end,
      status_externo: statusExterno,
      status_rotulo: ROTULO[statusExterno],
      // Identidade do evento de ajustes (P1-4): a decisão é carimbada na
      // versão avaliada; é ela que distingue uma rodada nova de ajustes de
      // uma mera atualização do registro.
      versao_atual: r.current_submission_version ?? null,
      comprovante_disponivel: Boolean(comprovanteEm),
      // Separa "Pedidos" de "Transportes" no portal por PROVENIÊNCIA REAL, e não
      // por status (§47). Enquanto não existe operação vinculada, o item é um
      // pedido — inclusive o aceito cuja Campanha ainda não foi criada (§48),
      // que continua em Pedidos como "Pedido aceito" em vez de aparecer como um
      // transporte que ninguém consegue acompanhar.
      tem_operacao: Boolean(campaign) || Boolean(mesa),
      mesa_lancado_em: mesaRegistros.map((x) => x.created_at || x.criado_em).filter(Boolean).sort()[0] || null,
      mesa_aprovado_em: mesaRegistros.filter((x) => x.aprovacao_status === 'aprovada')
        .map((x) => x.aprovacao_decidida_em).filter(Boolean).sort()[0] || null,
      transportes: transportesDe([...freights, ...(mesa?.fretes || [])]),
      proxima_acao: derivarProximaAcao(statusExterno, { requestId: r.id }),
      atualizado_em: [r.updated_at, ...mesaRegistros.map((x) => x.aprovacao_decidida_em || x.created_at || x.criado_em)].filter(Boolean).sort().pop() || r.updated_at,
    };
  });

  return { itens };
}

// Detalhe de UMA operação (§53). Conciso: resumo, situação, linha do tempo e o
// que exige ação. Documentos e comprovantes são carregados pela própria tela,
// pelo serviço de documentos, que aplica a fronteira de novo.
async function obterMinhaOperacao(supabase, { portalUserId, requestId }) {
  const context = await loadPortalContext(supabase, { portalUserId });
  const { data: request, error } = await scopeRequestsQuery(
    supabase.from('shipper_transport_requests').select('*').eq('id', requestId),
    context,
  ).maybeSingle();
  throwDb(error, 'Não foi possível carregar a operação.');
  if (!request) {
    // 404 deliberado para objeto fora da fronteira (§101): não confirmamos que
    // a solicitação existe para quem não pode vê-la.
    throw new ShipperPortalError('Operação não encontrada.', { status: 404, code: 'request_not_found' });
  }

  const { campaignsById, freightsByCampaign, quantidadePorCampanha, mesaPorRequest } = await carregarOperacoes(supabase, [request]);
  const campaign = request.campaign_id ? campaignsById.get(request.campaign_id) || null : null;
  const freights = campaign ? (freightsByCampaign.get(campaign.id) || []) : [];
  const comprovantes = await carregarComprovantesCompartilhados(supabase, {
    shipperOrgId: context.shipperOrgId, requestIds: [request.id],
  });
  const comprovanteEm = comprovantes.get(request.id) || null;

  const { data: origens } = await supabase
    .from('shipper_transport_request_origins')
    .select('nome, quantidade, quantity_unit, ordem')
    .eq('request_id', request.id).order('ordem', { ascending: true });

  const quantidade = campaign ? quantidadePorCampanha.get(campaign.id) || null : null;
  const mesa = mesaPorRequest.get(request.id) || null;
  const statusExterno = derivarStatusExterno({
    request, campaign, freights, temComprovante: Boolean(comprovanteEm), quantidade, mesa,
  });

  return {
    request_id: request.id,
    reference_code: request.reference_code,
    cargo_name: request.cargo_name,
    destination_name: request.destination_name,
    quantity_unit: request.quantity_unit,
    origens: (origens || []).map((o) => ({ nome: o.nome, quantidade: Number(o.quantidade) })),
    total_quantidade: (origens || []).reduce((s, o) => s + Number(o.quantidade || 0), 0),
    window_start: request.window_start,
    window_end: request.window_end,
    notes: request.notes,
    status_externo: statusExterno,
    status_rotulo: ROTULO[statusExterno],
    // Motivo só é exibido quando é uma mensagem que a transportadora escreveu
    // PARA o embarcador (ajuste ou recusa).
    motivo_transportadora: ['CHANGES_REQUESTED', 'REJECTED'].includes(request.status)
      ? request.decision_reason : null,
    versao_atual: request.current_submission_version ?? null,
    revisoes: request.revision_count ?? 0,
    // Existir comprovante NÃO significa operação concluída (§44): um
    // comprovante de uma viagem parcial é prova daquela viagem, não da entrega
    // inteira. Os dois campos são deliberadamente independentes.
    comprovante_disponivel: Boolean(comprovanteEm),
    // Progresso em quantidade, quando é possível medir com confiança. Só o que
    // o cliente entende: quanto da carga dele chegou e quanto ainda falta.
    // Nada de viagens, veículos ou plano — isso é planejamento interno.
    entrega: quantidade && quantidade.conclusivo ? {
      unidade: 'ton',
      solicitado: quantidade.target,
      entregue: quantidade.completed,
      restante: quantidade.remaining,
      concluida: entregaCompleta({ quantidade, mesa, freights }),
    } : null,
    transportes: transportesDe([...freights, ...(mesa?.fretes || [])]),
    proxima_acao: derivarProximaAcao(statusExterno, { requestId: request.id }),
    linha_do_tempo: montarLinhaDoTempo({
      request, campaign, freights, comprovanteEm, quantidade, mesa,
    }),
    atualizado_em: request.updated_at,
  };
}

// Resumo para a home do portal (§79): o que precisa de atenção primeiro.
async function resumoInicio(supabase, { portalUserId, relationshipId = null }) {
  const { itens } = await listarMinhasOperacoes(supabase, { portalUserId, relationshipId });
  const precisamAtencao = itens.filter((i) => i.proxima_acao.tipo === 'REVISAR');
  // PARCIALMENTE_ENTREGUE entra aqui porque É uma operação em curso: parte da
  // carga do cliente continua esperando. Ficar de fora produzia o pior estado
  // possível da home — os três blocos vazios e o texto "nenhuma ação é
  // necessária" para quem tem carga por entregar (VIS-03).
  const emAndamento = itens.filter((i) => [
    EXTERNAL_STATUS.EM_ANALISE, EXTERNAL_STATUS.ACEITA, EXTERNAL_STATUS.EM_PLANEJAMENTO,
    EXTERNAL_STATUS.AGENDADA, EXTERNAL_STATUS.EM_TRANSPORTE,
    EXTERNAL_STATUS.PARCIALMENTE_ENTREGUE,
  ].includes(i.status_externo));
  const comComprovante = itens.filter((i) => i.comprovante_disponivel);

  // `recentes` foi removido: era calculado, trafegado e nunca renderizado
  // (VIS-11). Um bloco passivo a mais na home não resolveria o VIS-03 — quem
  // resolve é `PARCIALMENTE_ENTREGUE` estar em `em_andamento`, acima.
  return {
    precisam_atencao: precisamAtencao,
    em_andamento: emAndamento.slice(0, 10),
    comprovantes_disponiveis: comComprovante.slice(0, 10),
    contadores: {
      precisam_atencao: precisamAtencao.length,
      em_andamento: emAndamento.length,
      comprovantes_disponiveis: comComprovante.length,
      total: itens.length,
    },
  };
}

// Notificações REAIS do embarcador, derivadas dos eventos que já existem
// (decisão da transportadora, comprovante compartilhado). Sem tabela nova:
// a chave é estável por evento e a tela guarda o "visto até" por usuário.
// Nada aqui inventa evento: só entra o que tem carimbo real no banco.
function derivarNotificacoes(itens) {
  const eventos = [];
  for (const i of itens || []) {
    const ref = i.reference_code || 'Pedido';
    if (i.status_externo === EXTERNAL_STATUS.AJUSTES_SOLICITADOS) {
      // P1-4: a chave NÃO pode carregar atualizado_em — qualquer toque no
      // registro mudava a chave e a notificação já vista reabria como nova.
      // A identidade do evento é a versão avaliada: mesma rodada, mesma
      // chave; correção + novo pedido de ajustes (outra versão), chave nova.
      eventos.push({ chave: `ajustes:${i.request_id}:v${i.versao_atual ?? ''}`, tipo: 'AJUSTES_SOLICITADOS',
        titulo: 'A transportadora pediu ajustes', mensagem: `${ref}: corrija o pedido para ele voltar à análise.`,
        request_id: i.request_id, em: i.atualizado_em, acao: 'REVISAR' });
    } else if ((i.status_externo === EXTERNAL_STATUS.ACEITA || i.status_externo === EXTERNAL_STATUS.EM_PLANEJAMENTO
      || i.status_externo === EXTERNAL_STATUS.AGENDADA || i.status_externo === EXTERNAL_STATUS.EM_TRANSPORTE) && !i.mesa_aprovado_em && !i.mesa_lancado_em) {
      eventos.push({ chave: `aceito:${i.request_id}`, tipo: 'PEDIDO_ACEITO',
        titulo: 'Pedido aceito pela transportadora', mensagem: `${ref}: ${i.status_rotulo}.`,
        request_id: i.request_id, em: i.atualizado_em, acao: 'ACOMPANHAR' });
    } else if (i.status_externo === EXTERNAL_STATUS.RECUSADA) {
      eventos.push({ chave: `recusado:${i.request_id}`, tipo: 'PEDIDO_RECUSADO',
        titulo: 'Pedido não atendido', mensagem: `${ref}: veja o motivo da transportadora.`,
        request_id: i.request_id, em: i.atualizado_em, acao: 'VER' });
    }
    if (i.mesa_aprovado_em) {
      eventos.push({ chave: `mesa-aprovado:${i.request_id}`, tipo: 'PEDIDO_ACEITO',
        titulo: 'Transporte aprovado pela transportadora', mensagem: `${ref}: ${i.status_rotulo}.`,
        request_id: i.request_id, em: i.mesa_aprovado_em, acao: 'ACOMPANHAR' });
    } else if (i.mesa_lancado_em) {
      eventos.push({ chave: `mesa-lancado:${i.request_id}`, tipo: 'PEDIDO_ACEITO',
        titulo: 'Pedido lançado pela transportadora', mensagem: `${ref}: ${i.status_rotulo}.`,
        request_id: i.request_id, em: i.mesa_lancado_em, acao: 'ACOMPANHAR' });
    }
    if (i.comprovante_disponivel) {
      eventos.push({ chave: `comprovante:${i.request_id}`, tipo: 'COMPROVANTE_DISPONIVEL',
        titulo: 'Comprovante disponível', mensagem: `${ref}: o comprovante de entrega já está no portal.`,
        request_id: i.request_id, em: i.atualizado_em, acao: 'VER_COMPROVANTE' });
    }
    if (i.status_externo === EXTERNAL_STATUS.ENTREGUE) {
      eventos.push({ chave: `entregue:${i.request_id}`, tipo: 'ENTREGA_CONCLUIDA',
        titulo: 'Entrega concluída', mensagem: `${ref}: a carga foi entregue.`,
        request_id: i.request_id, em: i.atualizado_em, acao: 'VER' });
    }
  }
  return eventos.sort((a, b) => new Date(b.em || 0) - new Date(a.em || 0));
}

async function listarNotificacoes(supabase, { portalUserId, relationshipId = null }) {
  const { itens } = await listarMinhasOperacoes(supabase, { portalUserId, relationshipId });
  const notificacoes = derivarNotificacoes(itens);
  return { notificacoes, total: notificacoes.length };
}

// Pendências = só o que aguarda ação DO EMBARCADOR (corrigir pedido). Não é
// a lista de pedidos disfarçada: sem ação dele, a lista vem vazia.
async function listarPendencias(supabase, { portalUserId, relationshipId = null }) {
  const { itens } = await listarMinhasOperacoes(supabase, { portalUserId, relationshipId });
  const pendencias = itens.filter((i) => i.proxima_acao?.tipo === 'REVISAR');
  return { pendencias, total: pendencias.length };
}

module.exports = {
  derivarNotificacoes,
  referenciaNaObservacao,
  derivarStatusMesa,
  listarNotificacoes,
  listarPendencias,
  EXTERNAL_STATUS,
  ROTULO,
  REQUEST_STATUS_TO_EXTERNAL,
  CAMPAIGN_STATUS_TO_EXTERNAL,
  derivarStatusExterno,
  derivarProximaAcao,
  montarLinhaDoTempo,
  listarMinhasOperacoes,
  obterMinhaOperacao,
  resumoInicio,
};
