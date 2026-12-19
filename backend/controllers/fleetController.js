'use strict';

const supabase = require('../config/supabase');
const fleet = require('../services/fleet/fleetService');
const pendencias = require('../services/pendencias/pendenciasService');
const notificacaoService = require('../services/notificacaoService');
const { resolverUnidadeAtivoPai } = require('../services/fleet/unidadeAtivoPai');
const { buildCorrelationContext } = require('../services/verifiability/correlationContext');

function responderErro(res, error) {
  if (error instanceof fleet.FleetError || error instanceof pendencias.PendenciaError) {
    return res.status(error.status).json({ message: error.message, code: error.code });
  }
  console.error('[fleetController] erro:', error?.message || error);
  return res.status(500).json({ message: 'Erro ao processar frota.' });
}


// Notificação operacional (fire-and-forget): responsáveis da empresa e
// motorista afetado, menos o autor. Nunca quebra a operação principal.
function notificarFrota(req, { tipo, titulo, mensagem, entidadeTipo, item, motoristaId = null }) {
  const entidadeId = item?.id || req.params?.id || null;
  const versao = item?.updated_at || item?.created_at || entidadeId || Date.now();
  // Item filho sem unidade: resolve a do ativo/composição pai (Frente S)
  // antes de notificar, sem atrasar a resposta (fire-and-forget).
  void (async () => {
    const unidade = await resolverUnidadeAtivoPai(supabase, req.empresa_id, item);
    await notificacaoService.notificarEventoOperacional({
      empresa_id: req.empresa_id,
      actor_id: req.user?.uid || req.user?.id || null,
      motorista_id: motoristaId || item?.driver_id || item?.motorista_id || req.body?.driver_id || null,
      tipo, titulo, mensagem,
      entidade_tipo: entidadeTipo,
      entidade_id: entidadeId,
      event_key: `${tipo}:${entidadeTipo}:${entidadeId}:${versao}`,
      unidade_operacional_id: unidade,
    });
  })().catch(() => {});
}

const visaoOperacional = async (req, res) => {
  try {
    const dados = await fleet.getOverview(supabase, { empresaId: req.empresa_id, query: req.query, operationalScope: req.operationalScope });
    return res.json(dados);
  } catch (error) {
    return responderErro(res, error);
  }
};

const listarAtivos = async (req, res) => {
  try {
    const itens = await fleet.listAssets(supabase, { empresaId: req.empresa_id, query: req.query, operationalScope: req.operationalScope });
    return res.json({ itens });
  } catch (error) {
    return responderErro(res, error);
  }
};

const detalharAtivo = async (req, res) => {
  try {
    const item = await fleet.getAssetDetail(supabase, { empresaId: req.empresa_id, assetId: req.params.id, operationalScope: req.operationalScope });
    return res.json(item);
  } catch (error) {
    return responderErro(res, error);
  }
};

const criarAtivo = async (req, res) => {
  try {
    const item = await fleet.createAsset(supabase, { empresaId: req.empresa_id, user: req.user, body: req.body || {}, operationalScope: req.operationalScope });
    notificarFrota(req, { tipo: 'frota_ativo_criado', titulo: 'Novo ativo na frota', mensagem: 'Um ativo foi cadastrado na frota.', entidadeTipo: 'fleet_asset', item });
    return res.status(201).json(item);
  } catch (error) {
    return responderErro(res, error);
  }
};

const atualizarAtivo = async (req, res) => {
  try {
    const item = await fleet.updateAsset(supabase, { empresaId: req.empresa_id, user: req.user, id: req.params.id, body: req.body || {}, operationalScope: req.operationalScope });
    notificarFrota(req, { tipo: 'frota_ativo_atualizado', titulo: 'Ativo atualizado', mensagem: 'Um ativo da frota foi atualizado.', entidadeTipo: 'fleet_asset', item });
    return res.json(item);
  } catch (error) {
    return responderErro(res, error);
  }
};

const listarComposicoes = async (req, res) => {
  try {
    const itens = await fleet.listCompositions(supabase, { empresaId: req.empresa_id, operationalScope: req.operationalScope });
    return res.json({ itens });
  } catch (error) {
    return responderErro(res, error);
  }
};

const detalharComposicao = async (req, res) => {
  try {
    const item = await fleet.getCompositionDetail(supabase, {
      empresaId: req.empresa_id,
      compositionId: req.params.id,
      operationalScope: req.operationalScope,
    });
    return res.json(item);
  } catch (error) {
    return responderErro(res, error);
  }
};

