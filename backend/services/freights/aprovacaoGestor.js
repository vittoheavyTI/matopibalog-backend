'use strict';
// Aprovação do gestor configurável por empresa (2026-12-21).
// Opção em empresas.config_empresa.exige_aprovacao_gestor_frete (JSON já
// existente, sem migration para a opção). Desligada (padrão): Comercial fecha
// direto, como sempre. Ligada: quem NÃO tem launch.approve lança aguardando;
// gestor aprova/recusa e só então motorista é notificado/chamado. Quem já
// pode aprovar (gestor/administrador lançando) fecha direto com registro —
// empresa de uma pessoa não trava esperando a si mesma.
const rechamadaManual = require('../freightCalls/rechamadaManual');

const CHAVE_CONFIG = 'exige_aprovacao_gestor_frete';

function exigeAprovacaoGestor(configEmpresa) {
  return Boolean(configEmpresa && typeof configEmpresa === 'object'
    && configEmpresa[CHAVE_CONFIG] === true);
}

// 'aguardando' | 'aprovada' (quem lança já aprova) | 'nao_exigida'
function decidirAprovacao({ exige = false, criadorPodeAprovar = false } = {}) {
  if (!exige) return 'nao_exigida';
  return criadorPodeAprovar ? 'aprovada' : 'aguardando';
}

async function carregarExigeAprovacao(supabase, empresaId) {
  if (!empresaId) return false;
  try {
    const { data, error } = await supabase
      .from('empresas').select('config_empresa').eq('id', empresaId).maybeSingle();
    if (error) return false;
    return exigeAprovacaoGestor(data?.config_empresa);
  } catch (_) {
    return false;
  }
}

// Migration 140 ainda não aplicada: opção ligada NÃO pode degradar em
// silêncio para fechar direto (seria furar a trava que a empresa pediu).
// Responde 503 nomeando a migration, como 129/132.
function ehSchemaAprovacaoAusente(error) {
  const texto = `${error?.code || ''} ${error?.message || ''} ${error?.details || ''}`;
  return /aprovacao_status|aprovacao_solicitada_por|aprovacao_decidida|aprovacao_motivo|aguardando_aprovacao/.test(texto)
    && (error?.code === 'PGRST204' || error?.code === '42703' || error?.code === '23514'
      || /column|check constraint|schema cache/i.test(texto));
}

class AprovacaoSchemaError extends Error {
  constructor() {
    super('A aprovação do gestor está ligada nesta empresa, mas a migration 140 ainda não foi aplicada. Aplique a migration 140 para lançar fretes com aprovação.');
    this.status = 503;
    this.code = 'aprovacao_gestor_schema_missing';
  }
}

module.exports = {
  CHAVE_CONFIG,
  exigeAprovacaoGestor,
  decidirAprovacao,
  carregarExigeAprovacao,
  ehSchemaAprovacaoAusente,
  AprovacaoSchemaError,
  mapearItemAprovacaoFrete,
  mapearItemAprovacaoChamada,
};

// --- Card da fila do gestor: tudo que já está persistido, sem inventar ---
// Cliente/embarcador contratante (migration 143): informado opcionalmente
// no lançamento (Mesa/Novo Frete/chamada). Ausente ou lançamento antigo:
// cliente_contratante null e o card mostra a lacuna — nunca inventado.
const numOuNull = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const textoOuNull = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);

// Ligação de re-chamada/inserção manual: colunas da migration 145 ou
// marcador na observação (antes dela) — auditoria visível ao gestor.
function ligacaoAuditoria(registro = {}) {
  const obs = String(registro.observacao_lancamento || '');
  const rech = /\[rechamada tentativa:(\d+) anterior:([\w-]+) resultado_anterior:([\w-]+)\]/.exec(obs);
  const manual = /\[insercao-manual chamada:([\w-]+) tentativas_expiradas:(\d+) caminho:([\w-]+)\]/.exec(obs);
  return {
    tentativa_numero: numOuNull(registro.tentativa_numero) || (rech ? Number(rech[1]) : 1),
    chamada_anterior_id: textoOuNull(registro.chamada_anterior_id) || (rech ? rech[2] : null),
    resultado_anterior: textoOuNull(registro.resultado_anterior) || (rech ? rech[3] : null),
    insercao_manual: registro.insercao_manual && typeof registro.insercao_manual === 'object'
      ? registro.insercao_manual
      : (manual ? {
        chamada_id: manual[1], tentativas_expiradas_sem_resposta: Number(manual[2]), caminho: manual[3],
      } : null),
  };
}

