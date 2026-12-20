const supabase = require('../config/supabase');
const { buscarFreteComAcesso } = require('./freteAcesso');
const { montarLocalizacao } = require('../utils/torreControle');
const { avaliarPonto } = require('../utils/rastreabilidade');

const STATUS_ATIVOS = new Set(['ativo', 'em_viagem', 'em_andamento']);
const STATUS_ENCERRADOS = new Set(['finalizado', 'cancelado']);
const ESTADOS_OPERACIONAIS = new Set([
  'aguardando_primeira',
  'atualizada',
  'interrompida',
  'gps_desativado',
  'permissao_nao_concedida',
  'sem_conexao',
  'rastreamento_encerrado',
]);
const MAX_HISTORICO = 200;
const MAX_FRETES_SESSAO = 4;

const sanitizarLocalizacao = (linha) => {
  if (!linha) return null;
  return {
    frete_id: linha.frete_id,
    motorista_id: linha.motorista_id,
    captured_at: linha.captured_at,
    received_at: linha.received_at,
    accuracy_m: linha.accuracy_m,
    bateria_pct: linha.bateria_pct ?? null,
    carregando: typeof linha.carregando === 'boolean' ? linha.carregando : null,
    velocidade_kmh: linha.velocidade_kmh ?? null,
    source: linha.source,
    latitude: linha.latitude,
    longitude: linha.longitude,
  };
};

const sanitizarEstado = (linha) => {
  if (!linha) return null;
  return {
    frete_id: linha.frete_id,
    motorista_id: linha.motorista_id,
    estado: linha.estado,
    detalhe: linha.detalhe || null,
    atualizado_em: linha.atualizado_em,
    ultima_localizacao_em: linha.ultima_localizacao_em || null,
  };
};

const removerUltimaSeEncerrado = async (frete) => {
  if (!frete?.id || !STATUS_ENCERRADOS.has(String(frete.status || '').toLowerCase())) return;
  await supabase
    .from('frete_localizacao_retencao')
    .upsert({
      frete_id: frete.id,
      empresa_id: frete.empresa_id,
    }, { onConflict: 'frete_id', ignoreDuplicates: true });
  await supabase
    .from('frete_ultima_localizacao')
    .delete()
    .eq('frete_id', frete.id);
  await registrarEstadoFrete(frete, 'rastreamento_encerrado', {
    detalhe: 'Viagem encerrada. Localizacao ativa removida.',
  });
};

// Dedupe EXATO por captured_at: reenvio do mesmo ponto (flush offline
// repetido) nao duplica, mas pontos frequentes (15-60s) da trilha sao
// preservados — a janela antiga de +-60s apagava a trilha frequente.
const dedupePonto = async ({ freteId, capturedAt }) => {
  const { count, error } = await supabase
    .from('frete_localizacoes')
    .select('id', { count: 'exact', head: true })
    .eq('frete_id', freteId)
    .eq('captured_at', capturedAt);
  if (error) throw error;
  return (count || 0) > 0;
};

// Colunas de telemetria (migration 134) podem ainda nao existir em
// producao: escrita/leitura tenta o formato completo e, se o schema
// ainda nao tiver as colunas, repete sem elas em vez de quebrar o
// rastreamento. Apos aplicar a 134, bateria/velocidade passam a gravar.
const COLUNAS_TELEMETRIA = ['bateria_pct', 'carregando', 'velocidade_kmh'];
const COLUNAS_ULTIMA_BASE = 'frete_id, motorista_id, latitude, longitude, accuracy_m, captured_at, received_at, source';
const COLUNAS_ULTIMA = `${COLUNAS_ULTIMA_BASE}, ${COLUNAS_TELEMETRIA.join(', ')}`;

const erroColunaAusente = (error) => {
  if (!error) return false;
  const texto = `${error.code || ''} ${error.message || ''}`;
  return /PGRST204|42703/.test(texto)
    || COLUNAS_TELEMETRIA.some((c) => texto.includes(c));
};