const criarComposicao = async (req, res) => {
  try {
    const item = await fleet.createComposition(supabase, { empresaId: req.empresa_id, user: req.user, body: req.body || {}, operationalScope: req.operationalScope });
    notificarFrota(req, { tipo: 'frota_composicao_criada', titulo: 'Nova composição', mensagem: 'Uma composição foi montada.', entidadeTipo: 'vehicle_composition', item });
    return res.status(201).json(item);
  } catch (error) {
    return responderErro(res, error);
  }
};

const adicionarMembroComposicao = async (req, res) => {
  try {
    const item = await fleet.addCompositionMember(supabase, {
      empresaId: req.empresa_id,
      user: req.user,
      compositionId: req.params.id,
      body: req.body || {},
      operationalScope: req.operationalScope,
    });
    notificarFrota(req, { tipo: 'frota_composicao_membro', titulo: 'Composição alterada', mensagem: 'Um ativo foi adicionado a uma composição.', entidadeTipo: 'vehicle_composition', item });
    return res.status(201).json(item);
  } catch (error) {
    return responderErro(res, error);
  }
};

const encerrarMembroComposicao = async (req, res) => {
  try {
    const item = await fleet.endCompositionMember(supabase, {
      empresaId: req.empresa_id,
      memberId: req.params.memberId,
      body: req.body || {},
      operationalScope: req.operationalScope,
    });
    notificarFrota(req, { tipo: 'frota_composicao_membro', titulo: 'Composição alterada', mensagem: 'Um ativo saiu de uma composição.', entidadeTipo: 'vehicle_composition', item });
    return res.json(item);
  } catch (error) {
    return responderErro(res, error);
  }
};

const criarVinculoMotorista = async (req, res) => {
  try {
    const item = await fleet.createDriverAssignment(supabase, { empresaId: req.empresa_id, user: req.user, body: req.body || {}, operationalScope: req.operationalScope });
    notificarFrota(req, { tipo: 'frota_motorista_atribuido', titulo: 'Motorista atribuído', mensagem: 'Um motorista foi vinculado a ativo/composição.', entidadeTipo: 'driver_assignment', item });
    return res.status(201).json(item);
  } catch (error) {
    return responderErro(res, error);
  }
};

const trocarMotorista = async (req, res) => {
  try {
    const item = await fleet.driverHandoff(supabase, {
      empresaId: req.empresa_id,
      user: req.user,
      body: req.body || {},
      operationalScope: req.operationalScope,
      correlation: req.correlation || buildCorrelationContext({ headers: req.headers }),
    });
    notificarFrota(req, { tipo: 'frota_motorista_trocado', titulo: 'Troca de motorista', mensagem: 'O motorista do ativo/composição foi trocado.', entidadeTipo: 'driver_assignment', item });
    return res.status(201).json(item);
  } catch (error) {
    return responderErro(res, error);
  }
};

const encerrarVinculoMotorista = async (req, res) => {
  try {
    const item = await fleet.endDriverAssignment(supabase, { empresaId: req.empresa_id, assignmentId: req.params.id, body: req.body || {}, operationalScope: req.operationalScope });
    notificarFrota(req, { tipo: 'frota_motorista_desvinculado', titulo: 'Motorista desvinculado', mensagem: 'Um vínculo de motorista foi encerrado.', entidadeTipo: 'driver_assignment', item });
    return res.json(item);
  } catch (error) {
    return responderErro(res, error);
  }
};

const criarVinculoFrete = async (req, res) => {
  try {
    const item = await fleet.createFreightAssignment(supabase, { empresaId: req.empresa_id, user: req.user, body: req.body || {}, operationalScope: req.operationalScope });
    notificarFrota(req, { tipo: 'frota_frete_vinculado', titulo: 'Ativo vinculado ao frete', mensagem: 'Um ativo/composição foi vinculado a um frete.', entidadeTipo: 'freight_assignment', item });
    return res.status(201).json(item);
  } catch (error) {
    return responderErro(res, error);
  }
};

const listarPneus = async (req, res) => {
  try {
    const itens = await fleet.listTires(supabase, { empresaId: req.empresa_id, query: req.query, operationalScope: req.operationalScope });
    return res.json({ itens });
  } catch (error) {
    return responderErro(res, error);
  }
};

const criarPneu = async (req, res) => {
  try {
    const item = await fleet.createTire(supabase, { empresaId: req.empresa_id, user: req.user, body: req.body || {}, operationalScope: req.operationalScope });
    notificarFrota(req, { tipo: 'frota_pneu_criado', titulo: 'Novo pneu', mensagem: 'Um pneu foi cadastrado.', entidadeTipo: 'tire', item });
    return res.status(201).json(item);
  } catch (error) {
    return responderErro(res, error);
  }
};