function mapearItemAprovacaoFrete(f = {}, nomesPorId = {}) {
  const rota = f.rota_estimativa && typeof f.rota_estimativa === 'object' ? f.rota_estimativa : null;
  const toneladas = numOuNull(f.toneladas);
  const valorFrete = numOuNull(f.valor_frete);
  const pct = numOuNull(f.motoristas?.percentual_comissao);
  const pagaComissao = f.motoristas?.paga_comissao === true && pct !== null && pct > 0;
  return {
    tipo: 'frete', id: f.id, origem: f.origem, destino: f.destino,
    cliente_contratante: textoOuNull(f.cliente_contratante),
    origem_detalhada: textoOuNull(rota?.resolved_origin) || textoOuNull(rota?.origin) || f.origem,
    destino_exato: textoOuNull(rota?.resolved_destination) || textoOuNull(rota?.destination) || f.destino,
    pontos_coleta: [],
    carga_descricao: null,
    observacao_lancamento: textoOuNull(f.observacao_lancamento),
    equipamento: null,
    valor_frete: valorFrete, valor_total_estimado: valorFrete,
    modalidade_calculo: f.modalidade_calculo || null,
    toneladas, peso_total_kg: toneladas !== null ? toneladas * 1000 : null,
    valor_tonelada: numOuNull(f.valor_tonelada)
      ?? (valorFrete !== null && toneladas ? valorFrete / toneladas : null),
    valor_km: numOuNull(f.valor_km), valor_tonelada_km: numOuNull(f.valor_tonelada_km),
    caminhoes_necessarios: 1,
    distancia_km: numOuNull(rota?.distance_km),
    duracao_minutos: numOuNull(rota?.duration_minutes),
    pedagio: numOuNull(rota?.tolls_amount) ?? numOuNull(rota?.cost?.tolls_cost),
    custo_rota_estimado: numOuNull(rota?.cost?.estimated_route_cost),
    data: f.data || null,
    motorista_nome: f.motoristas?.usuarios?.nome || null,
    motorista_placa: textoOuNull(f.placa) || textoOuNull(f.motoristas?.placa_veiculo),
    comissao_percentual: pagaComissao ? pct : null,
    comissao_estimada: pagaComissao && valorFrete !== null ? (valorFrete * pct) / 100 : null,
    quem_recebeu: textoOuNull(f.quem_recebeu),
    solicitada_por: f.aprovacao_solicitada_por || null,
    solicitada_por_nome: nomesPorId[f.aprovacao_solicitada_por] || null,
    created_at: f.criado_em || null,
    ...ligacaoAuditoria(f),
  };
}

function mapearItemAprovacaoChamada(c = {}, nomesPorId = {}) {
  const pesoKg = numOuNull(c.peso_total_kg);
  const caminhoes = numOuNull(c.caminhoes_necessarios) || 1;
  const porTonelada = c.modalidade_valor === 'valor_por_tonelada';
  const valorUnitario = numOuNull(c.valor_unitario);
  const valorPorCaminhao = numOuNull(c.valor_por_caminhao);
  const valorTotal = porTonelada
    ? (valorUnitario !== null && pesoKg ? valorUnitario * (pesoKg / 1000) : null)
    : (valorPorCaminhao !== null ? valorPorCaminhao * caminhoes
      : (valorUnitario !== null ? valorUnitario * caminhoes : null));
  const pontos = Array.isArray(c.pontos_coleta) ? c.pontos_coleta : [];
  return {
    tipo: 'chamada', id: c.id, origem: c.origem, destino: c.destino,
    cliente_contratante: textoOuNull(c.cliente_contratante),
    origem_detalhada: c.origem,
    destino_exato: c.destino,
    pontos_coleta: pontos.map((p) => ({
      nome: textoOuNull(p?.nome), endereco: textoOuNull(p?.endereco),
      peso_kg: numOuNull(p?.peso_kg),
    })),
    carga_descricao: textoOuNull(c.carga_descricao),
    observacao_lancamento: textoOuNull(c.observacao_lancamento),
    equipamento: textoOuNull(c.equipamento),
    peso_total_kg: pesoKg,
    toneladas: pesoKg !== null ? pesoKg / 1000 : null,
    caminhoes_necessarios: caminhoes,
    valor_por_caminhao: valorPorCaminhao,
    modalidade_valor: c.modalidade_valor || null,
    valor_unitario: valorUnitario,
    valor_tonelada: porTonelada ? valorUnitario
      : (valorTotal !== null && pesoKg ? valorTotal / (pesoKg / 1000) : null),
    valor_total_estimado: valorTotal,
    escopo_motoristas: textoOuNull(c.escopo_motoristas),
    validade_minutos: numOuNull(c.aprovacao_validade_minutos),
    exigir_equipamento: c.aprovacao_exigir_equipamento === true,
    incluir_em_viagem: c.aprovacao_incluir_em_viagem === true,
    capacidade_minima_kg: numOuNull(c.aprovacao_capacidade_minima_kg),
    distancia_maxima_km: numOuNull(c.aprovacao_distancia_maxima_km),
    expires_at: c.expires_at || null,
    solicitada_por: c.aprovacao_solicitada_por || c.created_by || null,
    solicitada_por_nome: nomesPorId[c.aprovacao_solicitada_por] || nomesPorId[c.created_by] || null,
    created_at: c.created_at || null,
    ...ligacaoAuditoria(c),
  };
}