const semTelemetria = (payload) => {
  const copia = { ...payload };
  COLUNAS_TELEMETRIA.forEach((c) => { delete copia[c]; });
  return copia;
};

// executar(payload, colunas) -> { data, error }; repete sem telemetria
// somente quando o erro prova coluna ausente (schema pre-134).
const comFallbackTelemetria = async (payload, executar) => {
  const completo = await executar(payload, COLUNAS_ULTIMA);
  if (!completo.error || !erroColunaAusente(completo.error)) return completo;
  return executar(semTelemetria(payload), COLUNAS_ULTIMA_BASE);
};

const selecionarUltima = async (freteId) => {
  const completo = await supabase
    .from('frete_ultima_localizacao')
    .select(COLUNAS_ULTIMA)
    .eq('frete_id', freteId)
    .maybeSingle();
  if (!completo.error || !erroColunaAusente(completo.error)) return completo;
  return supabase
    .from('frete_ultima_localizacao')
    .select(COLUNAS_ULTIMA_BASE)
    .eq('frete_id', freteId)
    .maybeSingle();
};

// Definição CANÔNICA de "viagem apta ao rastreamento" (mesma usada pela sessão de
// telemetria e pela emissão da credencial escopada — evita divergência de regra).
const listarFretesAtivosDoMotorista = async (empresaId, motoristaId, limite = MAX_FRETES_SESSAO) => {
  if (!empresaId || !motoristaId) return [];
  const { data, error } = await supabase
    .from('fretes')
    .select('id, empresa_id, motorista_id, status, data')
    .eq('empresa_id', empresaId)
    .eq('motorista_id', motoristaId)
    .in('status', Array.from(STATUS_ATIVOS))
    .order('data', { ascending: false })
    .limit(limite);
  if (error) throw error;
  return data || [];
};

const buscarFretesEmAndamentoDoMotorista = async (req) => {
  if (req.user?.role !== 'motorista' || !req.user?.uid || !req.empresa_id) {
    return [];
  }
  return listarFretesAtivosDoMotorista(req.empresa_id, req.user.uid);
};

// Fretes que RECEBEM telemetria nesta requisição:
//  - Ramo TRACKING (credencial escopada): SOMENTE a INTERSEÇÃO já resolvida no guard
//    (escopo IMUTÁVEL da emissão ∩ viagens ainda ativas). Uma viagem futura fora do
//    snapshot NUNCA entra — evita RESSURREIÇÃO de credencial.
//  - Ramo SESSÃO (Flutter/legado): todas as viagens ativas do motorista (comportamento atual).
const buscarFretesParaTelemetria = async (req) => {
  if (req.authKind === 'tracking') {
    return Array.isArray(req.trackingFretes) ? req.trackingFretes : [];
  }
  return buscarFretesEmAndamentoDoMotorista(req);
};

const listarUltimasPorFrete = async (ids) => {
  if (!ids.length) return new Map();
  let resultado = await supabase
    .from('frete_ultima_localizacao')
    .select(COLUNAS_ULTIMA)
    .in('frete_id', ids);
  if (resultado.error && erroColunaAusente(resultado.error)) {
    resultado = await supabase
      .from('frete_ultima_localizacao')
      .select(COLUNAS_ULTIMA_BASE)
      .in('frete_id', ids);
  }
  if (resultado.error) throw resultado.error;
  return new Map((resultado.data || []).map((l) => [l.frete_id, l]));
};

const listarEstadosPorFrete = async (ids) => {
  if (!ids.length) return new Map();
  const { data, error } = await supabase
    .from('frete_localizacao_estado')
    .select('frete_id, motorista_id, estado, detalhe, atualizado_em, ultima_localizacao_em')
    .in('frete_id', ids);
  if (error) throw error;
  return new Map((data || []).map((l) => [l.frete_id, l]));
};

