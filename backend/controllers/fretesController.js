const supabase = require('../config/supabase');
const notificacaoService = require('../services/notificacaoService');
const offlineAntiFraude = require('../services/offlineAntiFraude');
const { calcularComissao, carregarFlagsComissao, colunaComissaoAusente, resolverTipoRemuneracao, TIPOS_REMUNERACAO } = require('../utils/comissao');

// Percentual + flag de comissão do motorista, tolerante à coluna
// paga_comissao ainda ausente (pré-migration 104 → flag undefined = legado).
async function carregarComissaoMotorista(motoristaId) {
  try {
    let { data, error } = await supabase.from('motoristas')
      .select('percentual_comissao, paga_comissao').eq('id', motoristaId).maybeSingle();
    if (error && colunaComissaoAusente(error)) {
      ({ data, error } = await supabase.from('motoristas')
        .select('percentual_comissao').eq('id', motoristaId).maybeSingle());
    }
    if (error) return { percentual: null, paga: undefined };
    return { percentual: data?.percentual_comissao ?? null, paga: data?.paga_comissao };
  } catch (_) {
    return { percentual: null, paga: undefined };
  }
}
// Contexto de remuneração do motorista (tipo + comissão) para redação.
// empresaTipoHint (req.user.empresa_tipo) evita consulta quando já conhecido;
// sem hint, resolve por motoristas.empresa_id → empresas.tipo. Fail-closed:
// tipo desconhecido nunca vira autônomo/comissão (resolverTipoRemuneracao).
async function carregarContextoRemuneracao(motoristaId, empresaTipoHint) {
  const comMot = await carregarComissaoMotorista(motoristaId);
  let empresaTipo = empresaTipoHint || null;
  if (!empresaTipo && motoristaId) {
    try {
      const { data: mot } = await supabase.from('motoristas')
        .select('empresa_id').eq('id', motoristaId).maybeSingle();
      if (mot?.empresa_id) {
        const { data: emp } = await supabase.from('empresas')
          .select('tipo').eq('id', mot.empresa_id).maybeSingle();
        empresaTipo = emp?.tipo || null;
      }
    } catch (_) { empresaTipo = null; }
  }
  return {
    ...comMot,
    empresaTipo,
    tipoRemuneracao: resolverTipoRemuneracao({
      empresaTipo, pagaComissao: comMot.paga, percentualComissao: comMot.percentual,
    }),
  };
}
const { normalizarModalidade, calcularValorFrete, estimarValorFrete, MODALIDADES_DERIVADAS, MODALIDADES_EXIGEM_KM_FINAL } = require('../utils/calculoFrete');
const { validarLimitesFrete } = require('../utils/limitesFrete');
const { createFreight, FreightCreationError } = require('../services/freights/freightCreationService');
const { enriquecerToneladasFretesLegados } = require('../services/freights/pesoFreteLegado');
const {
  prepararCorrecaoFinanceira,
  contemCampoFinanceiro,
} = require('../services/freteFinanceiroCorrecaoService');
const { revogarTrackingSeSemViagemAtiva } = require('../services/auth/trackingRevocacaoHook');
const { publicarStatusFrete } = require('../services/campaign/freightRealtimeSignal');
const { ensureEffective } = require('../middlewares/requirePermission');
const { carregarExigeAprovacao, decidirAprovacao } = require('../services/freights/aprovacaoGestor');
const { camposAlteradosPosAprovacao, comissaoForaDaRegra } = require('../services/integridade/integridadeOperacional');
const { buscarFreteComAcesso } = require('./freteAcesso');
const {
  finalizarFreteComEnvelope,
  normalizarErroEnvelope,
} = require('../services/freteDigitalEnvelopeService');
const {
  resolverEscopoOperacional,
  aplicarEscopoOperacionalQuery,
  escopoTemSelecaoInvalida,
  canAccessUnit,
  deriveUnitForWrite,
} = require('../services/operationalScopeService');
const { calcularRentabilidadeFrete } = require('../utils/rentabilidadeFrete');
const { calcularAcertoMotoristas } = require('../utils/acertoMotorista');
const {
  STATUS_LANCAMENTO_EFETIVADO,
  STATUS_LANCAMENTO_NAO_COMPOE,
  lancamentoEfetivado,
  lancamentoNaoCompoe,
} = require('../utils/agregacaoFinanceiraFretes');
const { DRIVER_FINANCIAL_VISIBILITY } = require('../services/permissions/permissionRegistry');

const BUCKET_ODOMETRO = 'fretes-odometro';
const SIGNED_URL_TTL_SECONDS = 300;
const EXTENSAO_POR_MIME = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

const campoPathOdometro = (tipo) => tipo === 'inicial'
  ? 'foto_odometro_inicial_path'
  : tipo === 'final'
    ? 'foto_odometro_final_path'
    : null;

const criarSignedUrlOdometro = async (path) => {
  if (!path) return null;
  const { data, error } = await supabase.storage
    .from(BUCKET_ODOMETRO)
    .createSignedUrl(path, SIGNED_URL_TTL_SECONDS);
  if (error) throw error;
  return data?.signedUrl || data?.signedURL || null;
};

const uploadOdometro = async (req, res, tipo) => {
  const campoPath = campoPathOdometro(tipo);
  if (!campoPath) return res.status(400).json({ message: 'Tipo de foto de odômetro inválido.' });
  if (!req.file) return res.status(400).json({ message: 'Foto do odômetro não enviada.' });

  try {
    // Escrita contextual: motorista dono ou interno com freight.manage + escopo.
    const frete = await buscarFreteComAcesso(req, res, { escrita: true });
    if (!frete) return;
    if (frete.status === 'finalizado' || frete.status === 'cancelado') {
      return res.status(409).json({ message: 'Não é possível alterar fotos de um frete finalizado ou cancelado.' });
    }

    const extensao = EXTENSAO_POR_MIME[req.file.mimetype];
    if (!extensao) return res.status(400).json({ message: 'Formato de arquivo não permitido. Use JPEG, PNG ou WebP.' });

    const pathPrivado = `${frete.empresa_id}/fretes/${frete.id}/odometro-${tipo}.${extensao}`;
    const pathAnterior = frete[campoPath] || null;
    const { error: uploadError } = await supabase.storage
      .from(BUCKET_ODOMETRO)
      .upload(pathPrivado, req.file.buffer, {
        contentType: req.file.mimetype,
        upsert: true,
      });
    if (uploadError) {
      console.error('[fretesController:uploadOdometro] Falha no upload privado', {
        frete_id: frete.id,
        empresa_id: frete.empresa_id,
        tipo,
        mimetype: req.file.mimetype,
        size: req.file.size,
        erro: uploadError.message || String(uploadError),
      });
      return res.status(502).json({ message: 'Erro ao salvar foto do odômetro.' });
    }

    const updatePayload = { [campoPath]: pathPrivado };
    if (tipo === 'inicial' && frete.status === 'pendente') updatePayload.status = 'ativo';
    const { data: atualizado, error: updateError } = await supabase
      .from('fretes')
      .update(updatePayload)
      .eq('id', frete.id)
      .select()
      .single();
    if (updateError) {
      await supabase.storage.from(BUCKET_ODOMETRO).remove([pathPrivado]).catch(() => {});
      throw updateError;
    }

    if (pathAnterior && pathAnterior !== pathPrivado) {
      supabase.storage.from(BUCKET_ODOMETRO).remove([pathAnterior]).catch(() => {});
    }

    return res.status(200).json({
      path: pathPrivado,
      status: atualizado.status,
    });
  } catch (error) {
    console.error('[fretesController:uploadOdometro] Erro inesperado:', error?.message || error);
    return res.status(500).json({ message: 'Erro ao enviar foto do odômetro.' });
  }
};

// Helper para validar status do motorista
const checkMotoristaStatus = async (uid) => {
  const { data, error } = await supabase
    .from('usuarios')
    .select('status')
    .eq('id', uid)
    .single();
  
  if (error || !data) return false;
  return data.status === 'ativo';
};

// Mensagem única da trava de pendências (reuso nas duas travas)
const MSG_PENDENCIAS = 'Não é possível finalizar: há lançamentos pendentes desta viagem. Aprove ou rejeite todos antes de finalizar.';

const mensagemFinalizacaoLimite = (limite) => (
  `Não foi possível finalizar a viagem. ${limite?.message || 'Revise os dados do frete antes de continuar.'}`
);

// Datas simples representam o último dia incluído pelo cliente. Converte esse
// dia no limite exclusivo seguinte; datetimes já expressam o limite desejado.
const respostaLimiteFrete = (limite, message = limite?.message) => ({
  error: 'frete_operational_limit',
  field: limite?.campo,
  current_value: limite?.valorAtual,
  max_value: limite?.limiteValor,
  limit: limite?.limite,
  message: message || 'Valor fora dos limites operacionais. Confira os dados do frete.',
});

const respostaErroCorrecaoFinanceira = (erro, frete) => {
  if (erro?.error === 'frete_operational_limit') return respostaLimiteFrete({
    campo: erro.field,
    valorAtual: erro.current_value,
    limiteValor: erro.max_value,
    limite: erro.limit,
    message: erro.message,
  });

  const field = erro?.field || (erro?.error?.includes('status') ? 'status' : undefined);
  return {
    error: erro?.error || 'frete_financial_correction_invalid',
    field,
    current_value: field === 'status' ? frete?.status : undefined,
    message: erro?.message || 'Correcao financeira invalida.',
  };
};

const erroRpcCorrecaoFinanceira = (error) => {
  const msg = error?.message || '';
  if (msg.includes('frete_financial_correction_concurrent_change')) return 'frete_financial_correction_concurrent_change';
  if (msg.includes('frete_financial_correction_status_locked')) return 'frete_financial_correction_status_locked';
  if (msg.includes('frete_financial_correction_status_unknown')) return 'frete_financial_correction_status_unknown';
  if (msg.includes('frete_financial_correction_not_found')) return 'frete_financial_correction_not_found';
  if (msg.includes('frete_financial_correction_reason_required')) return 'frete_financial_correction_reason_required';
  if (msg.includes('frete_financial_correction_request_id_required')) return 'frete_financial_correction_request_id_required';
  if (msg.includes('frete_financial_correction_request_id_conflict')) return 'frete_financial_correction_request_id_conflict';
  if (msg.includes('frete_financial_correction_source_not_allowed')) return 'frete_financial_correction_source_not_allowed';
  if (msg.includes('frete_financial_correction_type_not_allowed')) return 'frete_financial_correction_type_not_allowed';
  if (msg.includes('frete_financial_correction_expected_snapshot_required')) return 'frete_financial_correction_expected_snapshot_required';
  if (msg.includes('frete_financial_correction_empty')) return 'frete_financial_correction_empty';
  if (msg.includes('frete_financial_correction_field_not_allowed')) return 'frete_financial_correction_field_not_allowed';
  if (msg.includes('frete_operational_limit')) return 'frete_operational_limit';
  return null;
};

const responderErroEnvelope = (res, error) => {
  const codigo = normalizarErroEnvelope(error);
  if (!codigo) return false;
  if (codigo === 'e38_frete_envelope_frete_not_found') {
    res.status(404).json({ error: codigo, message: 'Frete nao encontrado.' });
    return true;
  }
  if (codigo === 'E38_LEGACY_FINALIZED_WITHOUT_FORMAL_ENVELOPE') {
    res.status(409).json({
      error: codigo,
      message: 'Este frete foi finalizado antes do envelope digital formal e permanece como legado sem snapshot formal.',
    });
    return true;
  }
  if (codigo === 'e38_frete_envelope_status_locked') {
    res.status(409).json({ error: codigo, message: 'Frete cancelado nao pode ser finalizado.' });
    return true;
  }
  if (codigo === 'e38_frete_envelope_request_id_conflict') {
    res.status(409).json({
      error: codigo,
      message: 'Identificador de requisicao ja usado para outro fechamento.',
    });
    return true;
  }
  if (codigo === 'e38_frete_envelope_patch_field_not_allowed') {
    res.status(422).json({
      error: codigo,
      message: 'Fechamento formal aceita apenas status, KM e valor final. Edite outros campos antes de finalizar.',
    });
    return true;
  }
  res.status(500).json({ error: codigo, message: 'Erro ao gerar envelope digital do frete.' });
  return true;
};

