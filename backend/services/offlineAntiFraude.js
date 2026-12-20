'use strict';
/**
 * Offline anti-fraude (2026-12-20): registros criados sem rede no app chegam
 * assinados pelo aparelho (HMAC + cadeia de hashes + sequência) com horário e
 * localização. O servidor NÃO trata o registro como verdade absoluta:
 * confere duplicidade (client_request_id), ordem (sequência por aparelho),
 * horário (futuro/anterior ao frete), distância-tempo (velocidade impossível)
 * e KM (divergência da distância estimada). Divergência não apaga nada:
 * fica registrada para auditoria, o frete nasce "pendente de validação" e o
 * gestor é alertado. Sem a migration 136 aplicada, degrada para validação
 * em memória da requisição (nunca quebra o fluxo principal).
 */
const crypto = require('crypto');

function numero(v) { const n = Number(v); return Number.isFinite(n) ? n : null; }

function haversineKm(a, b) {
  if (!a || !b) return null;
  const R = 6371; const rad = (d) => d * Math.PI / 180;
  const dLat = rad(b.lat - a.lat); const dLng = rad(b.lng - a.lng);
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}

/** Extrai metadados offline do corpo (JSON ou multipart fields). */
function extrairOffline(body = {}) {
  if (!body || body.offline !== true && body.offline !== 'true' && body.offline !== 1) return null;
  return {
    client_request_id: String(body.client_request_id || body.offline_id || '').slice(0, 80) || null,
    device_id: String(body.offline_device_id || '').slice(0, 120) || null,
    sequencia: numero(body.offline_sequencia),
    registrado_em: body.offline_registrado_em || body.registrado_em || null,
    latitude: numero(body.offline_latitude ?? body.latitude),
    longitude: numero(body.offline_longitude ?? body.longitude),
    hash: String(body.offline_hash || '').slice(0, 128) || null,
    hash_anterior: String(body.offline_hash_anterior || '').slice(0, 128) || null,
    assinatura: String(body.offline_assinatura || '').slice(0, 128) || null,
    arquivo_hash: String(body.offline_arquivo_hash || '').slice(0, 128) || null,
  };
}

/**
 * Validação pura/testável. Retorna lista de divergências (vazia = limpo).
 * ctx: { agora, freteCriadoEm, kmInicial, kmFinal, distanciaEstimadaKm,
 *        ultimaPosicao:{lat,lng,em}, ultimaSequencia, duplicado }
 */
function validarRegistroOffline(offline, ctx = {}) {
  const divergencias = [];
  if (!offline) return divergencias;
  if (!offline.client_request_id) divergencias.push('sem_idempotencia');
  if (!offline.device_id) divergencias.push('sem_aparelho');
  if (!offline.hash || !offline.assinatura) divergencias.push('sem_assinatura_aparelho');
  if (ctx.duplicado) divergencias.push('duplicado');
  if (offline.sequencia != null && ctx.ultimaSequencia != null && offline.sequencia <= ctx.ultimaSequencia) {
    divergencias.push('sequencia_fora_de_ordem');
  }
  const registrado = offline.registrado_em ? new Date(offline.registrado_em).getTime() : null;
  const agora = ctx.agora ? new Date(ctx.agora).getTime() : Date.now();
  if (!registrado || Number.isNaN(registrado)) divergencias.push('sem_horario_registro');
  else {
    if (registrado > agora + 5 * 60 * 1000) divergencias.push('horario_no_futuro');
    if (ctx.freteCriadoEm && registrado < new Date(ctx.freteCriadoEm).getTime() - 60 * 1000) {
      divergencias.push('registro_anterior_ao_frete');
    }
    if (agora - registrado > 30 * 24 * 3600 * 1000) divergencias.push('registro_muito_antigo');
  }
  const pos = offline.latitude != null && offline.longitude != null
    ? { lat: offline.latitude, lng: offline.longitude } : null;
  if (!pos) divergencias.push('sem_localizacao');
  else if (ctx.ultimaPosicao && registrado) {
    const dist = haversineKm(ctx.ultimaPosicao, pos);
    const horas = Math.abs(registrado - new Date(ctx.ultimaPosicao.em).getTime()) / 3600000;
    if (dist != null && horas > 0 && dist / horas > 160) divergencias.push('velocidade_impossivel');
  }
  const kmIni = numero(ctx.kmInicial); const kmFim = numero(ctx.kmFinal);
  if (kmIni != null && kmFim != null) {
    if (kmFim <= kmIni) divergencias.push('km_final_menor_que_inicial');
    else if (ctx.distanciaEstimadaKm) {
      const percorrido = kmFim - kmIni;
      const est = Number(ctx.distanciaEstimadaKm);
      if (est > 0 && Math.abs(percorrido - est) / est > 0.35) divergencias.push('km_diverge_da_rota');
    }
  }
  return divergencias;
}