async function registrarEstadoFrete(frete, estado, opcoes = {}) {
  if (!frete?.id || !ESTADOS_OPERACIONAIS.has(estado)) return null;
  const payload = {
    frete_id: frete.id,
    empresa_id: frete.empresa_id,
    motorista_id: frete.motorista_id,
    estado,
    detalhe: opcoes.detalhe || null,
    atualizado_em: new Date().toISOString(),
    ultima_localizacao_em: opcoes.ultimaLocalizacaoEm || null,
  };
  const { data, error } = await supabase
    .from('frete_localizacao_estado')
    .upsert(payload, { onConflict: 'frete_id' })
    .select('frete_id, motorista_id, estado, detalhe, atualizado_em, ultima_localizacao_em')
    .single();
  if (error) throw error;
  return data;
}

const gravarPontoNoFrete = async (frete, body) => {
  const receivedAt = new Date().toISOString();
  const payload = {
    empresa_id: frete.empresa_id,
    frete_id: frete.id,
    motorista_id: frete.motorista_id,
    latitude: body.latitude,
    longitude: body.longitude,
    accuracy_m: body.accuracy_m ?? null,
    bateria_pct: body.bateria_pct ?? null,
    carregando: typeof body.carregando === 'boolean' ? body.carregando : null,
    velocidade_kmh: body.velocidade_kmh ?? null,
    captured_at: body.captured_at,
    received_at: receivedAt,
    source: body.source || 'app_foreground_service',
  };

  const { data: ultimaAtual, error: ultimaError } = await selecionarUltima(frete.id);
  if (ultimaError) throw ultimaError;
  const avaliacao = avaliarPonto(ultimaAtual, payload);

  // Salto de GPS (teleporte): descarta o ponto e mantem a ultima posicao
  // confiavel na Torre. Nao grava na trilha para nao poluir o historico.
  if (avaliacao.tipo === 'salto') {
    return { ultima: ultimaAtual, deduplicado: false, salto_descartado: true, avaliacao };
  }

  const jaExiste = await dedupePonto({ freteId: frete.id, capturedAt: payload.captured_at });
  if (!jaExiste) {
    const { error: insertError } = await comFallbackTelemetria(payload, (p) => supabase
      .from('frete_localizacoes')
      .insert(p));
    if (insertError) throw insertError;
  }

  // Ponto offline antigo (sync ao reconectar): entra na trilha acima, mas
  // NUNCA regride a ultima posicao nem o estado da Torre.
  if (avaliacao.tipo === 'historico') {
    return { ultima: ultimaAtual, deduplicado: jaExiste, historico: true, avaliacao };
  }

  const { data: ultima, error: upsertError } = await comFallbackTelemetria(
    payload,
    (p, colunas) => supabase
      .from('frete_ultima_localizacao')
      .upsert(p, { onConflict: 'frete_id' })
      .select(colunas)
      .single(),
  );
  if (upsertError) throw upsertError;

  await registrarEstadoFrete(frete, 'atualizada', {
    ultimaLocalizacaoEm: payload.captured_at,
  });

  return { ultima, deduplicado: jaExiste, avaliacao };
};

exports.obterSessao = async (req, res) => {
  try {
    if (req.user.role !== 'motorista') {
      return res.status(403).json({ message: 'Sessao de localizacao disponivel somente para motorista autenticado.' });
    }

    const fretes = await buscarFretesParaTelemetria(req);
    const ids = fretes.map((f) => f.id);
    const [ultimas, estados] = await Promise.all([
      listarUltimasPorFrete(ids),
      listarEstadosPorFrete(ids),
    ]);

    return res.status(200).json({
      ativa: fretes.length > 0,
      total_fretes_em_andamento: fretes.length,
      fretes: fretes.map((frete) => ({
        frete_id: frete.id,
        status: frete.status,
        ultima: sanitizarLocalizacao(ultimas.get(frete.id)),
        estado: sanitizarEstado(estados.get(frete.id)),
      })),
    });
  } catch (error) {
    console.error('[freteLocalizacao:obterSessao] Falha ao consultar sessao', {
      user: req.user?.uid,
      status: error?.code || error?.message || 'erro',
    });
    return res.status(500).json({ message: 'Erro ao consultar sessao de localizacao.' });
  }
};

