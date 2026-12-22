'use strict';

const crypto = require('node:crypto');
const { calcularComissao } = require('../../utils/comissao');
const { normalizarModalidade, calcularValorFrete, MODALIDADES_DERIVADAS } = require('../../utils/calculoFrete');
const { validarLimitesFrete } = require('../../utils/limitesFrete');
const { ehSchemaAprovacaoAusente, AprovacaoSchemaError } = require('./aprovacaoGestor');

class FreightCreationError extends Error {
  constructor(message, { status = 400, code = 'freight_creation_error', details = null, dbError = null } = {}) {
    super(message);
    this.name = 'FreightCreationError';
    this.status = status;
    this.code = code;
    this.details = details;
    this.dbError = dbError;
  }
}

const respostaLimiteFrete = (limite, message = limite?.message) => ({
  error: 'frete_operational_limit',
  field: limite?.campo,
  current_value: limite?.valorAtual,
  max_value: limite?.limiteValor,
  limit: limite?.limite,
  message: message || 'Valor fora dos limites operacionais. Confira os dados do frete.',
});

async function checkMotoristaStatus(supabase, uid) {
  const { data, error } = await supabase
    .from('usuarios')
    .select('status')
    .eq('id', uid)
    .single();

  if (error || !data) return false;
  return data.status === 'ativo';
}

async function loadMotoristaFreightContext(supabase, motoristaId) {
  // paga_comissao pode ainda não existir (pré-migration 104): tenta com a
  // flag e, se a coluna faltar, relê sem ela (comportamento legado).
  let { data: motorista, error: motoristaError } = await supabase
    .from('motoristas')
    .select('placa_veiculo, percentual_comissao, paga_comissao, empresa_id, unidade_operacional_id')
    .eq('id', motoristaId)
    .single();
  if (motoristaError && (motoristaError.code === 'PGRST204' || motoristaError.code === '42703' || /paga_comissao/.test(motoristaError.message || ''))) {
    ({ data: motorista, error: motoristaError } = await supabase
      .from('motoristas')
      .select('placa_veiculo, percentual_comissao, empresa_id, unidade_operacional_id')
      .eq('id', motoristaId)
      .single());
  }

  if (motoristaError || !motorista) {
    throw new FreightCreationError('Dados do motorista não encontrados.', {
      status: 500,
      code: 'driver_context_not_found',
      dbError: motoristaError || null,
    });
  }

  const { data: empresa, error: empresaError } = await supabase
    .from('empresas')
    .select('tipo')
    .eq('id', motorista.empresa_id)
    .single();

  if (empresaError || !empresa) {
    console.warn('[freightCreationService] lookup tipo empresa falhou; fallback leniente:', empresaError?.message);
  }

  return { motorista, empresa };
}

function resolveQuemRecebeu({ requestedQuemRecebeu, empresaTipo }) {
  if (empresaTipo === 'autonomo') return 'motorista';
  return requestedQuemRecebeu || 'proprietario';
}


function sanitizarRotaEstimativa(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const num = (x) => (Number.isFinite(Number(x)) && x !== null && x !== '' ? Number(x) : null);
  const str = (x, max=300) => (typeof x === 'string' && x.trim() ? x.trim().slice(0, max) : null);
  const out = {
    origin: str(v.origin), destination: str(v.destination),
    route_source: str(v.route_source, 30), provider: str(v.provider, 80),
    distance_km: num(v.distance_km), duration_minutes: num(v.duration_minutes),
    tolls_amount: num(v.tolls_amount), tolls_source: str(v.tolls_source, 30),
    truck_restrictions_status: str(v.truck_restrictions_status, 30),
    resolved_origin: str(v.resolved_origin), resolved_destination: str(v.resolved_destination),
    attribution: str(v.attribution), calculated_at: str(v.calculated_at, 40),
    fuel: v.fuel && typeof v.fuel === 'object' ? { status: str(v.fuel.status,30), liters: num(v.fuel.liters), cost: num(v.fuel.cost) } : null,
    cost: v.cost && typeof v.cost === 'object' ? { fuel_cost: num(v.cost.fuel_cost), tolls_cost: num(v.cost.tolls_cost), estimated_route_cost: num(v.cost.estimated_route_cost), partial: v.cost.partial === true } : null,
  };
  return (out.origin || out.destination || out.distance_km !== null) ? out : null;
}