const instalarPneu = async (req, res) => {
  try {
    const item = await fleet.installTire(supabase, { empresaId: req.empresa_id, user: req.user, tireId: req.params.id, body: req.body || {}, operationalScope: req.operationalScope });
    notificarFrota(req, { tipo: 'frota_pneu_instalado', titulo: 'Pneu instalado', mensagem: 'Um pneu foi instalado em um ativo.', entidadeTipo: 'tire', item });
    return res.status(201).json(item);
  } catch (error) {
    return responderErro(res, error);
  }
};

const removerInstalacaoPneu = async (req, res) => {
  try {
    const item = await fleet.removeTireInstallation(supabase, { empresaId: req.empresa_id, installationId: req.params.id, body: req.body || {}, operationalScope: req.operationalScope });
    notificarFrota(req, { tipo: 'frota_pneu_removido', titulo: 'Pneu removido', mensagem: 'Um pneu foi removido de um ativo.', entidadeTipo: 'tire', item });
    return res.json(item);
  } catch (error) {
    return responderErro(res, error);
  }
};

const criarEventoPneu = async (req, res) => {
  try {
    const item = await fleet.createTireEvent(supabase, { empresaId: req.empresa_id, user: req.user, tireId: req.params.id, body: req.body || {}, operationalScope: req.operationalScope });
    notificarFrota(req, { tipo: 'frota_pneu_evento', titulo: 'Evento de pneu', mensagem: 'Um evento de pneu foi registrado.', entidadeTipo: 'tire', item });
    return res.status(201).json(item);
  } catch (error) {
    return responderErro(res, error);
  }
};

const listarManutencoes = async (req, res) => {
  try {
    const itens = await fleet.listMaintenanceEvents(supabase, { empresaId: req.empresa_id, query: req.query, operationalScope: req.operationalScope });
    return res.json({ itens });
  } catch (error) {
    return responderErro(res, error);
  }
};

const criarManutencao = async (req, res) => {
  try {
    const item = await fleet.createMaintenanceEvent(supabase, { empresaId: req.empresa_id, user: req.user, body: req.body || {}, operationalScope: req.operationalScope });
    notificarFrota(req, { tipo: 'frota_manutencao_criada', titulo: 'Nova manutenção', mensagem: 'Uma manutenção foi registrada.', entidadeTipo: 'maintenance', item });
    return res.status(201).json(item);
  } catch (error) {
    return responderErro(res, error);
  }
};

const atualizarManutencao = async (req, res) => {
  try {
    const item = await fleet.updateMaintenanceEvent(supabase, { empresaId: req.empresa_id, user: req.user, id: req.params.id, body: req.body || {}, operationalScope: req.operationalScope });
    notificarFrota(req, { tipo: 'frota_manutencao_atualizada', titulo: 'Manutenção atualizada', mensagem: 'Uma manutenção foi atualizada.', entidadeTipo: 'maintenance', item });
    return res.json(item);
  } catch (error) {
    return responderErro(res, error);
  }
};

const listarOdometros = async (req, res) => {
  try {
    const itens = await fleet.listOdometerEvents(supabase, { empresaId: req.empresa_id, query: req.query, operationalScope: req.operationalScope });
    return res.json({ itens });
  } catch (error) {
    return responderErro(res, error);
  }
};

const criarOdometro = async (req, res) => {
  try {
    const item = await fleet.createOdometerEvent(supabase, { empresaId: req.empresa_id, user: req.user, body: req.body || {}, operationalScope: req.operationalScope });
    notificarFrota(req, { tipo: 'frota_odometro', titulo: 'Odômetro registrado', mensagem: 'Uma leitura de odômetro foi registrada.', entidadeTipo: 'odometer', item });
    return res.status(201).json(item);
  } catch (error) {
    return responderErro(res, error);
  }
};

const listarDocumentosAtivo = async (req, res) => {
  try {
    const itens = await fleet.listDocuments(supabase, { empresaId: req.empresa_id, assetId: req.params.id, operationalScope: req.operationalScope });
    return res.json({ itens });
  } catch (error) {
    return responderErro(res, error);
  }
};

const criarDocumentoAtivo = async (req, res) => {
  try {
    const item = req.file
      ? await fleet.uploadAssetDocument(supabase, {
        empresaId: req.empresa_id,
        user: req.user,
        assetId: req.params.id,
        body: req.body || {},
        file: req.file,
        operationalScope: req.operationalScope,
        correlation: req.correlation || buildCorrelationContext({ headers: req.headers }),
      })
      : await fleet.createAssetDocument(supabase, { empresaId: req.empresa_id, user: req.user, assetId: req.params.id, body: req.body || {}, operationalScope: req.operationalScope });
    notificarFrota(req, { tipo: 'frota_documento', titulo: 'Documento de ativo', mensagem: 'Um documento foi adicionado a um ativo.', entidadeTipo: 'asset_document', item });
    return res.status(201).json(item);
  } catch (error) {
    return responderErro(res, error);
  }
};