// --- Acompanhamento pós-aprovação (etapa Gestor) ---
// Depois de aprovar, o gestor continua vendo a decisão e o desfecho:
// chamada aberta aguardando resposta, quantos aceitos/confirmados de
// quantos caminhões, recusados, expirada/cancelada/sem motoristas,
// motorista que aceitou (nome/placa), frete materializado e validade.
function statusEfetivoChamada(c = {}, ofertas = [], agora = Date.now()) {
  if (c.aprovacao_status === 'recusada') return 'recusada_gestor';
  const necessarios = numOuNull(c.caminhoes_necessarios) || 1;
  const confirmados = ofertas.filter((o) => o.status === 'aceita').length;
  const pendentes = ofertas.filter((o) => o.status === 'pendente').length;
  const recusadas = ofertas.filter((o) => o.status === 'recusada').length;
  const vencida = c.expires_at && new Date(c.expires_at).getTime() <= agora;
  if (c.status === 'aberta' && vencida && confirmados < necessarios) return 'expirada';
  if (c.status === 'sem_motoristas'
    || (c.status === 'aberta' && !vencida && ofertas.length > 0 && pendentes === 0
      && recusadas > 0 && confirmados < necessarios)) return 'sem_motoristas';
  return c.status || null;
}

function mapearAcompanhamentoChamada(c = {}, ofertas = [], ctx = {}) {
  const nomes = ctx.nomesPorId || {};
  const placas = ctx.placasPorMotorista || {};
  const fretesPorId = ctx.fretesPorId || {};
  const base = mapearItemAprovacaoChamada(c, nomes);
  const aceitas = ofertas.filter((o) => o.status === 'aceita');
  return {
    ...base,
    aprovacao_status: c.aprovacao_status || null,
    decidida_por_nome: nomes[c.aprovacao_decidida_por] || null,
    decidida_em: c.aprovacao_decidida_em || null,
    aprovacao_observacao: textoOuNull(c.aprovacao_observacao),
    motivo_recusa: textoOuNull(c.aprovacao_motivo_recusa),
    chamada_status: c.status || null,
    status_efetivo: statusEfetivoChamada(c, ofertas, ctx.agora),
    expires_at: c.expires_at || null,
    confirmados: aceitas.length,
    aguardando_resposta: ofertas.filter((o) => o.status === 'pendente').length,
    recusados: ofertas.filter((o) => o.status === 'recusada').length,
    aceitos: aceitas.map((o) => ({
      motorista_nome: nomes[o.motorista_id] || null,
      placa: textoOuNull(fretesPorId[o.frete_id]?.placa) || textoOuNull(placas[o.motorista_id]),
      frete_id: o.frete_id || null,
      frete_status: fretesPorId[o.frete_id]?.status || null,
      respondido_em: o.responded_at || null,
    })),
  };
}

function mapearAcompanhamentoFrete(f = {}, nomesPorId = {}) {
  const base = mapearItemAprovacaoFrete(f, nomesPorId);
  return {
    ...base,
    aprovacao_status: f.aprovacao_status || null,
    decidida_por_nome: nomesPorId[f.aprovacao_decidida_por] || null,
    decidida_em: f.aprovacao_decidida_em || null,
    aprovacao_observacao: textoOuNull(f.aprovacao_observacao),
    motivo_recusa: textoOuNull(f.aprovacao_motivo_recusa),
    frete_status: f.status || null,
    status_efetivo: f.aprovacao_status === 'recusada' ? 'recusada_gestor' : (f.status || null),
    confirmados: f.aprovacao_status === 'aprovada' ? 1 : 0,
    aguardando_resposta: 0,
    recusados: 0,
    aceitos: f.aprovacao_status === 'aprovada' ? [{
      motorista_nome: base.motorista_nome, placa: base.motorista_placa,
      frete_id: f.id, frete_status: f.status || null, respondido_em: null,
    }] : [],
  };
}

// Acompanhamento do gestor: um card por cadeia de re-chamadas. Cada
// tentativa aprovada é uma linha em freight_calls e aparecia como
// decisão recente própria (tentativas 2, 3, 4 da mesma operação).
// Agrupa só itens tipo 'chamada' — frete (inclusive inserção manual
// originada de uma chamada) continua card próprio, nunca absorvido.
// O card resultante é o da tentativa vigente (estado/contadores/aceitos
// dela), com as anteriores em historico_tentativas/total_tentativas.
// A fila de pendentes NÃO passa por aqui: cada aguardando precisa da
// decisão do gestor individualmente.
function agruparAcompanhamentoRecentes(itens = []) {
  return rechamadaManual.agruparCadeiasChamadas(itens, {
    ehChamada: (item) => item?.tipo === 'chamada',
  });
}

module.exports.agruparAcompanhamentoRecentes = agruparAcompanhamentoRecentes;
module.exports.mapearAcompanhamentoChamada = mapearAcompanhamentoChamada;
module.exports.mapearAcompanhamentoFrete = mapearAcompanhamentoFrete;
module.exports.statusEfetivoChamada = statusEfetivoChamada;