const resolverActorUserIdAuditoria = async (uid) => {
  if (!uid) return null;
  const { data, error } = await supabase
    .from('usuarios')
    .select('id')
    .eq('id', uid)
    .maybeSingle();
  if (error) throw error;
  return data?.id || null;
};

const normalizarDataFimExclusiva = (dataFim) => {
  if (typeof dataFim !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dataFim)) return dataFim;

  const [ano, mes, dia] = dataFim.split('-').map(Number);
  const data = new Date(Date.UTC(ano, mes - 1, dia));
  const dataValida = data.getUTCFullYear() === ano
    && data.getUTCMonth() === mes - 1
    && data.getUTCDate() === dia;

  if (!dataValida) return dataFim;

  data.setUTCDate(data.getUTCDate() + 1);
  return data.toISOString().slice(0, 10);
};

// Retorna true se o FRETE tem algum lançamento pendente (despesa/abast/vale).
// Escopo por frete_id: bloqueia só a viagem atual, não outras viagens do motorista.
const freteTemPendencias = async (freteId) => {
  for (const tabela of ['despesas', 'abastecimentos', 'vales']) {
    const { count, error } = await supabase
      .from(tabela)
      .select('id', { count: 'exact', head: true })
      .eq('frete_id', freteId)
      .eq('status', 'pendente');
    if (error) throw error;
    if ((count || 0) > 0) return true;
  }
  return false;
};

// Retorna true se o motorista pertence a uma empresa do tipo 'autonomo'.
// Fonte confiável: motoristas.empresa_id → empresas.tipo. NUNCA detecta por nome.
// Retorna null quando o lookup falha (indeterminado), para o chamador aplicar fallback leniente.
const isMotoristaAutonomo = async (motoristaId) => {
  const { data: mot, error: motErr } = await supabase
    .from('motoristas')
    .select('empresa_id')
    .eq('id', motoristaId)
    .single();
  if (motErr || !mot) return null;
  const { data: emp, error: empErr } = await supabase
    .from('empresas')
    .select('tipo')
    .eq('id', mot.empresa_id)
    .single();
  if (empErr || !emp) return null;
  return emp.tipo === 'autonomo';
};

exports.getAll = async (req, res) => {
  const { data_inicio, data_fim, status, motorista_id } = req.query;
  const isAdmin = req.user.role === 'admin';

  try {
    const isSuperAdmin = req.user.is_super_admin === true;
    const empresaAlvo = isSuperAdmin
      ? (req.query.empresa_id || null)
      : req.empresa_id;
    // Visão global da plataforma (2026-12-14, mesmo padrão dos lançamentos
    // em lancamentoEscopo): super-admin SEM empresa_id e sem seleção de
    // unidade enxerga TODAS as empresas — Relatórios/Histórico com
    // "Todas as empresas". Antes o escopo operacional caía na empresa da
    // conta do super-admin e a visão "todas" vinha vazia/recortada, embora
    // motoristas e lançamentos já viessem de todas. Com empresa_id, o
    // recorte é exatamente aquela empresa; cliente nunca entra aqui.
    const selecaoUnidade = req.headers?.['x-operational-unit-id'] || req.query?.unidade_operacional_id || null;
    const visaoGlobalSuper = isSuperAdmin && !empresaAlvo && !selecaoUnidade;
    const operationalScope = isAdmin && !visaoGlobalSuper
      ? await resolverEscopoOperacional(req, { empresaId: empresaAlvo })
      : null;
    if (isAdmin && operationalScope && operationalScope.mode === 'NO_ACCESS') {
      return res.status(403).json({ message: 'Escopo operacional nao autorizado.' });
    }
    if (isAdmin && operationalScope && escopoTemSelecaoInvalida(operationalScope)) {
      return res.status(403).json({ message: 'Unidade operacional selecionada fora do seu escopo.' });
    }

    let idsPermitidos = null;

    if (!isAdmin) {
      idsPermitidos = [req.user.uid];
    } else if (visaoGlobalSuper) {
      idsPermitidos = null; // todas as empresas: sem recorte por motorista
    } else {
      const empresasPermitidas = operationalScope?.authorized_empresa_ids || [];
      const { data: uids, error: uidsError } = await supabase
        .from('usuarios')
        .select('id')
        .in('empresa_id', empresasPermitidas.length ? empresasPermitidas : [empresaAlvo || '00000000-0000-0000-0000-000000000000'])
        .eq('tipo', 'motorista');

      if (uidsError) throw uidsError;
      idsPermitidos = uids.map(u => u.id);
    }

    let query = supabase
      .from('fretes')
      .select('*, motoristas(usuarios(nome))');

    if (isAdmin && operationalScope) {
      query = aplicarEscopoOperacionalQuery(query, operationalScope);
    }

    if (idsPermitidos !== null) {
      query = query.in('motorista_id', idsPermitidos.length ? idsPermitidos : ['']);
    }

    if (isAdmin && motorista_id) {
      query = query.eq('motorista_id', motorista_id);
    }

    if (data_inicio) query = query.gte('data', data_inicio);
    if (data_fim) query = query.lt('data', normalizarDataFimExclusiva(data_fim));
    if (status) query = query.eq('status', status);

    let { data, error } = await query.order('data', { ascending: false });
    if (error) throw error;
    // Motorista não vê frete aguardando aprovação/recusado pelo gestor:
    // ele só existe para o motorista depois da aprovação.
    if (!isAdmin && Array.isArray(data)) {
      data = data.filter((f) => f.aprovacao_status !== 'aguardando' && f.aprovacao_status !== 'recusada');
    }

    // Frente F: frete legado sem toneladas deriva o peso da oferta
    // aceita (somente leitura), ANTES da redação financeira abaixo —
    // quem não pode ver peso continua sem ver.
    data = await enriquecerToneladasFretesLegados(supabase, data);

    // P2 — redação financeira: motorista pela visibility policy; interno
    // (classe admin) sem finance.operational.view NÃO vê valor do frete —
    // freight.view não é autoridade financeira (Frente B). Super-admin sem redação.
    let payload = data;
    if (isAdmin && req.user?.is_super_admin !== true && Array.isArray(data) && data.length) {
      const effInterno = await ensureEffective(req).catch(() => ({ permissions: {} }));
      if (!(effInterno?.permissions && effInterno.permissions['finance.operational.view'] === true)) {
        payload = data.map((f) => redactInternalFinancialFields(f));
      }
    }
    if (!isAdmin && req.user?.is_super_admin !== true && Array.isArray(data) && data.length) {
      const { loadEffectivePermissions } = require('../services/permissions/permissionResolver');
      const { redactFretesForDriver } = require('../services/permissions/driverFinancialRedaction');
      const eff = await loadEffectivePermissions(supabase, {
        uid: req.user.uid, tipo: 'motorista', empresa_id: req.empresa_id, empresa_tipo: req.user.empresa_tipo,
      });
      const ctxRem = await carregarContextoRemuneracao(req.user.uid, req.user.empresa_tipo);
      payload = redactFretesForDriver(data, eff.driverFinancialVisibility, ctxRem.percentual, ctxRem.paga, ctxRem.tipoRemuneracao);
    }
    res.status(200).json(payload);
  } catch (error) {
    console.error('Erro ao listar fretes:', error);
    res.status(500).json({ message: 'Erro ao listar fretes.' });
  }
};

async function replayPermitidoNoContextoAtual(req, existing) {
  if (req.user?.is_super_admin === true) return true;
  const mesmoTenant = existing.empresa_id === req.empresa_id;
  if (!mesmoTenant) return false;

  const isInternal = req.user?.role === 'admin'
    || (req.user?.tipo && req.user.tipo !== 'motorista');
  if (!isInternal) return existing.motorista_id === req.user?.uid;

  const scope = await resolverEscopoOperacional(req, { empresaId: existing.empresa_id });
  if (escopoTemSelecaoInvalida(scope)) return false;
  return canAccessUnit(scope, existing.unidade_operacional_id || null);
}

exports.create = async (req, res) => {
  try {
    // Aprovação do gestor configurável por empresa: ligada e criador sem
    // launch.approve -> frete nasce aguardando, motorista não é notificado.
    const empresaAprovacaoId = req.empresa_id || req.user?.empresa_id || null;
    const exigeAprovacao = await carregarExigeAprovacao(supabase, empresaAprovacaoId);
    let criadorPodeAprovar = req.user?.is_super_admin === true;
    if (exigeAprovacao && !criadorPodeAprovar) {
      const eff = await ensureEffective(req).catch(() => null);
      criadorPodeAprovar = eff?.permissions?.['launch.approve'] === true;
    }
    const aprovacaoStatus = decidirAprovacao({ exige: exigeAprovacao, criadorPodeAprovar });
    const result = await createFreight(supabase, {
      aprovacao: { status: aprovacaoStatus, solicitadaPor: req.user?.uid || req.user?.id || null },
      user: req.user,
      body: req.body,
      clientRequestId: req.body.client_request_id || null,
      authorizeReplay: ({ existing }) => replayPermitidoNoContextoAtual(req, existing),
      resolveOperationalUnit: async ({ motorista }) => {
        const requestTenantId = req.empresa_id || req.user?.empresa_id || null;
        if (req.user?.is_super_admin !== true
            && requestTenantId
            && motorista.empresa_id !== requestTenantId) {
          throw new FreightCreationError('Motorista fora da empresa autorizada.', {
            status: 403,
            code: 'cross_tenant_driver_forbidden',
          });
        }
        if (req.user.role !== 'admin') return motorista.unidade_operacional_id || null;
        const scope = await resolverEscopoOperacional(req, { empresaId: motorista.empresa_id });
        if (escopoTemSelecaoInvalida(scope)) {
          throw new FreightCreationError('Unidade operacional selecionada fora do seu escopo.', {
            status: 403,
            code: 'operational_unit_selection_invalid',
          });
        }
        const unitDecision = deriveUnitForWrite({
          scope,
          requestedUnitId: req.body.unidade_operacional_id,
          motoristaUnitId: motorista.unidade_operacional_id,
        });
        if (!unitDecision.ok) {
          throw new FreightCreationError('Unidade operacional nao autorizada para este frete.', {
            status: 403,
            code: unitDecision.reason,
            details: { error: unitDecision.reason, message: 'Unidade operacional nao autorizada para este frete.' },
          });
        }
        return unitDecision.unidade_operacional_id;
      },
    });

    const { data, comissao, replay } = result;
    if (!replay && aprovacaoStatus === 'aguardando') {
      notificacaoService.notificarAprovacaoSolicitada({
        empresa_id: data.empresa_id, origem: data.origem, destino: data.destino,
        entidade_tipo: 'frete', entidade_id: data.id, actorId: req.user?.uid,
        unidade_operacional_id: data.unidade_operacional_id || null,
      }).catch((e) => console.warn('[fretesController:create] notificarAprovacaoSolicitada falhou:', e?.message || e));
    } else if (!replay) {
      notificacaoService.notificarFreteCriado(data, { actorId: req.user?.uid })
        .catch((e) => console.warn('[fretesController:create] notificarFreteCriado falhou:', e?.message || e));
    }
    // Escrita também redige: motorista nunca recebe bruto/comissão fora do
    // seu tipo de remuneração na resposta do create (vinculado nem cria).
    const criadorEhMotorista = req.user?.role === 'motorista' || req.user?.tipo === 'motorista';
    // Redige com o contexto já carregado na criação (sem reconsulta frágil).
    const payloadCriado = criadorEhMotorista
      ? require('../services/permissions/driverFinancialRedaction').redactFreteForDriver(
        data,
        'commission_only',
        result.motorista?.percentual_comissao ?? null,
        result.motorista?.paga_comissao,
        resolverTipoRemuneracao({
          empresaTipo: result.empresa?.tipo ?? req.user?.empresa_tipo ?? null,
          pagaComissao: result.motorista?.paga_comissao,
          percentualComissao: result.motorista?.percentual_comissao,
        })
      )
      : data;
    res.status(201).json({
      ...payloadCriado,
      ...(criadorEhMotorista && req.user?.is_super_admin !== true
        ? {}
        : { comissao_calculada: comissao }),
      idempotent: replay === true,
      aprovacao_status: data.aprovacao_status || aprovacaoStatus,
    });
  } catch (error) {
    if (error instanceof FreightCreationError) {
      if (error.details?.error === 'frete_operational_limit') return res.status(error.status).json(error.details);
      if (error.details?.message) return res.status(error.status).json(error.details);
      return res.status(error.status).json({ message: error.message });
    }
    console.error(error);
    // Violação de restrição do banco (NOT NULL / CHECK) → 400 com mensagem em
    // português, em vez do genérico "Erro ao criar frete." que escondia a causa.
    // Não expõe detalhe interno do Postgres ao cliente.
    if (error?.code === '23502' || error?.code === '23514') {
      return res.status(400).json({
        message: 'Não foi possível salvar o frete. Verifique os campos conforme a modalidade: valor fixo (valor do frete), por km (valor por km), por tonelada (toneladas e valor por tonelada) ou tonelada/km (toneladas, valor por tonelada/km e KM inicial).'
      });
    }
    res.status(500).json({ message: 'Erro ao criar frete.' });
  }
};