const urlDocumentoAtivo = async (req, res) => {
  try {
    const item = await fleet.createAssetDocumentSignedUrl(supabase, {
      empresaId: req.empresa_id,
      assetId: req.params.id,
      documentId: req.params.documentId,
      operationalScope: req.operationalScope,
    });
    return res.json(item);
  } catch (error) {
    return responderErro(res, error);
  }
};

const auditoriaFrota = async (req, res) => {
  try { return res.json(await fleet.getFleetAudit(supabase, { empresaId: req.empresa_id })); }
  catch (error) { return responderErro(res, error); }
};
const relatorioFrota = async (req, res) => {
  try { return res.json(await fleet.getFleetReport(supabase, { empresaId: req.empresa_id, operationalScope: req.operationalScope })); }
  catch (error) { return responderErro(res, error); }
};
const listarPendencias = async (req, res) => {
  try { return res.json(await pendencias.listPendencias(supabase, { empresaId: req.empresa_id, operationalScope: req.operationalScope })); }
  catch (error) { return responderErro(res, error); }
};
const obterSlaPendencias = async (req, res) => {
  try { return res.json(await pendencias.getSlaSettings(supabase, { empresaId: req.empresa_id })); }
  catch (error) { return responderErro(res, error); }
};
const atualizarSlaPendencias = async (req, res) => {
  try {
    const item = await pendencias.updateSlaSettings(supabase, {
      empresaId: req.empresa_id, user: req.user, body: req.body || {},
    });
    notificarFrota(req, { tipo: 'pendencias_sla_atualizado', titulo: 'Prazos (SLA) atualizados', mensagem: 'Os prazos das pendências foram alterados.', entidadeTipo: 'pending_task_sla', item: { id: req.empresa_id, updated_at: Date.now() } });
    return res.json(item);
  } catch (error) { return responderErro(res, error); }
};
const atualizarPendencia = async (req, res) => {
  try {
    const item = await pendencias.updatePendencia(supabase, {
      empresaId: req.empresa_id, user: req.user, key: req.params.key, body: req.body || {}, operationalScope: req.operationalScope,
    });
    notificarFrota(req, { tipo: 'pendencia_atualizada', titulo: 'Pendência atualizada', mensagem: 'Uma pendência foi assumida, agendada, adiada ou retomada.', entidadeTipo: 'pending_task', item: { id: req.params.key, updated_at: Date.now() } });
    return res.json(item);
  } catch (error) { return responderErro(res, error); }
};
const arquivarRegistro = (table, status) => async (req, res) => {
  try { const item = await fleet.archiveFleetRecord(supabase, { empresaId: req.empresa_id, user: req.user, table, id: req.params.id, status }); notificarFrota(req, { tipo: 'frota_registro_arquivado', titulo: 'Registro de frota arquivado/cancelado', mensagem: 'Um registro da frota foi arquivado ou cancelado.', entidadeTipo: table, item }); return res.json(item); }
  catch (error) { return responderErro(res, error); }
};

module.exports = {
  visaoOperacional,
  listarAtivos,
  detalharAtivo,
  criarAtivo,
  atualizarAtivo,
  listarComposicoes,
  detalharComposicao,
  criarComposicao,
  adicionarMembroComposicao,
  encerrarMembroComposicao,
  criarVinculoMotorista,
  trocarMotorista,
  encerrarVinculoMotorista,
  criarVinculoFrete,
  listarPneus,
  criarPneu,
  instalarPneu,
  removerInstalacaoPneu,
  criarEventoPneu,
  listarManutencoes,
  criarManutencao,
  atualizarManutencao,
  listarOdometros,
  criarOdometro,
  listarDocumentosAtivo,
  criarDocumentoAtivo,
  urlDocumentoAtivo,
  auditoriaFrota,
  relatorioFrota,
  listarPendencias,
  obterSlaPendencias,
  atualizarSlaPendencias,
  atualizarPendencia,
  arquivarAtivo: arquivarRegistro('fleet_assets', 'archived'),
  arquivarComposicao: arquivarRegistro('vehicle_compositions', 'archived'),
  cancelarManutencao: arquivarRegistro('maintenance_events', 'cancelled'),
};