function buildFreightInsertPayload({
  body = {},
  motoristaId,
  motorista,
  empresa,
  unidadeOperacionalId,
  forcedId = null,
  empresaIdOverride = null,
  aprovacao = null,
}) {
  const modalidade = normalizarModalidade(body.modalidade_calculo) || 'valor_fixo';
  let valorFreteFinal = body.valor_frete !== undefined ? Number(body.valor_frete) : null;

  if (MODALIDADES_DERIVADAS.includes(modalidade)) {
    // Valor sempre derivado dos insumos (cálculo canônico); sem insumo
    // suficiente (ex.: por_km/tonelada_km sem KM final) grava 0 provisório —
    // nunca null (coluna NOT NULL) nem valor digitado inconsistente.
    const calc = calcularValorFrete({ ...body, modalidade_calculo: modalidade });
    valorFreteFinal = calc !== null ? calc : 0;
  }

  const limite = validarLimitesFrete({
    modalidade,
    valorFrete: valorFreteFinal,
    toneladas: body.toneladas,
    valorToneladaKm: body.valor_tonelada_km,
    valorKm: body.valor_km,
    valorTonelada: body.valor_tonelada,
    kmInicial: body.km_inicial,
    kmFinal: body.km_final,
  });
  if (!limite.ok) {
    throw new FreightCreationError('Valor fora dos limites operacionais. Confira os dados do frete.', {
      status: 422,
      code: 'frete_operational_limit',
      details: respostaLimiteFrete(limite),
    });
  }

  const payload = {
    motorista_id: motoristaId,
    empresa_id: empresaIdOverride || motorista.empresa_id,
    unidade_operacional_id: unidadeOperacionalId,
    origem: body.origem,
    destino: body.destino,
    km_inicial: body.km_inicial,
    valor_frete: valorFreteFinal,
    modalidade_calculo: modalidade,
    // Peso da carga é dado operacional em qualquer modalidade (Frente F):
    // valor fixo/por km também preservam toneladas positivas informadas —
    // descartar aqui fazia o aceite da Mesa nascer sem peso no
    // Gerenciamento/Torre. Limites já validados acima.
    toneladas: body.toneladas !== undefined && Number(body.toneladas) > 0 ? Number(body.toneladas) : null,
    valor_tonelada_km: modalidade === 'tonelada_km' && body.valor_tonelada_km !== undefined ? Number(body.valor_tonelada_km) : null,
    valor_km: modalidade === 'por_km' && body.valor_km !== undefined ? Number(body.valor_km) : null,
    valor_tonelada: modalidade === 'por_tonelada' && body.valor_tonelada !== undefined ? Number(body.valor_tonelada) : null,
    quem_recebeu: resolveQuemRecebeu({ requestedQuemRecebeu: body.quem_recebeu, empresaTipo: empresa?.tipo }),
    placa: motorista.placa_veiculo,
    // Aguardando aprovação do gestor: nasce 'pendente' e motorista NÃO é
    // notificado até o gestor aprovar (controller decide a notificação).
    status: aprovacao?.status === 'aguardando' || body.odometro_obrigatorio === true ? 'pendente' : 'ativo',
  };
  // Colunas da migration 140 só entram quando a empresa exige aprovação:
  // opção desligada não depende da migration (fluxo atual intacto).
  if (aprovacao && aprovacao.status && aprovacao.status !== 'nao_exigida') {
    payload.aprovacao_status = aprovacao.status;
    payload.aprovacao_solicitada_por = aprovacao.solicitadaPor || null;
    if (aprovacao.status === 'aprovada') {
      payload.aprovacao_decidida_por = aprovacao.decididaPor || aprovacao.solicitadaPor || null;
      payload.aprovacao_decidida_em = new Date().toISOString();
    }
  }
  if (typeof body.data === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.data)) payload.data = body.data;
  if (typeof body.observacao_lancamento === 'string' && body.observacao_lancamento.trim()) {
    payload.observacao_lancamento = body.observacao_lancamento.trim().slice(0, 1000);
  }
  // Cliente/embarcador contratante (opcional, migration 143): quem compra
  // o serviço. Vazio não entra; lançamento rápido nunca trava por ele.
  if (typeof body.cliente_contratante === 'string' && body.cliente_contratante.trim()) {
    payload.cliente_contratante = body.cliente_contratante.trim().slice(0, 300);
  }
  // Inserção manual auditada (migration 145): quem propôs, motivo, caminho
  // e tentativas anteriores. Sem a coluna, o marcador na observação
  // carrega o registro e a gravação reduz abaixo.
  if (body.insercao_manual && typeof body.insercao_manual === 'object') {
    payload.insercao_manual = body.insercao_manual;
  }
  const rotaEstimativa = sanitizarRotaEstimativa(body.rota_estimativa);
  if (rotaEstimativa) payload.rota_estimativa = rotaEstimativa;

  if (forcedId) payload.id = forcedId;

  return {
    payload,
    comissao: calcularComissao(valorFreteFinal, motorista.percentual_comissao, empresa?.tipo, motorista.paga_comissao),
  };
}

