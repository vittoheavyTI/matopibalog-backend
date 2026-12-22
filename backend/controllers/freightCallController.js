'use strict';

// Endpoints da chamada de frete estilo Uber (migration 129).
// Gestor (freight.create): preview, criar, listar, cancelar.
// Motorista (freight.view + identidade do token): minhas ofertas, aceitar,
// recusar, disponibilidade própria (compatibilidade: aprovado e ativo já
// nasce ativado; somente_disponiveis é aceito e ignorado). Identidade SEMPRE
// do token — nunca de
// motorista_id no corpo/query; a ownership da oferta é revalidada na RPC.

const supabase = require('../config/supabase');
const freightCallService = require('../services/freightCalls/freightCallService');
const { carregarExigeAprovacao, decidirAprovacao } = require('../services/freights/aprovacaoGestor');
const { ensureEffective } = require('../middlewares/requirePermission');

function responderErro(res, error) {
  if (error && typeof error.status === 'number' && error.code) {
    return res.status(error.status).json({
      message: error.message,
      code: error.code,
      details: error.details || undefined,
    });
  }
  console.error('[freightCallController] erro:', error?.message || error);
  return res.status(500).json({ message: 'Erro ao processar a chamada de frete.' });
}

function motoristaId(req) {
  return req.user?.uid || req.user?.id || null;
}

// Unidade operacional selecionada no escopo (quando houver seleção válida);
// sem seleção, a chamada nasce sem unidade e o frete herda a do motorista.
function unidadeSelecionada(req) {
  const scope = req.operationalScope;
  return scope?.selected_unit_id || null;
}

// POST /freight-calls/preview
const preview = async (req, res) => {
  try {
    const resultado = await freightCallService.preview(supabase, {
      empresaId: req.empresa_id,
      pesoTotalKg: req.body.peso_total_kg,
      pontosColeta: req.body.pontos_coleta || null,
      equipamento: req.body.equipamento || null,
      exigirEquipamento: req.body.exigir_equipamento === true,
      somenteDisponiveis: req.body.somente_disponiveis !== false,
      incluirEmViagem: req.body.incluir_em_viagem === true,
      escopoMotoristas: req.body.escopo_motoristas || 'frota_propria',
      modalidadeValor: req.body.modalidade_valor || 'valor_fixo_caminhao',
      valorUnitario: req.body.valor_unitario ?? req.body.valor_por_caminhao ?? null,
      origemLatitude: req.body.origem_latitude ?? null,
      origemLongitude: req.body.origem_longitude ?? null,
      capacidadeMinimaKg: req.body.capacidade_minima_kg ?? null,
      distanciaMaximaKm: req.body.distancia_maxima_km ?? null,
      motoristasExcluidosIds: req.body.motoristas_excluidos_ids || null,
      capacidadeMinimaKg: req.body.capacidade_minima_kg ?? null,
      distanciaMaximaKm: req.body.distancia_maxima_km ?? null,
      motoristasExcluidosIds: req.body.motoristas_excluidos_ids || null,
    });
    return res.json(resultado);
  } catch (error) {
    return responderErro(res, error);
  }
};

// POST /freight-calls
const criar = async (req, res) => {
  try {
    const exigeAprovacao = await carregarExigeAprovacao(supabase, req.empresa_id);
    let criadorPodeAprovar = req.user?.is_super_admin === true;
    if (exigeAprovacao && !criadorPodeAprovar) {
      const eff = await ensureEffective(req).catch(() => null);
      criadorPodeAprovar = eff?.permissions?.['launch.approve'] === true;
    }
    const aprovacaoStatus = decidirAprovacao({ exige: exigeAprovacao, criadorPodeAprovar });
    const chamada = await freightCallService.criarChamada(supabase, {
      aprovacaoStatus,
      aprovacaoSolicitadaPor: req.user?.uid || req.user?.id || null,
      empresaId: req.empresa_id,
      user: req.user,
      origem: req.body.origem,
      destino: req.body.destino,
      cargaDescricao: req.body.carga_descricao || null,
      observacaoLancamento: req.body.observacao_lancamento || null,
      clienteContratante: req.body.cliente_contratante || null,
      pesoTotalKg: req.body.peso_total_kg,
      pontosColeta: req.body.pontos_coleta || null,
      equipamento: req.body.equipamento || null,
      exigirEquipamento: req.body.exigir_equipamento === true,
      valorPorCaminhao: req.body.valor_por_caminhao ?? null,
      modalidadeValor: req.body.modalidade_valor || 'valor_fixo_caminhao',
      valorUnitario: req.body.valor_unitario ?? req.body.valor_por_caminhao ?? null,
      escopoMotoristas: req.body.escopo_motoristas || 'frota_propria',
      origemLatitude: req.body.origem_latitude ?? null,
      origemLongitude: req.body.origem_longitude ?? null,
      validadeMinutos: req.body.validade_minutos ?? 30,
      clientRequestId: req.body.client_request_id || null,
      motoristaIds: req.body.motorista_ids || null,
      somenteDisponiveis: req.body.somente_disponiveis !== false,
      incluirEmViagem: req.body.incluir_em_viagem === true,
      unidadeOperacionalId: unidadeSelecionada(req),
    });
    return res.status(chamada.replay ? 200 : 201).json(chamada);
  } catch (error) {
    return responderErro(res, error);
  }
};