exports.registrarSessao = async (req, res) => {
  try {
    if (req.user.role !== 'motorista') {
      return res.status(403).json({ message: 'Apenas o motorista autenticado pode enviar localizacao da viagem.' });
    }

    // SEC-1 observabilidade (sem segredo): distingue telemetria por CREDENCIAL de
    // rastreamento (authKind=tracking) da telemetria por SESSÃO/access token
    // (authKind=session). Permite ver no E2E qual caminho o cliente usou SEM
    // alterar a compat do guard. Nunca loga token/refresh.
    console.info('[freteLocalizacao:telemetria]', JSON.stringify({
      authKind: req.authKind === 'tracking' ? 'tracking' : 'session',
      has_credential: Boolean(req.trackingCredentialId),
      uid8: String(req.user?.uid || '').slice(0, 8),
    }));

    const fretes = await buscarFretesParaTelemetria(req);
    if (!fretes.length) {
      return res.status(409).json({ error: 'tracking_trip_inactive', message: 'Compartilhamento pausado: nao ha viagem em andamento.' });
    }

    const resultados = [];
    for (const frete of fretes) {
      const resultado = await gravarPontoNoFrete(frete, req.body);
      resultados.push({
        frete_id: frete.id,
        ultima: sanitizarLocalizacao(resultado.ultima),
        deduplicado: resultado.deduplicado,
        salto_descartado: resultado.salto_descartado === true,
        historico: resultado.historico === true,
      });
    }

    return res.status(201).json({
      ok: true,
      fretes_atualizados: resultados.length,
      resultados,
    });
  } catch (error) {
    console.error('[freteLocalizacao:registrarSessao] Falha ao registrar localizacao', {
      user: req.user?.uid,
      status: error?.code || error?.message || 'erro',
    });
    return res.status(500).json({ message: 'Erro ao registrar localizacao da viagem.' });
  }
};

exports.registrarEstadoSessao = async (req, res) => {
  try {
    if (req.user.role !== 'motorista') {
      return res.status(403).json({ message: 'Apenas o motorista autenticado pode atualizar o estado da localizacao.' });
    }

    const estado = req.body.estado;
    if (!ESTADOS_OPERACIONAIS.has(estado) || estado === 'atualizada' || estado === 'rastreamento_encerrado') {
      return res.status(400).json({ message: 'Estado de localizacao invalido.' });
    }

    const fretes = await buscarFretesParaTelemetria(req);
    if (!fretes.length) {
      return res.status(200).json({ ok: true, fretes_atualizados: 0, ativa: false });
    }

    const estados = [];
    for (const frete of fretes) {
      const linha = await registrarEstadoFrete(frete, estado, {
        detalhe: req.body.detalhe || null,
      });
      estados.push(sanitizarEstado(linha));
    }

    return res.status(200).json({ ok: true, ativa: true, fretes_atualizados: estados.length, estados });
  } catch (error) {
    console.error('[freteLocalizacao:registrarEstadoSessao] Falha ao registrar estado', {
      user: req.user?.uid,
      estado: req.body?.estado,
      status: error?.code || error?.message || 'erro',
    });
    return res.status(500).json({ message: 'Erro ao atualizar estado da localizacao.' });
  }
};