const FREIGHT_INTENT_FIELDS = [
  'motorista_id',
  'empresa_id',
  'origem',
  'destino',
  'km_inicial',
  'valor_frete',
  'modalidade_calculo',
  'toneladas',
  'valor_tonelada_km',
  'valor_km',
  'valor_tonelada',
  'quem_recebeu_solicitado',
  'unidade_operacional_solicitada',
  'odometro_obrigatorio',
];

const NUMERIC_INTENT_FIELDS = new Set([
  'km_inicial',
  'valor_frete',
  'toneladas',
  'valor_tonelada_km',
  'valor_km',
  'valor_tonelada',
]);

function normalizedIntentValue(field, value) {
  if (value === null || value === undefined || value === '') return null;
  return NUMERIC_INTENT_FIELDS.has(field) ? Number(value) : value;
}

function buildFreightIntent({ body = {}, payload = {} } = {}) {
  return {
    motorista_id: payload.motorista_id,
    empresa_id: payload.empresa_id,
    origem: payload.origem,
    destino: payload.destino,
    km_inicial: payload.km_inicial,
    valor_frete: payload.valor_frete,
    modalidade_calculo: payload.modalidade_calculo,
    toneladas: payload.toneladas,
    valor_tonelada_km: payload.valor_tonelada_km,
    valor_km: payload.valor_km ?? null,
    valor_tonelada: payload.valor_tonelada ?? null,
    // Estes campos representam o que o cliente pediu. Placa, unidade derivada,
    // quem_recebeu resolvido e status sao snapshots do contexto de criacao e
    // podem mudar depois sem transformar um retry legitimo em conflito.
    quem_recebeu_solicitado: body.quem_recebeu,
    unidade_operacional_solicitada: body.unidade_operacional_id,
    odometro_obrigatorio: body.odometro_obrigatorio === true,
  };
}