exports.getById = async (req, res) => {
  const { id } = req.params;
  try {
    const { data, error } = await supabase
      .from('fretes')
      .select('*, motoristas(usuarios(nome))')
      .eq('id', id)
      .single();

    if (error || !data) {
      return res.status(404).json({ message: 'Frete não encontrado.' });
    }

    // Isolamento por tenant: super-admin acessa tudo; admin só a própria
    // empresa; motorista só os próprios fretes.
    const isSuperAdmin = req.user.is_super_admin === true;
    if (!isSuperAdmin) {
      const isInternal = req.user.role === 'admin' || (req.user.tipo && req.user.tipo !== 'motorista');
      if (isInternal) {
        req.operationalScope = await resolverEscopoOperacional(req, { empresaId: data.empresa_id });
        if (data.empresa_id !== req.empresa_id || !canAccessUnit(req.operationalScope, data.unidade_operacional_id || null)) {
          return res.status(403).json({ message: 'Acesso negado.' });
        }
      } else if (data.motorista_id !== req.user.uid) {
        return res.status(403).json({ message: 'Acesso negado.' });
      }
    }

    const payload = await redigirFreteParaMotoristaSeAplicavel(req, data);
    // Histórico completo para o detalhe no Gerenciamento (best-effort,
    // mesmo tenant já validado acima): quem lançou/aprovou e a chamada.
    try {
      const ids = [data.aprovacao_solicitada_por, data.aprovacao_decidida_por].filter(Boolean);
      let nomes = {};
      if (ids.length) {
        const { data: usuarios } = await supabase.from('usuarios')
          .select('id, nome').in('id', ids).limit(10);
        nomes = Object.fromEntries((usuarios || []).map((u) => [u.id, u.nome]));
      }
      let chamada = null;
      const { data: oferta } = await supabase.from('freight_call_offers')
        .select('call_id, status, responded_at')
        .eq('empresa_id', data.empresa_id).eq('frete_id', data.id).maybeSingle();
      if (oferta?.call_id) {
        const [{ data: call }, { data: ofertas }] = await Promise.all([
          supabase.from('freight_calls')
            .select('id, status, expires_at, caminhoes_necessarios, cliente_contratante, observacao_lancamento, pontos_coleta, carga_descricao, peso_total_kg')
            .eq('empresa_id', data.empresa_id).eq('id', oferta.call_id).maybeSingle(),
          supabase.from('freight_call_offers')
            .select('status').eq('empresa_id', data.empresa_id).eq('call_id', oferta.call_id).limit(500),
        ]);
        if (call) {
          const cont = (st) => (ofertas || []).filter((o) => o.status === st).length;
          chamada = { ...call, aceitos: cont('aceita') + cont('accepted'),
            recusados: cont('recusada') + cont('declined'),
            aguardando: (ofertas || []).filter((o) => ['pendente', 'pending', 'enviada'].includes(o.status)).length };
        }
      }
      // Auditoria de re-chamada/inserção manual: colunas da 145 ou
      // marcador na observação (antes dela).
      const obsFrete = String(data.observacao_lancamento || '');
      const marcadorManual = /\[insercao-manual chamada:([\w-]+) tentativas_expiradas:(\d+) caminho:([\w-]+)\]/.exec(obsFrete);
      const insercaoManual = data.insercao_manual && typeof data.insercao_manual === 'object'
        ? data.insercao_manual
        : (marcadorManual ? {
          chamada_id: marcadorManual[1],
          tentativas_expiradas_sem_resposta: Number(marcadorManual[2]),
          caminho: marcadorManual[3],
        } : null);
      payload.historico = {
        lancado_por_nome: nomes[data.aprovacao_solicitada_por] || null,
        decidido_por_nome: nomes[data.aprovacao_decidida_por] || null,
        chamada,
        insercao_manual: insercaoManual,
      };
    } catch { payload.historico = null; }
    res.status(200).json(payload);
  } catch (error) {
    res.status(500).json({ message: 'Erro ao buscar frete.' });
  }
};

// P2 — VISIBILITY POLICY: se o solicitante é motorista, redige os campos
// financeiros do frete conforme driver_financial_visibility_mode (segurança de
// dados no backend, não só no app). Interno só recebe sem redação com
// finance.operational.view; super-admin é authority separada.
async function redigirFreteParaMotoristaSeAplicavel(req, frete) {
  try {
    if (!frete) return frete;
    if (req.user?.is_super_admin === true) return frete;
    // Interno sem finance.operational.view: mesma redação da lista.
    if (req.user?.role === 'admin' || (req.user?.tipo && req.user.tipo !== 'motorista')) {
      const effInterno = await ensureEffective(req).catch(() => ({ permissions: {} }));
      if (effInterno?.permissions && effInterno.permissions['finance.operational.view'] === true) return frete;
      return redactInternalFinancialFields(frete);
    }
    const { loadEffectivePermissions } = require('../services/permissions/permissionResolver');
    const { redactFreteForDriver } = require('../services/permissions/driverFinancialRedaction');
    const eff = await loadEffectivePermissions(supabase, {
      uid: req.user.uid, tipo: 'motorista', empresa_id: frete.empresa_id, empresa_tipo: req.user.empresa_tipo,
    });
    const ctxRem = await carregarContextoRemuneracao(req.user.uid, req.user.empresa_tipo);
    return redactFreteForDriver(frete, eff.driverFinancialVisibility, ctxRem.percentual, ctxRem.paga, ctxRem.tipoRemuneracao);
  } catch (_) {
    // fail-closed: na dúvida, nenhum valor (salário fechado é o teto seguro).
    try {
      const { redactFreteForDriver } = require('../services/permissions/driverFinancialRedaction');
      return redactFreteForDriver(frete, 'commission_only', null, false, TIPOS_REMUNERACAO.VINCULADO_SALARIO);
    } catch { return frete; }
  }
}

exports.uploadOdometroInicial = (req, res) => uploadOdometro(req, res, 'inicial');
exports.uploadOdometroFinal = (req, res) => uploadOdometro(req, res, 'final');

exports.getOdometroSignedUrl = async (req, res) => {
  const campoPath = campoPathOdometro(req.params.tipo);
  if (!campoPath) return res.status(400).json({ message: 'Tipo de foto de odômetro inválido.' });

  try {
    const frete = await buscarFreteComAcesso(req, res);
    if (!frete) return;

    const pathPrivado = frete[campoPath];
    if (!pathPrivado) return res.status(404).json({ message: 'Foto do odômetro não enviada.' });
    const signedUrl = await criarSignedUrlOdometro(pathPrivado);
    return res.status(200).json({ signed_url: signedUrl, expires_in: SIGNED_URL_TTL_SECONDS });
  } catch (error) {
    console.error('[fretesController:getOdometroSignedUrl] Erro:', error?.message || error);
    return res.status(500).json({ message: 'Erro ao gerar acesso temporário à foto.' });
  }
};

async function carregarFreteAutorizado(req, id) {
  const { data, error } = await supabase
    .from('fretes')
    .select('id, empresa_id, motorista_id, unidade_operacional_id, status')
    .eq('id', id)
    .single();
  if (error || !data) return { status: 404, body: { message: 'Frete não encontrado.' } };

  const isSuperAdmin = req.user.is_super_admin === true;
  if (!isSuperAdmin) {
    const isInternal = req.user.role === 'admin' || (req.user.tipo && req.user.tipo !== 'motorista');
    if (isInternal) {
      req.operationalScope = await resolverEscopoOperacional(req, { empresaId: data.empresa_id });
      if (data.empresa_id !== req.empresa_id || !canAccessUnit(req.operationalScope, data.unidade_operacional_id || null)) {
        return { status: 403, body: { message: 'Acesso negado.' } };
      }
    } else if (data.motorista_id !== req.user.uid) {
      return { status: 403, body: { message: 'Acesso negado.' } };
    }
  }

  return { frete: data };
}

function redactInternalFinancialFields(obj) {
  if (!obj || typeof obj !== 'object') return obj;
  const out = { ...obj };
  const fields = ['valor_frete', 'valor_tonelada_km', 'valor_km', 'valor_tonelada', 'toneladas', 'modalidade_calculo', 'comissao_valor', 'comissao_percentual', 'comissao_calculada'];
  for (const f of fields) delete out[f];
  return out;
}

async function redigirEnvelopeSeAplicavel(req, envelope) {
  if (!envelope) return envelope;
  if (req.user?.is_super_admin === true) {
    return envelope;
  }

  const isDriver = req.user?.tipo === 'motorista' || req.user?.role === 'motorista';

  try {
    const eff = await ensureEffective(req).catch(() => ({ permissions: {} }));
    const hasFinanceView = Boolean(eff?.permissions && eff.permissions['finance.operational.view'] === true);

    if (isDriver) {
      const { redactFreteForDriver } = require('../services/permissions/driverFinancialRedaction');
      const ctxRem = await carregarContextoRemuneracao(req.user.uid, req.user.empresa_tipo);
      const visibility = eff?.driverFinancialVisibility || 'commission_only';

      const redactedSnapshot = redactFreteForDriver(envelope.frete_snapshot, visibility, ctxRem.percentual, ctxRem.paga, ctxRem.tipoRemuneracao);
      const redactedFinancial = redactFreteForDriver(envelope.financial_snapshot, visibility, ctxRem.percentual, ctxRem.paga, ctxRem.tipoRemuneracao);

      const clone = { ...envelope };
      clone.frete_snapshot = redactedSnapshot;
      clone.financial_snapshot = redactedFinancial;
      if (clone.payload && typeof clone.payload === 'object') {
        clone.payload = {
          ...clone.payload,
          frete_snapshot: redactedSnapshot,
          financial_snapshot: redactedFinancial,
        };
      }
      return clone;
    }

    // Usuário interno: se não possuir finance.operational.view, redige financeiro
    if (!hasFinanceView) {
      const redactedSnapshot = redactInternalFinancialFields(envelope.frete_snapshot);
      const clone = { ...envelope };
      clone.frete_snapshot = redactedSnapshot;
      clone.financial_snapshot = {};
      if (clone.payload && typeof clone.payload === 'object') {
        clone.payload = {
          ...clone.payload,
          frete_snapshot: redactedSnapshot,
          financial_snapshot: {},
        };
      }
      return clone;
    }

    return envelope;
  } catch (_) {
    // Fail-closed fallback: redige tudo
    const redactedSnapshot = redactInternalFinancialFields(envelope.frete_snapshot);
    const clone = { ...envelope };
    clone.frete_snapshot = redactedSnapshot;
    clone.financial_snapshot = {};
    if (clone.payload && typeof clone.payload === 'object') {
      clone.payload = {
        ...clone.payload,
        frete_snapshot: redactedSnapshot,
        financial_snapshot: {},
      };
    }
    return clone;
  }
}