exports.registrar = async (req, res) => {
  try {
    const frete = await buscarFreteComAcesso(req, res, { escrita: true });
    if (!frete) return null;

    if (req.user.role !== 'motorista' || frete.motorista_id !== req.user.uid) {
      return res.status(403).json({ message: 'Apenas o motorista vinculado pode enviar localizacao da viagem.' });
    }

    const status = String(frete.status || '').toLowerCase();
    if (!STATUS_ATIVOS.has(status)) {
      await removerUltimaSeEncerrado(frete);
      return res.status(409).json({ message: 'Compartilhamento pausado: viagem sem status ativo.' });
    }

    const resultado = await gravarPontoNoFrete(frete, req.body);
    return res.status(201).json({
      ok: true,
      ultima: sanitizarLocalizacao(resultado.ultima),
      deduplicado: resultado.deduplicado,
      salto_descartado: resultado.salto_descartado === true,
      historico: resultado.historico === true,
    });
  } catch (error) {
    console.error('[freteLocalizacao:registrar] Falha ao registrar localizacao', {
      frete_id: req.params.id,
      user: req.user?.uid,
      status: error?.code || error?.message || 'erro',
    });
    return res.status(500).json({ message: 'Erro ao registrar localizacao da viagem.' });
  }
};

exports.obter = async (req, res) => {
  try {
    const frete = await buscarFreteComAcesso(req, res);
    if (!frete) return null;

    const status = String(frete.status || '').toLowerCase();
    if (STATUS_ENCERRADOS.has(status)) {
      await removerUltimaSeEncerrado(frete);
      const { data: historico, error: histError } = await supabase
        .from('frete_localizacoes')
        .select(COLUNAS_ULTIMA)
        .eq('frete_id', frete.id)
        .order('captured_at', { ascending: false })
        .limit(MAX_HISTORICO);
      let historicoFinal = historico;
      if (histError && erroColunaAusente(histError)) {
        const retry = await supabase
          .from('frete_localizacoes')
          .select(COLUNAS_ULTIMA_BASE)
          .eq('frete_id', frete.id)
          .order('captured_at', { ascending: false })
          .limit(MAX_HISTORICO);
        if (retry.error) throw retry.error;
        historicoFinal = retry.data;
      } else if (histError) throw histError;
      return res.status(200).json({
        ativa: false,
        ultima: null,
        estado: { estado: 'rastreamento_encerrado', rotulo: 'Rastreamento encerrado' },
        historico: (historicoFinal || []).map(sanitizarLocalizacao),
      });
    }

    const [{ data: ultima, error: ultimaError }, { data: estado, error: estadoError }] = await Promise.all([
      selecionarUltima(frete.id),
      supabase
        .from('frete_localizacao_estado')
        .select('frete_id, motorista_id, estado, detalhe, atualizado_em, ultima_localizacao_em')
        .eq('frete_id', frete.id)
        .maybeSingle(),
    ]);
    if (ultimaError) throw ultimaError;
    if (estadoError) throw estadoError;
    const localizacao = montarLocalizacao({ frete, loc: ultima, estado });
    const estadoCalculado = localizacao.estado
      ? {
          ...sanitizarEstado(estado),
          estado: localizacao.estado,
          detalhe: localizacao.rotulo,
          atualizado_em: localizacao.atualizado_em,
          ultima_localizacao_em: localizacao.ultima_enviada_em,
        }
      : sanitizarEstado(estado);

    return res.status(200).json({
      ativa: localizacao.ativa,
      ultima: sanitizarLocalizacao(ultima),
      estado: estadoCalculado,
      localizacao,
      historico: [],
    });
  } catch (error) {
    console.error('[freteLocalizacao:obter] Falha ao consultar localizacao', {
      frete_id: req.params.id,
      user: req.user?.uid,
      status: error?.code || error?.message || 'erro',
    });
    return res.status(500).json({ message: 'Erro ao consultar localizacao da viagem.' });
  }
};

exports.limparVencidas = async (_req, res) => {
  try {
    const { data, error } = await supabase.rpc('purge_frete_localizacoes_vencidas');
    if (error) throw error;
    return res.status(200).json({ removidas: data || 0 });
  } catch (error) {
    console.error('[freteLocalizacao:limparVencidas] Falha na retencao', error?.message || error);
    return res.status(500).json({ message: 'Erro ao limpar historico vencido.' });
  }
};

// Reuso pela emissão da credencial de rastreamento (mesma regra de viagem apta).
exports.listarFretesAtivosDoMotorista = listarFretesAtivosDoMotorista;