function freightIntentFingerprint(intent) {
  const canonical = FREIGHT_INTENT_FIELDS.reduce((result, field) => {
    result[field] = normalizedIntentValue(field, intent?.[field]);
    return result;
  }, {});
  return crypto.createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

async function createFreight(supabase, {
  user,
  body = {},
  motoristaId,
  resolveOperationalUnit,
  forcedId = null,
  empresaIdOverride = null,
  clientRequestId = null,
  authorizeReplay,
  aprovacao = null,
} = {}) {
  if (forcedId && clientRequestId) {
    throw new FreightCreationError('Autoridades de idempotencia conflitantes.', {
      status: 400,
      code: 'conflicting_idempotency_authorities',
    });
  }
  const effectiveMotoristaId = motoristaId || (user?.role === 'admin' ? (body.motorista_id || user?.uid) : user?.uid);
  const isAtivo = await checkMotoristaStatus(supabase, effectiveMotoristaId);
  if (!isAtivo) {
    throw new FreightCreationError('Motorista não aprovado ou bloqueado.', {
      status: 403,
      code: 'driver_inactive',
    });
  }

  const { motorista, empresa } = await loadMotoristaFreightContext(supabase, effectiveMotoristaId);

  // Decisão Jordão (frente app): motorista VINCULADO não lança viagem — quem
  // lança é a empresa (interno/admin). Só o autônomo lança a própria. Vale
  // mesmo com override/pode_criar_frete legado. Fail-closed: sem confirmar
  // empresa autônoma, motorista não cria.
  const criadorEhMotorista = user?.role === 'motorista' || user?.tipo === 'motorista';
  if (criadorEhMotorista && user?.is_super_admin !== true && empresa?.tipo !== 'autonomo') {
    throw new FreightCreationError('Motorista vinculado não lança viagem. A viagem é lançada pela empresa.', {
      status: 403,
      code: 'vinculado_nao_lanca_viagem',
    });
  }
  const unidadeOperacionalId = resolveOperationalUnit
    ? await resolveOperationalUnit({ motorista, empresa })
    : motorista.unidade_operacional_id || null;

  const { payload, comissao } = buildFreightInsertPayload({
    body,
    motoristaId: effectiveMotoristaId,
    motorista,
    empresa,
    unidadeOperacionalId,
    forcedId,
    empresaIdOverride,
    aprovacao,
  });
  const intent = buildFreightIntent({ body, payload });
  const creationIntentHash = clientRequestId ? freightIntentFingerprint(intent) : null;
  if (clientRequestId) {
    payload.client_request_id = clientRequestId;
    payload.creation_intent_hash = creationIntentHash;
  }

  let { data, error } = await supabase
    .from('fretes')
    .insert(payload)
    .select()
    .single();
  // Migrations 142/143 ainda não aplicadas: lançamento segue sem a coluna
  // ausente (observação/cliente), removendo uma de cada vez se preciso.
  for (const colunaOpcional of ['cliente_contratante', 'observacao_lancamento', 'insercao_manual']) {
    if (error && payload[colunaOpcional] && (error.code === 'PGRST204' || error.code === '42703')
        && new RegExp(colunaOpcional).test(error.message || '')) {
      const { [colunaOpcional]: _omitida, ...semColuna } = payload;
      ({ data, error } = await supabase.from('fretes').insert(semColuna).select().single());
      if (!error) break;
      // A segunda tentativa pode esbarrar na outra coluna: segue o laço
      // removendo também ela do payload já reduzido.
      for (const outra of ['cliente_contratante', 'observacao_lancamento', 'insercao_manual']) {
        if (error && semColuna[outra] && (error.code === 'PGRST204' || error.code === '42703')
            && new RegExp(outra).test(error.message || '')) {
          const { [outra]: _omitida2, ...semAmbas } = semColuna;
          ({ data, error } = await supabase.from('fretes').insert(semAmbas).select().single());
          break;
        }
      }
      break;
    }
  }
  if (error && payload.rota_estimativa && (error.code === 'PGRST204' || error.code === '42703' || /rota_estimativa/.test(error.message || ''))) {
    const { rota_estimativa: _omitida, ...semEstimativa } = payload;
    ({ data, error } = await supabase.from('fretes').insert(semEstimativa).select().single());
  }
  // Migration 111 ainda não aplicada: colunas valor_km/valor_tonelada podem
  // não existir. Modalidade antiga segue criando sem elas; modalidade nova
  // falha na constraint de modalidade (erro tratado no controller).
  if (error && (error.code === 'PGRST204' || error.code === '42703')
      && /valor_km|valor_tonelada/.test(error.message || '')) {
    const { valor_km: _vk, valor_tonelada: _vt, ...semColunasNovas } = payload;
    ({ data, error } = await supabase.from('fretes').insert(semColunasNovas).select().single());
  }

  if (error && payload.aprovacao_status && ehSchemaAprovacaoAusente(error)) {
    const schemaError = new AprovacaoSchemaError();
    throw new FreightCreationError(schemaError.message, {
      status: schemaError.status, code: schemaError.code, dbError: error,
    });
  }
  if (error) {
    if (clientRequestId && error.code === '23505') {
      const { data: existing, error: existingError } = await supabase
        .from('fretes')
        .select('*')
        .eq('empresa_id', payload.empresa_id)
        .eq('client_request_id', clientRequestId)
        .maybeSingle();
      if (existingError) {
        throw new FreightCreationError('Erro ao conferir a requisição repetida.', {
          status: 500,
          code: 'freight_idempotency_lookup_failed',
          dbError: existingError,
        });
      }
      if (existing) {
        if (typeof authorizeReplay !== 'function') {
          throw new FreightCreationError('Autorizador de replay ausente.', {
            status: 500,
            code: 'freight_idempotency_authorizer_missing',
          });
        }
        const replayAllowed = await authorizeReplay({ existing, payload, intent });
        if (!replayAllowed) {
          throw new FreightCreationError('Acesso ao frete repetido negado.', {
            status: 403,
            code: 'freight_idempotency_replay_forbidden',
          });
        }
        if (existing.creation_intent_hash === creationIntentHash) {
          return { data: existing, comissao, replay: true, payload, motorista, empresa };
        }
        throw new FreightCreationError('Identificador de requisição já usado para outro frete.', {
          status: 409,
          code: 'freight_idempotency_conflict',
        });
      }
    }
    if (forcedId && error.code === '23505') {
      const { data: existing, error: existingError } = await supabase
        .from('fretes')
        .select('*')
        .eq('id', forcedId)
        .eq('empresa_id', payload.empresa_id)
        .maybeSingle();
      if (!existingError && existing) return { data: existing, comissao, replay: true, payload, motorista, empresa };
    }
    throw new FreightCreationError('Erro ao inserir frete.', {
      status: 500,
      code: 'freight_insert_failed',
      dbError: error,
    });
  }

  return { data, comissao, replay: false, payload, motorista, empresa };
}

module.exports = {
  FreightCreationError,
  buildFreightIntent,
  buildFreightInsertPayload,
  createFreight,
  freightIntentFingerprint,
  sanitizarRotaEstimativa,
  respostaLimiteFrete,
};