exports.getEnvelopeDigital = async (req, res) => {
  try {
    const acesso = await carregarFreteAutorizado(req, req.params.id);
    if (!acesso.frete) return res.status(acesso.status).json(acesso.body);

    const { data, error } = await supabase
      .from('frete_envelopes_digitais')
      .select('id, empresa_id, frete_id, envelope_type, schema_version, status, source, request_id, actor_user_id, actor_auth_uid, actor_role, reason, correlation_id, sealed_at, frete_snapshot, financial_snapshot, audit_summary, metadata, envelope_hash, payload')
      .eq('frete_id', req.params.id)
      .eq('envelope_type', 'formal_freight_closure')
      .maybeSingle();
    if (error) throw error;

    let motoristaNome = null;
    let motoristaPlaca = null;
    if (acesso.frete.motorista_id) {
      const { data: mot } = await supabase
        .from('motoristas')
        .select('placa_veiculo, usuarios(nome)')
        .eq('id', acesso.frete.motorista_id)
        .maybeSingle();
      motoristaNome = mot?.usuarios?.nome || null;
      motoristaPlaca = mot?.placa_veiculo || null;
    }

    if (!data) {
      return res.status(200).json({
        frete_id: req.params.id,
        status: acesso.frete.status === 'finalizado' ? 'LEGACY_NO_FORMAL_ENVELOPE' : 'NO_FORMAL_ENVELOPE_YET',
        envelope: null,
        motorista_nome: motoristaNome,
        placa: motoristaPlaca,
      });
    }

    const envelopeFinal = await redigirEnvelopeSeAplicavel(req, data);
    return res.status(200).json({
      status: 'FORMAL_ENVELOPE_SEALED',
      envelope: envelopeFinal,
      motorista_nome: motoristaNome,
      placa: motoristaPlaca,
    });
  } catch (error) {
    console.error('Erro ao buscar envelope digital do frete:', error);
    return res.status(500).json({ message: 'Erro ao buscar envelope digital do frete.' });
  }
};

exports.getRelatorioFechamento = async (req, res) => {
  try {
    const freteId = req.params.id;
    const acesso = await carregarFreteAutorizado(req, freteId);
    if (!acesso.frete) return res.status(acesso.status).json(acesso.body);

    const isSuperAdmin = req.user?.is_super_admin === true;
    const isDriver = req.user?.tipo === 'motorista' || req.user?.role === 'motorista';
    let eff = null;
    let hasFinanceView = false;
    let hasDocumentsView = false;
    let hasLaunchView = false;
    let driverVisibility = DRIVER_FINANCIAL_VISIBILITY.COMMISSION_ONLY;

    if (isSuperAdmin) {
      hasFinanceView = true;
      hasDocumentsView = true;
      hasLaunchView = true;
      driverVisibility = DRIVER_FINANCIAL_VISIBILITY.FULL_FREIGHT_FINANCIAL;
    } else {
      try {
        eff = await ensureEffective(req);
        hasFinanceView = Boolean(eff?.permissions && eff.permissions['finance.operational.view'] === true);
        hasDocumentsView = Boolean(eff?.permissions && eff.permissions['documents.view'] === true);
        hasLaunchView = Boolean(eff?.permissions && eff.permissions['launch.view'] === true);
        if (isDriver) {
          driverVisibility = eff?.driverFinancialVisibility || DRIVER_FINANCIAL_VISIBILITY.COMMISSION_ONLY;
        }
      } catch (err) {
        // FAIL CLOSED: na dúvida ou falha de autoridade, mínima projeção segura
        hasFinanceView = false;
        hasDocumentsView = false;
        hasLaunchView = false;
        driverVisibility = DRIVER_FINANCIAL_VISIBILITY.COMMISSION_ONLY;
      }
    }

    const { data: freteData, error: freteErr } = await supabase
      .from('fretes')
      .select('*, motoristas(placa_veiculo, percentual_comissao, usuarios(nome), empresas!left(tipo))')
      .eq('id', freteId)
      .single();
    if (freteErr || !freteData) return res.status(404).json({ message: 'Frete não encontrado.' });

    const { data: despesasRaw, error: despErr } = await supabase
      .from('despesas')
      .select('id, descricao, tipo, valor, status, quem_pagou, data')
      .eq('frete_id', freteId);
    if (despErr) throw despErr;

    const { data: abastecimentosRaw, error: abastErr } = await supabase
      .from('abastecimentos')
      .select('id, posto, litros, arla_litros, arla_valor, valor_total, status, quem_pagou, data')
      .eq('frete_id', freteId);
    if (abastErr) throw abastErr;

    const { data: valesRaw, error: valesErr } = await supabase
      .from('vales')
      .select('id, descricao, valor, status, quem_pagou, data')
      .eq('frete_id', freteId);
    if (valesErr) throw valesErr;

    const { data: docsRaw, error: docsErr } = await supabase
      .from('frete_documentos')
      .select('id, tipo, status, created_at')
      .eq('frete_id', freteId);
    if (docsErr) throw docsErr;

    const { data: epodRaw } = await supabase
      .from('frete_epod')
      .select('id, status, comprovado_em, recebido_por, created_at')
      .eq('frete_id', freteId)
      .maybeSingle();

    const { data: envelopeRaw } = await supabase
      .from('frete_envelopes_digitais')
      .select('id, envelope_type, schema_version, status, sealed_at, envelope_hash, reason')
      .eq('frete_id', freteId)
      .eq('envelope_type', 'formal_freight_closure')
      .maybeSingle();

    const motInfo = freteData.motoristas;
    const motEmpresaTipo = Array.isArray(motInfo?.empresas) ? motInfo.empresas[0]?.tipo : motInfo?.empresas?.tipo;
    const isAutonomo = motEmpresaTipo === 'autonomo';
    const percentualComissao = Number(motInfo?.percentual_comissao || 0);
    const flagsFicha = await carregarFlagsComissao(supabase, [freteData.motorista_id]);
    const pagaComissaoFicha = flagsFicha.get(freteData.motorista_id);

    // ── CANONICAL PROFITABILITY & DIRECT COSTS ───────────────────────────
    // Reutiliza calcularRentabilidadeFrete (rentabilidadeFrete.js).
    // Custos diretos = combustivel + pedagio + outras + comissao (somente efetivados).
    const rentabilidade = calcularRentabilidadeFrete(
      freteData,
      { abastecimentos: abastecimentosRaw || [], despesas: despesasRaw || [] },
      motEmpresaTipo,
      percentualComissao,
      pagaComissaoFicha,
    );

    // ── CANONICAL DRIVER SETTLEMENT (ACERTO) ─────────────────────────────
    // Reutiliza calcularAcertoMotoristas (acertoMotorista.js).
    const vincularLancamento = (l) => ({ frete_id: freteId, motorista_id: freteData.motorista_id, ...l });
    const acertoRes = calcularAcertoMotoristas({
      fretes: [{ ...freteData, motoristas: { ...(freteData.motoristas || {}), paga_comissao: pagaComissaoFicha } }],
      despesas: (despesasRaw || []).map(vincularLancamento),
      abastecimentos: (abastecimentosRaw || []).map(vincularLancamento),
      vales: (valesRaw || []).map(vincularLancamento),
    });
    const motAcerto = acertoRes?.motoristas?.find((m) => m.motorista_id === freteData.motorista_id) || acertoRes?.motoristas?.[0];
    const saldoMotorista = motAcerto ? motAcerto.resumo.saldo_acerto : (acertoRes?.resumo?.saldo_acerto ?? 0);
    const situacaoMotorista = motAcerto ? motAcerto.resumo.situacao : (acertoRes?.resumo?.situacao ?? 'Sem saldo');
    const creditosMotorista = motAcerto ? motAcerto.resumo.total_creditos : (acertoRes?.resumo?.total_creditos ?? 0);
    const debitosMotorista = motAcerto ? motAcerto.resumo.total_debitos : (acertoRes?.resumo?.total_debitos ?? 0);

    // Vales efetivados (informativo de rentabilidade / débito de acerto)
    const valesEfetivados = (valesRaw || []).filter(lancamentoEfetivado);
    const totalValesEfetivados = Math.round(valesEfetivados.reduce((s, v) => s + (Number(v.valor) || 0), 0) * 100) / 100;

    // Resumo de pendências informativas (não compõem totais realizados)
    const despesasPendentes = (despesasRaw || []).filter((d) => d.status === 'pendente');
    const abastecimentosPendentes = (abastecimentosRaw || []).filter((a) => a.status === 'pendente');
    const valesPendentes = (valesRaw || []).filter((v) => v.status === 'pendente');
    const totalPendente = Math.round((
      despesasPendentes.reduce((s, d) => s + (Number(d.valor) || 0), 0) +
      abastecimentosPendentes.reduce((s, a) => s + (Number(a.valor_total) || 0), 0) +
      valesPendentes.reduce((s, v) => s + (Number(v.valor) || 0), 0)
    ) * 100) / 100;

    let envelopeStatus = 'NO_FORMAL_ENVELOPE_YET';
    if (envelopeRaw) {
      envelopeStatus = 'FORMAL_ENVELOPE_SEALED';
    } else if (freteData.status === 'finalizado') {
      envelopeStatus = 'LEGACY_NO_FORMAL_ENVELOPE';
    }

    let resumoFinanceiro = {
      receita_realizada: rentabilidade.receita_realizada,
      frete_bruto: Number(freteData.valor_frete) || 0,
      custos_diretos: rentabilidade.custos,
      total_despesas_efetivadas: rentabilidade.custos.pedagio + rentabilidade.custos.outras_despesas,
      total_abastecimentos_efetivados: rentabilidade.custos.combustivel,
      total_vales_efetivados: totalValesEfetivados,
      resultado_operacional: rentabilidade.resultado_operacional,
      margem_percentual: rentabilidade.margem_percentual,
      comissao_percentual: isAutonomo ? null : percentualComissao,
      paga_comissao: pagaComissaoFicha ?? null,
      comissao_valor: rentabilidade.custos.comissao,
      saldo_motorista: saldoMotorista,
      saldo_motorista_situacao: situacaoMotorista,
      motorista_creditos: creditosMotorista,
      motorista_debitos: debitosMotorista,
      total_pendente: totalPendente,
      tem_pendentes: despesasPendentes.length > 0 || abastecimentosPendentes.length > 0 || valesPendentes.length > 0,
      is_autonomo: isAutonomo,
      alertas: rentabilidade.alertas,
      dados_completos: rentabilidade.dados_completos,
    };

    let freteLimpo = {
      id: freteData.id,
      empresa_id: freteData.empresa_id,
      motorista_id: freteData.motorista_id,
      status: freteData.status,
      data: freteData.data,
      origem: freteData.origem,
      destino: freteData.destino,
      km_inicial: freteData.km_inicial,
      km_final: freteData.km_final,
      distancia_km: Number.isFinite(Number(freteData.km_final)) && Number.isFinite(Number(freteData.km_inicial))
        ? Number(freteData.km_final) - Number(freteData.km_inicial)
        : null,
      modalidade_calculo: freteData.modalidade_calculo,
      toneladas: freteData.toneladas,
      valor_tonelada_km: freteData.valor_tonelada_km,
      valor_km: freteData.valor_km ?? null,
      valor_tonelada: freteData.valor_tonelada ?? null,
      valor_frete: freteData.valor_frete,
      quem_recebeu: freteData.quem_recebeu,
      foto_odometro_inicial_presente: Boolean(freteData.foto_odometro_inicial_path),
      foto_odometro_final_presente: Boolean(freteData.foto_odometro_final_path),
    };

    // Tipo de remuneração é o teto da visibilidade do motorista: salário
    // fechado não vê valor nenhum (sem acerto); salário+comissão vê só a
    // comissão; autônomo vê tudo.
    const tipoRemuneracaoFicha = resolverTipoRemuneracao({
      empresaTipo: motEmpresaTipo, pagaComissao: pagaComissaoFicha, percentualComissao,
    });
    resumoFinanceiro.tipo_remuneracao = tipoRemuneracaoFicha;
    if (isDriver && tipoRemuneracaoFicha === TIPOS_REMUNERACAO.VINCULADO_COMISSAO) {
      driverVisibility = DRIVER_FINANCIAL_VISIBILITY.COMMISSION_ONLY;
    }

    // ── FIELD-LEVEL FINANCIAL REDACTION POLICY ─────────────────────────
    if (isDriver && tipoRemuneracaoFicha === TIPOS_REMUNERACAO.VINCULADO_SALARIO) {
      freteLimpo.valor_frete = null;
      freteLimpo.valor_tonelada_km = null;
      freteLimpo.valor_km = null;
      freteLimpo.valor_tonelada = null;
      freteLimpo.toneladas = null;
      resumoFinanceiro = {
        tipo_remuneracao: tipoRemuneracaoFicha,
        restricted: true,
        message: 'Motorista com salário fechado não visualiza valores nem acerto da viagem.',
      };
    } else if (isDriver) {
      if (driverVisibility === DRIVER_FINANCIAL_VISIBILITY.COMMISSION_ONLY) {
        freteLimpo.valor_frete = null;
        freteLimpo.valor_tonelada_km = null;
        freteLimpo.valor_km = null;
        freteLimpo.valor_tonelada = null;
        freteLimpo.toneladas = null;
        resumoFinanceiro.receita_realizada = null;
        resumoFinanceiro.frete_bruto = null;
        resumoFinanceiro.resultado_operacional = null;
        resumoFinanceiro.margem_percentual = null;
        resumoFinanceiro.custos_diretos = null;
        resumoFinanceiro.total_despesas_efetivadas = null;
        resumoFinanceiro.total_abastecimentos_efetivados = null;
        resumoFinanceiro.total_vales_efetivados = null;
      } else if (driverVisibility === DRIVER_FINANCIAL_VISIBILITY.COMMISSION_PLUS_BASE) {
        freteLimpo.valor_tonelada_km = null;
        freteLimpo.valor_km = null;
        freteLimpo.valor_tonelada = null;
        freteLimpo.toneladas = null;
        // Não expõe resultado operacional nem decomposição de custos internos da empresa
        resumoFinanceiro.resultado_operacional = null;
        resumoFinanceiro.margem_percentual = null;
        resumoFinanceiro.custos_diretos = null;
        resumoFinanceiro.total_despesas_efetivadas = null;
        resumoFinanceiro.total_abastecimentos_efetivados = null;
        resumoFinanceiro.total_vales_efetivados = null;
      }
      // FULL_FREIGHT_FINANCIAL mantém todos os campos autorizados
    } else if (!hasFinanceView) {
      freteLimpo.valor_frete = null;
      freteLimpo.valor_tonelada_km = null;
      freteLimpo.valor_km = null;
      freteLimpo.valor_tonelada = null;
      freteLimpo.toneladas = null;
      resumoFinanceiro = {
        restricted: true,
        message: 'Informações financeiras restritas para o seu perfil.',
      };
    }

    // Regra de visibilidade de valores de lançamentos individuais
    const permitirVerValorLancamento = (linha) => {
      if (isSuperAdmin) return true;
      if (isDriver && tipoRemuneracaoFicha === TIPOS_REMUNERACAO.VINCULADO_SALARIO) return false;
      if (!isDriver) return hasFinanceView;
      if (driverVisibility === DRIVER_FINANCIAL_VISIBILITY.FULL_FREIGHT_FINANCIAL) return true;
      // Em commission_only e commission_plus_base, o motorista só enxerga valores que ele mesmo pagou (crédito)
      return linha.quem_pagou === 'motorista';
    };

    const permitirVerValorVale = (_vale) => {
      if (isSuperAdmin) return true;
      if (isDriver && tipoRemuneracaoFicha === TIPOS_REMUNERACAO.VINCULADO_SALARIO) return false;
      if (!isDriver) return hasFinanceView;
      return true; // Vale do próprio motorista (débito de acerto)
    };

    return res.status(200).json({
      frete: freteLimpo,
      motorista: {
        id: freteData.motorista_id,
        nome: motInfo?.usuarios?.nome || 'Não informado',
        placa: motInfo?.placa_veiculo || '-',
        tipo_empresa: motEmpresaTipo || 'transportadora',
      },
      lancamentos: (isSuperAdmin || hasLaunchView) ? {
        despesas: (despesasRaw || []).map((d) => ({
          id: d.id,
          descricao: d.descricao,
          tipo: d.tipo,
          valor: permitirVerValorLancamento(d) ? d.valor : null,
          status: d.status,
          quem_pagou: d.quem_pagou,
          efetivado: lancamentoEfetivado(d),
        })),
        abastecimentos: (abastecimentosRaw || []).map((a) => ({
          id: a.id,
          posto: a.posto,
          litros: a.litros,
          arla_litros: a.arla_litros,
          arla_valor: permitirVerValorLancamento(a) ? a.arla_valor : null,
          valor_total: permitirVerValorLancamento(a) ? a.valor_total : null,
          status: a.status,
          quem_pagou: a.quem_pagou,
          efetivado: lancamentoEfetivado(a),
        })),
        vales: (valesRaw || []).map((v) => ({
          id: v.id,
          descricao: v.descricao,
          valor: permitirVerValorVale(v) ? v.valor : null,
          status: v.status,
          quem_pagou: v.quem_pagou,
          efetivado: lancamentoEfetivado(v),
        })),
      } : {
        restricted: true,
        despesas: [],
        abastecimentos: [],
        vales: [],
      },
      documentos_fiscais: (isSuperAdmin || hasDocumentsView) ? {
        total: (docsRaw || []).length,
        tipos: (docsRaw || []).map((d) => ({ tipo: d.tipo, status: d.status })),
      } : {
        total: null,
        tipos: [],
        restricted: true,
      },
      epod: epodRaw ? {
        id: epodRaw.id,
        status: epodRaw.status,
        entregue_em: epodRaw.comprovado_em,
        recebedor_nome: epodRaw.recebido_por,
      } : null,
      envelope: {
        status: envelopeStatus,
        detalhes: envelopeRaw ? {
          id: envelopeRaw.id,
          envelope_type: envelopeRaw.envelope_type,
          schema_version: envelopeRaw.schema_version,
          sealed_at: envelopeRaw.sealed_at,
          envelope_hash: envelopeRaw.envelope_hash,
          reason: envelopeRaw.reason,
        } : null,
      },
      resumo_financeiro: resumoFinanceiro,
      gerado_em: new Date().toISOString(),
    });
  } catch (error) {
    console.error('Erro ao gerar relatório de fechamento do frete:', error);
    return res.status(500).json({ message: 'Erro ao gerar relatório de fechamento do frete.' });
  }
};