function hashPayload(payload) {
  return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

/**
 * Registra auditoria + alerta gestor quando há divergência. Best-effort:
 * migration 136 ausente ou erro de rede nunca derruba a operação principal.
 */
async function registrarAuditoriaOffline(supabase, { offline, tipo, frete, divergencias, actorId }) {
  if (!offline) return { pendente_validacao: false, divergencias: [] };
  const pendente = divergencias.length > 0;
  try {
    const { error } = await supabase.from('offline_sync_registros').insert({
      client_request_id: offline.client_request_id,
      empresa_id: frete?.empresa_id || null,
      frete_id: frete?.id || null,
      motorista_id: frete?.motorista_id || actorId || null,
      device_id: offline.device_id,
      tipo,
      sequencia: offline.sequencia,
      registrado_em: offline.registrado_em,
      latitude: offline.latitude,
      longitude: offline.longitude,
      hash: offline.hash,
      hash_anterior: offline.hash_anterior,
      arquivo_hash: offline.arquivo_hash,
      divergencias,
      pendente_validacao: pendente,
    });
    if (error && error.code !== '23505') throw error;
  } catch (_) { /* migration 136 pendente: segue sem travar */ }
  if (pendente && frete?.empresa_id) {
    try {
      const notificacaoService = require('./notificacaoService');
      await notificacaoService.criarParaEmpresa(frete.empresa_id, {
        tipo: 'frete_finalizado',
        titulo: 'Registro offline pendente de validação',
        mensagem: `Um registro offline (${tipo}) chegou com divergência (${divergencias.join(', ')}). Confira antes de validar.`,
        entidade_tipo: 'frete',
        entidade_id: frete.id,
        dedupe_key: `offline_divergencia:${offline.client_request_id || frete.id}`,
        metadata: { offline: true, divergencias, link: '/gerenciamento-fretes' },
      }, { permissao: 'freight.view', excluir_usuario_id: actorId, unidade_operacional_id: frete.unidade_operacional_id || null });
    } catch (_) {}
  }
  return { pendente_validacao: pendente, divergencias };
}

/** Consulta duplicidade/última sequência (tolerante à migration ausente). */
async function contextoServidor(supabase, offline) {
  const ctx = { duplicado: false, ultimaSequencia: null };
  if (!offline?.client_request_id) return ctx;
  try {
    const { data } = await supabase.from('offline_sync_registros')
      .select('client_request_id, sequencia, device_id')
      .eq('client_request_id', offline.client_request_id).maybeSingle();
    ctx.duplicado = !!data;
    if (offline.device_id) {
      const { data: ult } = await supabase.from('offline_sync_registros')
        .select('sequencia').eq('device_id', offline.device_id)
        .order('sequencia', { ascending: false }).limit(1).maybeSingle();
      ctx.ultimaSequencia = ult?.sequencia ?? null;
    }
  } catch (_) {}
  return ctx;
}

module.exports = { extrairOffline, validarRegistroOffline, registrarAuditoriaOffline, contextoServidor, haversineKm, hashPayload };