async function contextoAprovacao(req) {
  const exigeAprovacao = await carregarExigeAprovacao(supabase, req.empresa_id);
  let criadorPodeAprovar = req.user?.is_super_admin === true;
  if (exigeAprovacao && !criadorPodeAprovar) {
    const eff = await ensureEffective(req).catch(() => null);
    criadorPodeAprovar = eff?.permissions?.['launch.approve'] === true;
  }
  return { exigeAprovacao, criadorPodeAprovar };
}

// POST /freight-calls/:id/rechamar — chamar novamente a encerrada sem preencher
const rechamar = async (req, res) => {
  try {
    const { exigeAprovacao, criadorPodeAprovar } = await contextoAprovacao(req);
    const chamada = await freightCallService.rechamarChamada(supabase, {
      empresaId: req.empresa_id, callId: req.params.id, user: req.user,
      validadeMinutos: req.body?.validade_minutos ?? null,
      alteracoes: req.body?.alteracoes || {},
      exigeAprovacao, criadorPodeAprovar,
    });
    return res.status(chamada.replay ? 200 : 201).json(chamada);
  } catch (error) {
    return responderErro(res, error);
  }
};

// POST /freight-calls/:id/insercao-manual — motorista manual auditado
const insercaoManual = async (req, res) => {
  try {
    const { exigeAprovacao, criadorPodeAprovar } = await contextoAprovacao(req);
    const resultado = await freightCallService.proporInsercaoManual(supabase, {
      empresaId: req.empresa_id, callId: req.params.id, user: req.user,
      motoristaId: req.body?.motorista_id || null,
      motivo: req.body?.motivo || null,
      clientRequestId: req.body?.client_request_id || null,
      exigeAprovacao, criadorPodeAprovar,
    });
    return res.status(resultado.replay ? 200 : 201).json(resultado);
  } catch (error) {
    return responderErro(res, error);
  }
};

// GET /freight-calls?status=aberta
const listar = async (req, res) => {
  try {
    const itens = await freightCallService.listarChamadas(supabase, {
      empresaId: req.empresa_id,
      status: req.query?.status || null,
    });
    return res.json({ itens });
  } catch (error) {
    return responderErro(res, error);
  }
};

// POST /freight-calls/:id/cancel
const cancelar = async (req, res) => {
  try {
    const chamada = await freightCallService.cancelarChamada(supabase, {
      empresaId: req.empresa_id,
      callId: req.params.id,
      user: req.user,
    });
    return res.json(chamada);
  } catch (error) {
    return responderErro(res, error);
  }
};

// GET /freight-calls/my-offers?status=pendente
const minhasOfertas = async (req, res) => {
  try {
    const itens = await freightCallService.minhasOfertas(supabase, {
      empresaId: req.empresa_id,
      motoristaId: motoristaId(req),
      status: req.query?.status || null,
    });
    return res.json({ itens });
  } catch (error) {
    return responderErro(res, error);
  }
};

// POST /freight-calls/offers/:offerId/accept
const aceitarOferta = async (req, res) => {
  try {
    const resultado = await freightCallService.aceitarOferta(supabase, {
      empresaId: req.empresa_id,
      offerId: req.params.offerId,
      motoristaId: motoristaId(req),
      user: req.user,
    });
    return res.json(resultado);
  } catch (error) {
    return responderErro(res, error);
  }
};

// POST /freight-calls/offers/:offerId/decline
const recusarOferta = async (req, res) => {
  try {
    const resultado = await freightCallService.recusarOferta(supabase, {
      empresaId: req.empresa_id,
      offerId: req.params.offerId,
      motoristaId: motoristaId(req),
      reason: req.body?.reason || null,
    });
    return res.json(resultado);
  } catch (error) {
    return responderErro(res, error);
  }
};

// GET /freight-calls/disponibilidade
const obterDisponibilidade = async (req, res) => {
  try {
    const resultado = await freightCallService.obterDisponibilidade(supabase, {
      empresaId: req.empresa_id,
      motoristaId: motoristaId(req),
    });
    return res.json(resultado);
  } catch (error) {
    return responderErro(res, error);
  }
};

// PUT /freight-calls/disponibilidade
const atualizarDisponibilidade = async (req, res) => {
  try {
    const resultado = await freightCallService.atualizarDisponibilidade(supabase, {
      empresaId: req.empresa_id,
      motoristaId: motoristaId(req),
      disponivel: req.body.disponivel,
      capacidadeCargaKg: req.body.capacidade_carga_kg,
      tipoCarreta: req.body.tipo_carreta,
      status: req.body.status, ate: req.body.ate,
      horarioInicioMin: req.body.horario_inicio_min, horarioFimMin: req.body.horario_fim_min,
      fusoOffsetMin: req.body.fuso_offset_min, pausaAutomaticaDescanso: req.body.pausa_automatica_descanso,
    });
    return res.json(resultado);
  } catch (error) {
    return responderErro(res, error);
  }
};

module.exports = {
  preview,
  criar,
  listar,
  cancelar,
  rechamar,
  insercaoManual,
  minhasOfertas,
  aceitarOferta,
  recusarOferta,
  obterDisponibilidade,
  atualizarDisponibilidade,
};