function redigirEventosAuditoria(eventos, eff, isSuperAdmin) {
  if (!Array.isArray(eventos) || isSuperAdmin) return eventos;
  const { hasPermission } = require('../services/permissions/permissionResolver');
  const hasFinanceView = hasPermission(eff, 'finance.operational.view');
  const hasDocumentsView = hasPermission(eff, 'documents.view');
  const hasFleetView = hasPermission(eff, 'fleet.view');

  return eventos.map((ev) => {
    const clone = { ...ev };
    const meta = clone.metadata && typeof clone.metadata === 'object' ? { ...clone.metadata } : {};

    // Finance authority redaction: sem finance.operational.view, nao expor valores/custos
    if (!hasFinanceView) {
      delete meta.valor;
      delete meta.valor_frete;
      delete meta.valor_tonelada_km;
      delete meta.toneladas;
      delete meta.amount;
      delete meta.cost;
      delete meta.financial_snapshot;
    }

    // Document authority redaction: sem documents.view, nao expor storage path / signed url
    if (!hasDocumentsView && clone.source_kind === 'frete_documento_eventos') {
      delete meta.storage_path;
      delete meta.signed_url;
      delete meta.path;
      delete meta.file_path;
    }

    // Fleet authority redaction: sem fleet.view, nao expor custos ou detalhes avancados de frota
    if (!hasFleetView && (clone.source_kind === 'maintenance_events' || clone.source_kind === 'odometer_events')) {
      delete meta.cost;
      delete meta.supplier;
      delete meta.parts;
    }

    clone.metadata = meta;
    return clone;
  });
}

exports.getAuditoriaUnificadaFrete = async (req, res) => {
  try {
    const acesso = await carregarFreteAutorizado(req, req.params.id);
    if (!acesso.frete) return res.status(acesso.status).json(acesso.body);

    const limit = Number(req.query.limit || 100);
    const freteId = String(req.params.id);
    const { data, error } = await supabase.rpc('listar_auditoria_unificada', {
      p_empresa_id: acesso.frete.empresa_id,
      p_limit: Number.isFinite(limit) ? limit : 100,
      p_before_occurred_at: req.query.before_occurred_at || null,
      p_before_event_id: req.query.before_event_id || null,
      p_entity_type: 'frete',
      p_entity_id: freteId,
    });
    if (error) throw error;

    const isSuperAdmin = req.user?.is_super_admin === true;
    const eff = isSuperAdmin ? null : await ensureEffective(req).catch(() => ({ permissions: {} }));
    const eventosRedigidos = redigirEventosAuditoria(data || [], eff, isSuperAdmin);

    return res.status(200).json({ frete_id: freteId, eventos: eventosRedigidos });
  } catch (error) {
    console.error('Erro ao buscar auditoria unificada do frete:', error);
    return res.status(500).json({ message: 'Erro ao buscar auditoria unificada do frete.' });
  }
};

exports.corrigirFinanceiro = async (req, res) => {
  const { id } = req.params;

  try {
    const isSuperAdmin = req.user.is_super_admin === true;
    // RBV9-INV-110: defesa em profundidade pela MESMA autoridade da rota
    // (`finance.operational.manage`), não pela classe de conta. O gate anterior era
    // `role==='admin'`, que não negava ninguém interno — e, quando a classe legada
    // deixar de ser universal, negaria justamente quem tem a permissão.
    //
    // O controller não confia em que a rota filtrou: `requirePermission` já resolveu o
    // efetivo e o deixou em `req`, então reconferir aqui não custa consulta nova.
    if (!isSuperAdmin) {
      const efetivo = await ensureEffective(req);
      if (!(efetivo && efetivo.permissions && efetivo.permissions['finance.operational.manage'] === true)) {
        return res.status(403).json({ message: 'Permissão insuficiente para esta ação.', permission: 'finance.operational.manage' });
      }
    }

    const { data: frete, error: freteError } = await supabase
      .from('fretes')
      .select('*')
      .eq('id', id)
      .single();

    if (freteError || !frete) {
      return res.status(404).json({ message: 'Frete nao encontrado.' });
    }
    if (!isSuperAdmin) {
      req.operationalScope = await resolverEscopoOperacional(req, { empresaId: frete.empresa_id });
    }
    if (!isSuperAdmin && (frete.empresa_id !== req.empresa_id || !canAccessUnit(req.operationalScope, frete.unidade_operacional_id || null))) {
      return res.status(403).json({ message: 'Acesso negado.' });
    }

    const preparo = prepararCorrecaoFinanceira({
      freteAtual: frete,
      campos: req.body.fields,
    });
    if (!preparo.ok) {
      return res.status(422).json(respostaErroCorrecaoFinanceira(preparo, frete));
    }

    // Integridade: comissão fora da regra é exceção — exige aprovador.
    if (!isSuperAdmin && preparo.patch && (preparo.patch.comissao_calculada !== undefined || preparo.patch.comissao_valor !== undefined)) {
      const ctxCom = await carregarContextoRemuneracao(frete.motorista_id, null).catch(() => ({}));
      const divCom = comissaoForaDaRegra({ valorFrete: preparo.patch.valor_frete ?? frete.valor_frete,
        comissaoValor: preparo.patch.comissao_calculada ?? preparo.patch.comissao_valor,
        percentualRegra: ctxCom.percentual, pagaComissao: ctxCom.paga });
      if (divCom) {
        const effCom = await ensureEffective(req).catch(() => null);
        if (!(effCom?.permissions?.['launch.approve'] === true)) {
          return res.status(409).json({ message: 'Comissão fora da regra exige aprovação do gestor.', codigo: 'INTEGRIDADE_COMISSAO_EXCECAO', divergencia: divCom.divergencia });
        }
      }
    }
    const actorUserId = await resolverActorUserIdAuditoria(req.user.uid);
    const { data, error } = await supabase.rpc('corrigir_frete_financeiro_legacy', {
      p_frete_id: id,
      p_empresa_id: frete.empresa_id,
      p_actor_user_id: actorUserId,
      p_actor_auth_uid: req.user.uid || null,
      p_reason: req.body.reason,
      p_source: 'painel_admin',
      p_request_id: req.body.request_id,
      p_correction_type: 'manual_legacy_financial_correction',
      p_expected_before_snapshot: preparo.before_snapshot,
      p_patch: preparo.patch,
    });

    if (error) {
      const codigo = erroRpcCorrecaoFinanceira(error);
      if (codigo === 'frete_financial_correction_not_found') {
        return res.status(404).json({ error: codigo, message: 'Frete nao encontrado.' });
      }
      if (codigo === 'frete_financial_correction_concurrent_change') {
        return res.status(409).json({
          error: codigo,
          message: 'Este frete foi alterado por outra operacao. Atualize os dados e tente novamente.',
        });
      }
      if (codigo) {
        return res.status(422).json({
          error: codigo,
          message: codigo === 'frete_operational_limit'
            ? 'Valor fora dos limites operacionais. Confira os dados do frete.'
            : 'Correcao financeira invalida.',
        });
      }
      throw error;
    }

    return res.status(200).json({
      ok: true,
      ...data,
    });
  } catch (error) {
    console.error('Erro ao corrigir financeiro do frete:', error);
    return res.status(500).json({ message: 'Erro ao corrigir dados financeiros do frete.' });
  }
};

exports.update = async (req, res) => {
  const { id } = req.params;

  try {
    const isSuperAdmin = req.user.is_super_admin === true;
    const isAdmin = req.user.role === 'admin';

    const { data: checkData, error: checkError } = await supabase
      .from('fretes')
      .select('*')
      .eq('id', id)
      .single();

    if (checkError || !checkData) {
      return res.status(404).json({ message: 'Frete não encontrado.' });
    }

    // Ownership por perfil (espelha exports.finalizar):
    //  - super-admin: sempre pode
    //  - admin de empresa: só fretes da própria empresa (isolamento multi-tenant)
    //  - motorista: só o próprio frete
    if (!isSuperAdmin) {
      if (isAdmin) {
        req.operationalScope = await resolverEscopoOperacional(req, { empresaId: checkData.empresa_id });
        if (checkData.empresa_id !== req.empresa_id || !canAccessUnit(req.operationalScope, checkData.unidade_operacional_id || null)) {
          return res.status(403).json({ message: 'Acesso negado.' });
        }
      } else if (checkData.motorista_id !== req.user.uid) {
        return res.status(403).json({ message: 'Acesso negado.' });
      }
    }

    // PR G/H (H2.1): a trava de cancelamento vale também neste PATCH —
    // frete finalizado não sai de 'finalizado' por edição genérica
    // (cancelar/reabrir reescreveria receita/comissão/acerto fechados).
    if (checkData.status === 'finalizado'
      && req.body?.status !== undefined
      && req.body.status !== 'finalizado') {
      return res.status(409).json({
        message: 'Frete finalizado não pode ser cancelado. Use a correção financeira auditada.',
        codigo: 'FRETE_FINALIZADO_NAO_CANCELA',
      });
    }

    if (req.body?.status !== 'finalizado' && contemCampoFinanceiro(req.body || {})) {
      return res.status(422).json({
        error: 'frete_financial_correction_endpoint_required',
        message: 'Use a correcao financeira auditada para alterar modalidade, valores, toneladas ou KM do frete.',
      });
    }

    // Extrair APENAS campos permitidos (previne mass assignment)
    // data com alias (dataFrete) para não colidir com o const { data } do Supabase abaixo
    const { origem, destino, cliente_contratante, km_inicial, km_final, valor_frete, status, quem_recebeu, data: dataFrete, modalidade_calculo, toneladas, valor_tonelada_km, valor_km, valor_tonelada } = req.body;
    const allowedUpdate = {};
    if (origem !== undefined) allowedUpdate.origem = origem;
    if (destino !== undefined) allowedUpdate.destino = destino;
    // Cliente/embarcador contratante (opcional, migration 143): texto livre,
    // vazio limpa. Sem a coluna, o update cai para sem ele (abaixo).
    if (cliente_contratante !== undefined) {
      allowedUpdate.cliente_contratante = typeof cliente_contratante === 'string' && cliente_contratante.trim()
        ? cliente_contratante.trim().slice(0, 300) : null;
    }
    if (km_inicial !== undefined) allowedUpdate.km_inicial = Number(km_inicial);
    if (km_final !== undefined) allowedUpdate.km_final = Number(km_final);
    if (valor_frete !== undefined) allowedUpdate.valor_frete = parseFloat(valor_frete);
    if (status !== undefined) allowedUpdate.status = status;
    if (quem_recebeu !== undefined) allowedUpdate.quem_recebeu = quem_recebeu;
    if (dataFrete !== undefined) allowedUpdate.data = dataFrete;
    if (modalidade_calculo !== undefined) allowedUpdate.modalidade_calculo = modalidade_calculo;
    if (toneladas !== undefined) allowedUpdate.toneladas = Number(toneladas);
    if (valor_tonelada_km !== undefined) allowedUpdate.valor_tonelada_km = Number(valor_tonelada_km);
    if (valor_km !== undefined) allowedUpdate.valor_km = Number(valor_km);
    if (valor_tonelada !== undefined) allowedUpdate.valor_tonelada = Number(valor_tonelada);

    if (Object.keys(allowedUpdate).length === 0) {
      return res.status(400).json({ message: 'Nenhum campo válido para atualizar.' });
    }

    // Integridade Operacional: alteração sensível após aprovação exige
    // nova aprovação — quem não aprova não altera direto (prevenção).
    const alteradosPosAprovacao = camposAlteradosPosAprovacao(checkData, allowedUpdate);
    if (alteradosPosAprovacao.length > 0 && !isSuperAdmin) {
      const effInt = await ensureEffective(req).catch(() => null);
      if (!(effInt?.permissions?.['launch.approve'] === true)) {
        return res.status(409).json({ message: 'Frete já aprovado pelo gestor: esta alteração exige nova aprovação.', codigo: 'INTEGRIDADE_NOVA_APROVACAO', campos: alteradosPosAprovacao });
      }
    }
    // Cálculo por modalidade (merge do que veio no body sobre o já gravado):
    //  - derivada (por_km/por_tonelada/tonelada_km): valor_frete é SEMPRE
    //    derivado pelo cálculo canônico; ignora valor manual. Se ainda não dá
    //    para calcular (ex.: falta km_final), não deixa passar valor
    //    inconsistente — remove valor_frete do update, preservando o atual.
    //  - trocar de modalidade: limpa insumos que a nova não usa (sem resíduo).
    const modalidadeEfetiva = allowedUpdate.modalidade_calculo ?? checkData.modalidade_calculo ?? 'valor_fixo';
    const insumosEfetivos = {
      modalidade_calculo: modalidadeEfetiva,
      toneladas: allowedUpdate.toneladas ?? checkData.toneladas,
      valor_tonelada_km: allowedUpdate.valor_tonelada_km ?? checkData.valor_tonelada_km,
      valor_km: allowedUpdate.valor_km ?? checkData.valor_km,
      valor_tonelada: allowedUpdate.valor_tonelada ?? checkData.valor_tonelada,
      km_inicial: allowedUpdate.km_inicial ?? checkData.km_inicial,
      km_final: allowedUpdate.km_final ?? checkData.km_final,
    };
    if (MODALIDADES_DERIVADAS.includes(modalidadeEfetiva)) {
      const calc = calcularValorFrete(insumosEfetivos);
      if (calc !== null) {
        allowedUpdate.valor_frete = calc;
      } else {
        delete allowedUpdate.valor_frete;
      }
    }
    if (allowedUpdate.modalidade_calculo !== undefined) {
      const manter = {
        valor_fixo: [],
        por_km: ['valor_km'],
        por_tonelada: ['toneladas', 'valor_tonelada'],
        tonelada_km: ['toneladas', 'valor_tonelada_km'],
      }[modalidadeEfetiva] || [];
      for (const campo of ['toneladas', 'valor_tonelada_km', 'valor_km', 'valor_tonelada']) {
        if (!manter.includes(campo)) allowedUpdate[campo] = null;
      }
    }

    // Defense-in-depth: autônomo SEMPRE recebe via 'motorista'. Força o valor independentemente
    // do body (espelha a trava do frontend). Vinculado preserva o valor enviado. Lookup pelo tipo
    // real da empresa (motoristas → empresas.tipo), nunca por nome; falha → fallback leniente + log.
    if (allowedUpdate.quem_recebeu !== undefined) {
      const autonomo = await isMotoristaAutonomo(checkData.motorista_id);
      if (autonomo === true) {
        allowedUpdate.quem_recebeu = 'motorista';
      } else if (autonomo === null) {
        console.warn('[fretesController:update] lookup tipo empresa falhou; mantendo quem_recebeu do body (fallback leniente).');
      }
    }

    // Trava de finalização: bloqueia se o motorista tiver lançamentos pendentes (vale p/ todos)
    if (allowedUpdate.status === 'finalizado' && await freteTemPendencias(id)) {
      return res.status(409).json({ message: MSG_PENDENCIAS });
    }
    if (allowedUpdate.status === 'ativo' && checkData.status === 'pendente' && !checkData.foto_odometro_inicial_path) {
      return res.status(422).json({ message: 'Envie a foto do odômetro inicial para ativar o frete.' });
    }
    // Novo fluxo de odômetro: espelha exports.finalizar TAMBÉM neste PATCH, para que
    // uma finalização via update (status → 'finalizado') não contorne a trava de foto
    // (defense-in-depth: a regra vale no backend, não só no painel). Fonte de verdade =
    // foto_odometro_inicial_path. Fretes legados (sem foto inicial) seguem finalizáveis.
    if (allowedUpdate.status === 'finalizado') {
      if (checkData.status === 'pendente' && !checkData.foto_odometro_inicial_path) {
        return res.status(422).json({ message: 'Envie a foto do odômetro inicial para ativar o frete.' });
      }
      if (checkData.foto_odometro_inicial_path && !checkData.foto_odometro_final_path) {
        return res.status(422).json({ message: 'Envie a foto do odômetro final para concluir o frete.' });
      }
    }

    // Trava de sanidade operacional (espelha o create): valida os valores EFETIVOS
    // após o merge (o que veio no body sobre o já gravado) antes de persistir.
    // Reprova → 422, sem update.
    const limite = validarLimitesFrete({
      modalidade: modalidadeEfetiva,
      valorFrete: 'valor_frete' in allowedUpdate ? allowedUpdate.valor_frete : undefined,
      toneladas: insumosEfetivos.toneladas,
      valorToneladaKm: insumosEfetivos.valor_tonelada_km,
      valorKm: insumosEfetivos.valor_km,
      valorTonelada: insumosEfetivos.valor_tonelada,
      kmInicial: insumosEfetivos.km_inicial,
      kmFinal: insumosEfetivos.km_final,
    });
    if (!limite.ok) return res.status(422).json(respostaLimiteFrete(limite));

    if (allowedUpdate.status === 'finalizado') {
      if (!isSuperAdmin) {
        const { hasPermission } = require('../services/permissions/permissionResolver');
        const eff = await ensureEffective(req);
        if (!hasPermission(eff, 'freight.finish')) {
          return res.status(403).json({
            message: 'Permissão insuficiente para finalizar frete.',
            permission: 'freight.finish',
          });
        }
      }

      const camposPermitidosNoFechamento = new Set(['status', 'km_inicial', 'km_final', 'valor_frete']);
      const camposNaoAtomicos = Object.keys(allowedUpdate).filter((campo) => !camposPermitidosNoFechamento.has(campo));
      if (camposNaoAtomicos.length > 0) {
        return res.status(422).json({
          error: 'frete_finalization_requires_dedicated_closure',
          fields: camposNaoAtomicos,
          message: 'Edite estes campos antes de finalizar. O fechamento formal grava status, KM, valor e envelope em uma unica transacao.',
        });
      }

      const resultado = await finalizarFreteComEnvelope(supabase, req, {
        freteId: id,
        empresaId: checkData.empresa_id,
        patch: allowedUpdate,
        reason: 'formal freight closure via patch update',
      });
      const freteFechado = resultado?.frete || null;
      return res.status(200).json(
        (!isAdmin && !isSuperAdmin && freteFechado)
          ? await redigirFreteParaMotoristaSeAplicavel(req, freteFechado)
          : freteFechado
      );
    }

    let { data, error } = await supabase
      .from('fretes')
      .update(allowedUpdate)
      .eq('id', id)
      .select()
      .single();
    if (error && 'cliente_contratante' in allowedUpdate
        && (error.code === 'PGRST204' || error.code === '42703')
        && /cliente_contratante/.test(error.message || '')) {
      // Migration 143 ainda não aplicada: edição segue sem o cliente.
      const { cliente_contratante: _omitido, ...semCliente } = allowedUpdate;
      if (Object.keys(semCliente).length === 0) {
        return res.status(503).json({
          message: 'O cliente contratante ainda não pode ser salvo: a migration 143 ainda não foi aplicada.',
          code: 'cliente_contratante_schema_missing',
        });
      }
      ({ data, error } = await supabase.from('fretes').update(semCliente).eq('id', id).select().single());
    }

    if (error) throw error;
    // Escrita também redige para o motorista (interno mantém o contrato).
    res.status(200).json(
      (!isAdmin && !isSuperAdmin)
        ? await redigirFreteParaMotoristaSeAplicavel(req, data)
        : data
    );
  } catch (error) {
    if (responderErroEnvelope(res, error)) return;
    console.error('Erro ao atualizar frete:', error);
    res.status(500).json({ message: 'Erro ao atualizar frete.' });
  }
};

exports.finalizar = async (req, res) => {
  const { id } = req.params;
  const isSuperAdmin = req.user.is_super_admin === true;
  const isAdmin = req.user.role === 'admin';

  try {
    // Busca o frete e verifica ownership
    const { data: frete, error: freteError } = await supabase
      .from('fretes')
      .select('*')
      .eq('id', id)
      .single();

    if (freteError || !frete) return res.status(404).json({ message: 'Frete não encontrado.' });

    // super-admin: sempre pode
    if (!isSuperAdmin) {
      // admin empresa: verifica se o frete é da empresa
      if (isAdmin) {
        req.operationalScope = await resolverEscopoOperacional(req, { empresaId: frete.empresa_id });
        if (frete.empresa_id !== req.empresa_id || !canAccessUnit(req.operationalScope, frete.unidade_operacional_id || null)) {
          return res.status(403).json({ message: 'Acesso negado.' });
        }
      } else {
        // motorista: verifica ownership + permissão
        if (frete.motorista_id !== req.user.uid) {
          return res.status(403).json({ message: 'Acesso negado.' });
        }

        // P2 — freight.finish agora resolvido pelo modelo V9 (templates+overrides),
        // com dual-read do legado (pode_finalizar_viagem) e bypass do autônomo
        // preservados no resolver → EFFECTIVE_BEFORE = EFFECTIVE_AFTER.
        const { data: motData } = await supabase
          .from('motoristas')
          .select('empresas(tipo)')
          .eq('id', req.user.uid)
          .single();
        const { loadEffectivePermissions, hasPermission } = require('../services/permissions/permissionResolver');
        const effFinish = await loadEffectivePermissions(supabase, {
          uid: req.user.uid, tipo: 'motorista',
          empresa_id: frete.empresa_id, empresa_tipo: motData?.empresas?.tipo ?? null,
        });
        if (!hasPermission(effFinish, 'freight.finish')) {
          return res.status(403).json({
            message: 'Sua empresa não autorizou a finalização de viagens pelo app. Contate o administrador.'
          });
        }
      }
    }

    if (frete.status === 'finalizado') {
      return res.status(400).json({ message: 'Esta viagem já está finalizada.' });
    }
    if (frete.status === 'pendente' && !frete.foto_odometro_inicial_path) {
      return res.status(422).json({ message: 'Envie a foto do odômetro inicial para ativar o frete.' });
    }

    // Trava de finalização: bloqueia se a viagem tiver lançamentos pendentes (vale p/ todos, inclusive super-admin)
    if (await freteTemPendencias(frete.id)) {
      return res.status(409).json({ message: MSG_PENDENCIAS });
    }

    // Compatibilidade: a obrigação vale para o novo fluxo, identificado pela
    // foto inicial. Fretes antigos sem path continuam finalizáveis.
    if (frete.foto_odometro_inicial_path && !frete.foto_odometro_final_path) {
      return res.status(422).json({ message: 'Envie a foto do odômetro final para concluir o frete.' });
    }

    // Série 1.5 (KM na finalização): o app NOVO envia km_inicial/km_final no corpo;
    // quando vierem, validamos (positivos, km_final > km_inicial) e persistimos junto da
    // finalização. App/cliente ANTIGO não manda KM → finaliza como antes (compatibilidade;
    // a trava obrigatória rígida fica para um PR posterior, após o APK novo validado).
    const updatePayload = { status: 'finalizado' };
    const { km_inicial: kmIniBody, km_final: kmFinBody } = req.body || {};
    const temKmIni = kmIniBody !== undefined && kmIniBody !== null && kmIniBody !== '';
    const temKmFin = kmFinBody !== undefined && kmFinBody !== null && kmFinBody !== '';

    if (frete.foto_odometro_inicial_path && !temKmFin
      && (frete.km_final === null || frete.km_final === undefined || frete.km_final === '')) {
      return res.status(422).json({ message: 'Informe o KM final para finalizar o frete.' });
    }

    if (temKmFin) {
      const kmFinal = Number(kmFinBody);
      if (!Number.isFinite(kmFinal) || kmFinal <= 0) {
        return res.status(422).json({ message: 'KM final inválido.' });
      }
      // KM inicial efetivo: o enviado agora (se houver) ou o já gravado no frete.
      let kmInicialEfetivo = frete.km_inicial;
      if (temKmIni) {
        const kmIni = Number(kmIniBody);
        if (!Number.isFinite(kmIni) || kmIni <= 0) {
          return res.status(422).json({ message: 'KM inicial inválido.' });
        }
        kmInicialEfetivo = kmIni;
        updatePayload.km_inicial = kmIni;
      }
      if (kmInicialEfetivo === null || kmInicialEfetivo === undefined) {
        return res.status(422).json({ message: 'Informe o KM inicial para finalizar.' });
      }
      if (kmFinal <= Number(kmInicialEfetivo)) {
        return res.status(422).json({ message: 'KM final deve ser maior que o KM inicial.' });
      }
      updatePayload.km_final = kmFinal;
    } else if (temKmIni) {
      // KM inicial enviado isolado (sem km_final): valida e salva, mas não finaliza com média.
      const kmIni = Number(kmIniBody);
      if (!Number.isFinite(kmIni) || kmIni <= 0) {
        return res.status(422).json({ message: 'KM inicial inválido.' });
      }
      updatePayload.km_inicial = kmIni;
    }

    // Frete por tonelada/km: NÃO pode ser finalizado sem KM final — senão ficaria
    // "finalizado" com valor 0 provisório e distância ausente (bug corrigido aqui).
    // O km_final efetivo é o enviado nesta finalização (updatePayload.km_final) ou o
    // já gravado no frete. Regras (retorna 422 e NÃO altera status quando falham):
    //  - km_final obrigatório;
    //  - km_inicial obrigatório (sem ele não há distância);
    //  - km_final > km_inicial (calcularValorToneladaKm devolve null caso contrário).
    // Só quando tudo é válido calculamos o valor definitivo e prosseguimos com a
    // finalização = toneladas * (km_final - km_inicial) * valor_tonelada_km.
    if (MODALIDADES_DERIVADAS.includes(frete.modalidade_calculo)) {
      const kmFinalEfetivo = updatePayload.km_final ?? frete.km_final;
      const kmInicialEfetivo = updatePayload.km_inicial ?? frete.km_inicial;
      if (MODALIDADES_EXIGEM_KM_FINAL.includes(frete.modalidade_calculo)) {
        if (kmFinalEfetivo === null || kmFinalEfetivo === undefined || kmFinalEfetivo === '') {
          return res.status(422).json({ message: 'Informe o KM final para finalizar um frete calculado por distância.' });
        }
        if (kmInicialEfetivo === null || kmInicialEfetivo === undefined || kmInicialEfetivo === '') {
          return res.status(422).json({ message: 'Informe o KM inicial para finalizar um frete calculado por distância.' });
        }
      }
      const calc = calcularValorFrete({
        ...frete,
        km_inicial: kmInicialEfetivo,
        km_final: kmFinalEfetivo,
      });
      if (calc === null) {
        return res.status(422).json({
          message: MODALIDADES_EXIGEM_KM_FINAL.includes(frete.modalidade_calculo)
            ? 'O KM final deve ser maior que o KM inicial.'
            : 'Insumos do cálculo do frete incompletos. Corrija o frete pelo painel antes de finalizar.',
        });
      }
      // Trava de sanidade operacional: o valor derivado na finalização também
      // respeita os tetos. Reprova → 422, sem finalizar.
      const limite = validarLimitesFrete({
        modalidade: frete.modalidade_calculo,
        valorFrete: calc,
        toneladas: frete.toneladas,
        valorToneladaKm: frete.valor_tonelada_km,
        valorKm: frete.valor_km,
        valorTonelada: frete.valor_tonelada,
        kmInicial: kmInicialEfetivo,
        kmFinal: kmFinalEfetivo,
      });
      if (!limite.ok) return res.status(422).json(respostaLimiteFrete(limite, mensagemFinalizacaoLimite(limite)));
      updatePayload.valor_frete = calc;
    }

    // Offline anti-fraude: finalização registrada sem rede chega assinada;
    // divergência não bloqueia o motorista, mas fica pendente de validação
    // do gestor (auditoria + alerta), nunca verdade absoluta.
    const offline = offlineAntiFraude.extrairOffline(req.body || {});
    let offlineResultado = null;
    if (offline) {
      const ctxSrv = await offlineAntiFraude.contextoServidor(supabase, offline);
      if (ctxSrv.duplicado && frete.status === 'finalizado') {
        return res.status(200).json({ ...frete, offline_duplicado: true });
      }
      const divergencias = offlineAntiFraude.validarRegistroOffline(offline, {
        ...ctxSrv,
        freteCriadoEm: frete.created_at,
        kmInicial: updatePayload.km_inicial ?? frete.km_inicial,
        kmFinal: updatePayload.km_final ?? frete.km_final,
        distanciaEstimadaKm: frete.distancia_estimada_km ?? frete.distancia_km ?? null,
      });
      offlineResultado = await offlineAntiFraude.registrarAuditoriaOffline(supabase, {
        offline, tipo: 'finalizar_frete', frete, divergencias, actorId: req.user?.uid,
      });
    }
    const resultado = await finalizarFreteComEnvelope(supabase, req, {
      freteId: id,
      empresaId: frete.empresa_id,
      patch: updatePayload,
      reason: 'formal freight closure via finalizar endpoint',
    });
    const data = resultado?.frete;
    notificacaoService.notificarViagemFinalizada(
      { ...data, unidade_operacional_id: data?.unidade_operacional_id || frete.unidade_operacional_id || null },
      { actorId: req.user?.uid },
    ).catch(() => {});
    // SEC-1: fim de viagem → se o motorista não tem mais viagem ativa, revoga suas
    // credenciais de tracking (best-effort; a validação já rejeita canonicamente).
    revogarTrackingSeSemViagemAtiva({ empresaId: frete.empresa_id, motoristaId: frete.motorista_id, motivo: 'viagem_finalizada' });
    // Sinal realtime para refresh direcionado (Torre/Campaign). Best-effort.
    publicarStatusFrete(data);
    // Finalizar pelo motorista é mantido, mas a resposta é redigida pelo
    // tipo de remuneração (salário: nenhum valor; comissão: só a comissão).
    res.status(200).json(
      (!isAdmin && !isSuperAdmin)
        ? await redigirFreteParaMotoristaSeAplicavel(req, data)
        : data
    );
  } catch (error) {
    if (responderErroEnvelope(res, error)) return;
    console.error('Erro ao finalizar frete:', error);
    res.status(500).json({ message: 'Erro ao finalizar viagem.' });
  }
};

// Estimativa de viagem/frete (não persiste): cálculo canônico com a distância
// estimada da rota quando ainda não há KM final. A resposta respeita o tipo
// de remuneração de quem pergunta: autônomo/interno vê o valor; vinculado com
// comissão vê só a comissão estimada; salário fechado não vê valor nenhum.
// Interno pode estimar para um motorista (motorista_id) e recebe o recorte
// daquele motorista junto do valor cheio (campo *_motorista).
exports.estimativa = async (req, res) => {
  try {
    const isSuperAdmin = req.user?.is_super_admin === true;
    const isMotorista = req.user?.role === 'motorista' || req.user?.tipo === 'motorista';
    const estimativa = estimarValorFrete(req.body || {});
    if (estimativa.modalidade === null) {
      return res.status(400).json({ message: 'Modalidade inválida.' });
    }
    const limite = validarLimitesFrete({
      modalidade: estimativa.modalidade,
      valorFrete: estimativa.valor_estimado ?? undefined,
      toneladas: req.body.toneladas,
      valorToneladaKm: req.body.valor_tonelada_km,
      valorKm: req.body.valor_km,
      valorTonelada: req.body.valor_tonelada,
      kmInicial: req.body.km_inicial,
      kmFinal: req.body.km_final,
    });
    if (!limite.ok) return res.status(422).json(respostaLimiteFrete(limite));

    const base = {
      modalidade_calculo: estimativa.modalidade,
      distancia_km: estimativa.distancia_km,
      estimativa: estimativa.estimativa,
    };

    if (isMotorista && !isSuperAdmin) {
      const ctxRem = await carregarContextoRemuneracao(req.user.uid, req.user.empresa_tipo);
      if (ctxRem.tipoRemuneracao === TIPOS_REMUNERACAO.VINCULADO_SALARIO) {
        return res.status(200).json({
          ...base,
          tipo_remuneracao: ctxRem.tipoRemuneracao,
          estimativa_disponivel: false,
          message: 'Motorista com salário fechado não visualiza valores da viagem.',
        });
      }
      if (ctxRem.tipoRemuneracao === TIPOS_REMUNERACAO.VINCULADO_COMISSAO) {
        const pct = Number(ctxRem.percentual);
        return res.status(200).json({
          ...base,
          tipo_remuneracao: ctxRem.tipoRemuneracao,
          estimativa_disponivel: estimativa.valor_estimado !== null,
          comissao_percentual: Number.isFinite(pct) ? pct : null,
          comissao_estimada: (estimativa.valor_estimado !== null && Number.isFinite(pct))
            ? Math.round(estimativa.valor_estimado * (pct / 100) * 100) / 100
            : null,
        });
      }
      return res.status(200).json({
        ...base,
        tipo_remuneracao: ctxRem.tipoRemuneracao,
        estimativa_disponivel: estimativa.valor_estimado !== null,
        valor_estimado: estimativa.valor_estimado,
      });
    }

    // Interno/super-admin: valor cheio; com motorista_id, também o recorte dele.
    const resposta = {
      ...base,
      estimativa_disponivel: estimativa.valor_estimado !== null,
      valor_estimado: estimativa.valor_estimado,
    };
    if (req.body.motorista_id) {
      const ctxRem = await carregarContextoRemuneracao(req.body.motorista_id, null);
      resposta.tipo_remuneracao_motorista = ctxRem.tipoRemuneracao;
      if (ctxRem.tipoRemuneracao === TIPOS_REMUNERACAO.VINCULADO_COMISSAO) {
        const pct = Number(ctxRem.percentual);
        resposta.comissao_percentual_motorista = Number.isFinite(pct) ? pct : null;
        resposta.comissao_estimada_motorista = (estimativa.valor_estimado !== null && Number.isFinite(pct))
          ? Math.round(estimativa.valor_estimado * (pct / 100) * 100) / 100
          : null;
      }
    }
    return res.status(200).json(resposta);
  } catch (error) {
    console.error('Erro ao estimar frete:', error);
    return res.status(500).json({ message: 'Erro ao estimar o frete.' });
  }
};

exports.delete = async (req, res) => {
  const { id } = req.params;
  try {
    const isSuperAdmin = req.user.is_super_admin === true;
    const isAdmin = req.user.role === 'admin';

    // Cancelar = marcar status 'cancelado' (nunca delete físico). Antes, verifica ownership
    // por perfil (espelha exports.finalizar):
    //  - super-admin: sempre pode
    //  - admin de empresa: só fretes da própria empresa (isolamento multi-tenant)
    //  - motorista: só o próprio frete
    const { data: frete, error: freteError } = await supabase
      .from('fretes')
      .select('id, motorista_id, empresa_id, unidade_operacional_id, status')
      .eq('id', id)
      .single();

    if (freteError || !frete) return res.status(404).json({ message: 'Frete não encontrado.' });

    if (!isSuperAdmin) {
      if (isAdmin) {
        req.operationalScope = await resolverEscopoOperacional(req, { empresaId: frete.empresa_id });
        if (frete.empresa_id !== req.empresa_id || !canAccessUnit(req.operationalScope, frete.unidade_operacional_id || null)) {
          return res.status(403).json({ message: 'Acesso negado.' });
        }
      } else if (frete.motorista_id !== req.user.uid) {
        return res.status(403).json({ message: 'Acesso negado.' });
      }
    }

    // Idempotente: cancelar de novo não muda nada nem renotifica.
    if (frete.status === 'cancelado') {
      return res.status(200).json({ message: 'Frete já estava cancelado.' });
    }
    // PR G/H (H2.1): frete FINALIZADO não cancela — para ninguém, nem
    // super-admin. Já entrou em receita/comissão/acerto de período
    // fechado; cancelar reescreveria o passado sem estorno. Correção de
    // frete finalizado é pela correção financeira auditada; um eventual
    // estorno com permissão elevada + motivo é decisão de produto à parte.
    if (frete.status === 'finalizado') {
      return res.status(409).json({
        message: 'Frete finalizado não pode ser cancelado. Use a correção financeira auditada.',
        codigo: 'FRETE_FINALIZADO_NAO_CANCELA',
      });
    }
    const motivo = typeof req.body?.motivo === 'string' ? req.body.motivo.trim().slice(0, 500) : '';
    // Guarda anti-corrida: só cancela se o status ainda não for
    // finalizado/cancelado no momento do UPDATE (outra requisição pode ter
    // finalizado entre a leitura acima e esta escrita).
    const { data: cancelados, error } = await supabase
      .from('fretes')
      .update({ status: 'cancelado' })
      .eq('id', id)
      .neq('status', 'finalizado')
      .neq('status', 'cancelado')
      .select('id');

    if (error) throw error;
    if (!cancelados || cancelados.length === 0) {
      return res.status(409).json({
        message: 'Frete finalizado ou já cancelado não pode ser cancelado.',
        codigo: 'FRETE_FINALIZADO_NAO_CANCELA',
      });
    }
    req.auditContext = {
      entityType: 'frete', entityId: id, action: 'cancelar',
      before: { status: frete.status }, after: { status: 'cancelado' },
      reason: motivo || null,
    };
    // §14: motorista afetado + responsáveis (freight.view), exceto o autor.
    // Best-effort: nunca falha o cancelamento já gravado.
    notificacaoService.notificarEventoOperacional({
      empresa_id: frete.empresa_id,
      actor_id: req.user?.uid || null,
      motorista_id: frete.motorista_id || null,
      tipo: 'frete_cancelado',
      titulo: 'Frete cancelado',
      mensagem: motivo ? `Um frete foi cancelado. Motivo: ${motivo}` : 'Um frete foi cancelado.',
      entidade_tipo: 'frete',
      entidade_id: id,
      event_key: `frete_cancelado:${id}`,
      link: '/relatorios/viagens',
      unidade_operacional_id: frete.unidade_operacional_id || null,
    }).catch((e) => console.warn('[fretesController:delete] notificacao falhou:', e?.message || e));
    // SEC-1: cancelamento de viagem → revoga se o motorista não tem mais viagem ativa.
    revogarTrackingSeSemViagemAtiva({ empresaId: frete.empresa_id, motoristaId: frete.motorista_id, motivo: 'viagem_cancelada' });
    // Sinal realtime para refresh direcionado (Torre/Campaign). Best-effort.
    publicarStatusFrete({ id, empresa_id: frete.empresa_id, status: 'cancelado' });
    res.status(200).json({ message: 'Frete cancelado com sucesso.' });
  } catch (error) {
    res.status(500).json({ message: 'Erro ao cancelar frete.' });
  }
};
