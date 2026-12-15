'use strict';

// Central de Pendências: agrega pendências derivadas dos domínios (hoje a
// Frota; outros módulos entram registrando um derivador com a mesma forma)
// e cruza com o estado de gestão persistido (responsável, SLA, agendamento,
// adiamento com motivo) em pending_task_states + auditoria em
// pending_task_events (migration 090). Resolver continua sendo a ação do
// domínio de origem: quando a causa some, a pendência derivada some junto.

const fleet = require('../fleet/fleetService');

const DAY_MS = 1000 * 60 * 60 * 24;

class PendenciaError extends Error {
  constructor(status, message, code = 'pendencia_error') {
    super(message);
    this.name = 'PendenciaError';
    this.status = status;
    this.code = code;
  }
}

const assetLabel = (asset) => (asset ? [asset.plate, asset.internal_identifier].filter(Boolean).join(' - ') || asset.id : '-');
const plusDays = (date, days) => new Date(date.getTime() + days * DAY_MS);
const parseDate = (value) => {
  if (!value) return null;
  const date = new Date(String(value).length <= 10 ? `${value}T00:00:00` : value);
  return Number.isNaN(date.getTime()) ? null : date;
};

// SLA configurável por empresa (migration 091). Os padrões reproduzem
// exatamente o comportamento anterior à configuração: sem linha salva (ou
// antes da migration) a Central deriva os mesmos prazos de sempre.
const DEFAULT_SLA_RULES = Object.freeze({
  assets_without_assignment: Object.freeze({ sla_days: 7 }),
  compositions_without_driver: Object.freeze({ sla_days: 7 }),
  maintenance_open: Object.freeze({ sla_days: 3 }),
  maintenance_scheduled: Object.freeze({ sla_offset_days: 0, fallback_days: 7 }),
  documents_expired: Object.freeze({ grace_days: 0 }),
  documents_expiring: Object.freeze({ window_days: 30, priority_days: 7, sla_days_before_expiry: 0 }),
});

// Faixas aceitas por campo (dias inteiros). Fora da faixa = erro claro,
// nunca clamp silencioso: prazo errado em silêncio vira SLA mentiroso.
const SLA_FIELD_RANGES = Object.freeze({
  assets_without_assignment: { sla_days: [0, 365] },
  compositions_without_driver: { sla_days: [0, 365] },
  maintenance_open: { sla_days: [0, 365] },
  maintenance_scheduled: { sla_offset_days: [-30, 365], fallback_days: [0, 365] },
  documents_expired: { grace_days: [0, 365] },
  documents_expiring: { window_days: [1, 365], priority_days: [0, 365], sla_days_before_expiry: [0, 365] },
});

const cloneRules = (rules) => Object.fromEntries(
  Object.entries(rules).map(([code, fields]) => [code, { ...fields }]),
);

// Mescla a entrada sobre os padrões e valida. Tipo/campo desconhecido e
// valor não inteiro ou fora da faixa são rejeitados (422), para erro de
// digitação nunca virar configuração silenciosamente ignorada.
function normalizeSlaRules(input) {
  if (input == null) return cloneRules(DEFAULT_SLA_RULES);
  if (typeof input !== 'object' || Array.isArray(input)) {
    throw new PendenciaError(422, 'Configuração de SLA inválida.', 'invalid_sla_rules');
  }
  const rules = cloneRules(DEFAULT_SLA_RULES);
  for (const [code, fields] of Object.entries(input)) {
    const ranges = SLA_FIELD_RANGES[code];
    if (!ranges) throw new PendenciaError(422, `Tipo de pendência desconhecido na configuração de SLA: ${code}.`, 'invalid_sla_rules');
    if (!fields || typeof fields !== 'object' || Array.isArray(fields)) {
      throw new PendenciaError(422, `Configuração de SLA inválida para ${code}.`, 'invalid_sla_rules');
    }
    for (const [field, value] of Object.entries(fields)) {
      const range = ranges[field];
      if (!range) throw new PendenciaError(422, `Campo de SLA desconhecido: ${code}.${field}.`, 'invalid_sla_rules');
      if (!Number.isInteger(value) || value < range[0] || value > range[1]) {
        throw new PendenciaError(422, `Valor de SLA inválido para ${code}.${field}: informe um número inteiro de dias entre ${range[0]} e ${range[1]}.`, 'invalid_sla_rules');
      }
      rules[code][field] = value;
    }
  }
  const expiring = rules.documents_expiring;
  if (expiring.priority_days > expiring.window_days) {
    throw new PendenciaError(422, 'A janela de prioridade do documento vencendo não pode ser maior que a janela de aviso.', 'invalid_sla_rules');
  }
  if (expiring.sla_days_before_expiry > expiring.window_days) {
    throw new PendenciaError(422, 'O SLA do documento vencendo não pode vencer antes de a pendência aparecer (janela de aviso).', 'invalid_sla_rules');
  }
  return rules;
}

// Deriva as pendências da Frota do mesmo overview que alimenta a página,
// já com prioridade e SLA padrão por tipo. Pura e testável.
function deriveFleetPendencias(overview, now = new Date(), slaRulesInput = null) {
  const rules = normalizeSlaRules(slaRulesInput);
  const items = [];
  const assets = overview.assets || [];
  const compositions = overview.compositions || [];
  const maintenance = overview.maintenance || [];
  const documents = overview.documents || [];
  const assignments = overview.driver_assignments || [];
  const assetById = new Map(assets.map((a) => [a.id, a]));
  const emComposicao = new Set(compositions.flatMap((c) => (c.vehicle_composition_members || []).filter((m) => !m.valid_until).map((m) => m.asset_id)));
  const ativosComMotorista = new Set(assignments.filter((a) => a.asset_id).map((a) => a.asset_id));
  const composicoesComMotorista = new Set(assignments.filter((a) => a.composition_id).map((a) => a.composition_id));

  const push = (code, entityId, titulo, detalhe, prioridade, slaDue) => items.push({
    key: `fleet:${code}:${entityId}`,
    source: 'fleet',
    code,
    entity_id: String(entityId),
    titulo,
    detalhe,
    prioridade,
    sla_due_at: slaDue ? slaDue.toISOString() : null,
  });

  assets.filter((a) => a.status === 'active' && !emComposicao.has(a.id) && !ativosComMotorista.has(a.id))
    .forEach((asset) => push('assets_without_assignment', asset.id, assetLabel(asset),
      'Ativo sem composição ou motorista', 'media',
      plusDays(parseDate(asset.created_at) || now, rules.assets_without_assignment.sla_days)));
  compositions.filter((c) => c.status === 'active' && !composicoesComMotorista.has(c.id))
    .forEach((composition) => push('compositions_without_driver', composition.id, composition.code,
      'Composição sem motorista ativo', 'media',
      plusDays(parseDate(composition.created_at) || now, rules.compositions_without_driver.sla_days)));
  maintenance.filter((m) => m.status === 'open')
    .forEach((m) => push('maintenance_open', m.id,
      `Manutenção aberta${m.work_order ? ` · OS ${m.work_order}` : ''}`,
      `${assetLabel(assetById.get(m.asset_id))}${m.supplier ? ` · ${m.supplier}` : ''}`, 'alta',
      plusDays(parseDate(m.created_at) || now, rules.maintenance_open.sla_days)));
  maintenance.filter((m) => m.status === 'scheduled')
    .forEach((m) => push('maintenance_scheduled', m.id,
      `Manutenção agendada${m.work_order ? ` · OS ${m.work_order}` : ''}`,
      assetLabel(assetById.get(m.asset_id)), 'baixa',
      (parseDate(m.scheduled_at) ? plusDays(parseDate(m.scheduled_at), rules.maintenance_scheduled.sla_offset_days) : plusDays(now, rules.maintenance_scheduled.fallback_days))));
  documents.forEach((doc) => {
    const expires = parseDate(doc.expires_at);
    if (!expires) return;
    const diff = expires.getTime() - now.getTime();
    if (diff < 0) {
      push('documents_expired', doc.id, doc.nome_documento || doc.document_type,
        `${assetLabel(assetById.get(doc.asset_id))} · documento vencido`, 'alta', plusDays(expires, rules.documents_expired.grace_days));
    } else if (diff <= rules.documents_expiring.window_days * DAY_MS) {
      push('documents_expiring', doc.id, doc.nome_documento || doc.document_type,
        `${assetLabel(assetById.get(doc.asset_id))} · documento vencendo`, diff <= rules.documents_expiring.priority_days * DAY_MS ? 'media' : 'baixa',
        plusDays(expires, -rules.documents_expiring.sla_days_before_expiry));
    }
  });
  return items;
}

function mergeState(items, states, now = new Date()) {
  const byKey = new Map((states || []).map((s) => [s.task_key, s]));
  return items.map((item) => {
    const state = byKey.get(item.key) || {};
    const snoozedUntil = parseDate(state.snoozed_until);
    const scheduledFor = parseDate(state.scheduled_for);
    const slaDue = parseDate(state.sla_due_at) || parseDate(item.sla_due_at);
    const status = snoozedUntil && snoozedUntil > now ? 'adiada'
      : scheduledFor && scheduledFor > now ? 'agendada' : 'aberta';
    return {
      ...item,
      status,
      sla_due_at: slaDue ? slaDue.toISOString() : null,
      sla_vencido: Boolean(slaDue && slaDue < now && status === 'aberta'),
      responsible_user_id: state.responsible_user_id || null,
      responsible_name: state.responsible_name || null,
      scheduled_for: state.scheduled_for || null,
      snoozed_until: state.snoozed_until || null,
      snooze_reason: state.snooze_reason || null,
    };
  }).sort((a, b) => {
    const rank = { alta: 0, media: 1, baixa: 2 };
    if (rank[a.prioridade] !== rank[b.prioridade]) return rank[a.prioridade] - rank[b.prioridade];
    return String(a.sla_due_at || '9999').localeCompare(String(b.sla_due_at || '9999'));
  });
}

const isMissingTable = (error) => Boolean(error) && (
  error.code === '42P01' || error.code === 'PGRST205'
  || /pending_task_(states|events|sla_settings|sla_setting_events)/.test(String(error.message || '')) && /not exist|schema cache|Could not find/.test(String(error.message || ''))
);

// Configuração de SLA da empresa. Sem linha salva valem os padrões; antes
// da migration 091 a leitura também devolve os padrões (available=false) e
// só a escrita fica bloqueada com erro claro, sem derrubar a Central.
async function getSlaSettings(supabase, { empresaId }) {
  const { data, error } = await supabase.from('pending_task_sla_settings')
    .select('rules, updated_at, updated_by').eq('empresa_id', empresaId).maybeSingle();
  if (error) {
    if (!isMissingTable(error)) throw error;
    return {
      rules: cloneRules(DEFAULT_SLA_RULES),
      defaults: cloneRules(DEFAULT_SLA_RULES),
      configured: false,
      available: false,
      updated_at: null,
      updated_by: null,
    };
  }
  return {
    rules: normalizeSlaRules(data?.rules || null),
    defaults: cloneRules(DEFAULT_SLA_RULES),
    configured: Boolean(data),
    available: true,
    updated_at: data?.updated_at || null,
    updated_by: data?.updated_by || null,
  };
}

async function updateSlaSettings(supabase, { empresaId, user, body }) {
  const actorId = user?.uid || user?.id || null;
  const rules = normalizeSlaRules(body?.rules ?? body);
  const current = await getSlaSettings(supabase, { empresaId });
  if (!current.available) {
    throw new PendenciaError(503, 'Configuração de SLA aguardando a migration 091 em produção.', 'pendencias_sla_migration_pending');
  }
  const now = new Date().toISOString();
  const { data, error } = await supabase.from('pending_task_sla_settings')
    .upsert({
      empresa_id: empresaId,
      rules,
      created_by: actorId,
      updated_by: actorId,
      updated_at: now,
    }, { onConflict: 'empresa_id' }).select('*').single();
  if (error) {
    if (isMissingTable(error)) {
      throw new PendenciaError(503, 'Configuração de SLA aguardando a migration 091 em produção.', 'pendencias_sla_migration_pending');
    }
    throw error;
  }
  // Auditoria com antes/depois: quem mudou o prazo da empresa e para quê.
  const { error: eventError } = await supabase.from('pending_task_sla_setting_events').insert({
    empresa_id: empresaId,
    previous_rules: current.rules,
    new_rules: rules,
    actor_id: actorId,
  });
  if (eventError && !isMissingTable(eventError)) throw eventError;
  return {
    rules: normalizeSlaRules(data?.rules || rules),
    defaults: cloneRules(DEFAULT_SLA_RULES),
    configured: true,
    available: true,
    updated_at: data?.updated_at || now,
    updated_by: data?.updated_by || actorId,
  };
}

async function listPendencias(supabase, { empresaId, operationalScope = null, now = new Date() }) {
  // Fonte da frota, SLA e estados são independentes: em paralelo, sem o
  // overview inteiro (pneus/fretes/odômetros) no caminho da Central.
  const [overview, slaSettings, statesRes] = await Promise.all([
    fleet.getPendenciasSource(supabase, { empresaId, operationalScope }),
    getSlaSettings(supabase, { empresaId }),
    supabase.from('pending_task_states')
      .select('task_key, responsible_user_id, scheduled_for, snoozed_until, snooze_reason, sla_due_at')
      .eq('empresa_id', empresaId),
  ]);
  const derived = deriveFleetPendencias(overview, now, slaSettings.rules);
  let states = [];
  let stateAvailable = true;
  const { data, error } = statesRes;
  if (error) {
    // Antes da migration 090 a central ainda lista as pendências derivadas;
    // só assumir/adiar/agendar exige a tabela (erro claro na escrita).
    if (!isMissingTable(error)) throw error;
    stateAvailable = false;
  } else {
    states = data || [];
    const ids = [...new Set(states.map((s) => s.responsible_user_id).filter(Boolean))];
    if (ids.length) {
      const { data: users } = await supabase.from('usuarios').select('id, nome').in('id', ids);
      const names = new Map((users || []).map((u) => [u.id, u.nome]));
      states = states.map((s) => ({ ...s, responsible_name: names.get(s.responsible_user_id) || null }));
    }
  }
  const items = mergeState(derived, states, now);
  return {
    generated_at: now.toISOString(),
    state_available: stateAvailable,
    sla_settings: slaSettings,
    summary: {
      total: items.length,
      abertas: items.filter((i) => i.status === 'aberta').length,
      agendadas: items.filter((i) => i.status === 'agendada').length,
      adiadas: items.filter((i) => i.status === 'adiada').length,
      sla_vencido: items.filter((i) => i.sla_vencido).length,
    },
    items,
  };
}

const ACTIONS = {
  assume: 'assumed',
  unassign: 'unassigned',
  schedule: 'scheduled',
  snooze: 'snoozed',
  resume: 'resumed',
  sla: 'sla_changed',
};

function buildStatePatch(body, actorId, now = new Date()) {
  const action = String(body?.action || '').trim();
  if (!ACTIONS[action]) throw new PendenciaError(422, 'Ação de pendência inválida.', 'invalid_action');
  const patch = { updated_by: actorId || null, updated_at: now.toISOString() };
  let reason = null;
  if (action === 'assume') patch.responsible_user_id = actorId;
  if (action === 'unassign') patch.responsible_user_id = null;
  if (action === 'schedule') {
    const when = parseDate(body.scheduled_for);
    if (!when) throw new PendenciaError(422, 'Informe a data e a hora para agendar a resolução.', 'missing_schedule');
    patch.scheduled_for = when.toISOString();
    patch.snoozed_until = null;
    patch.snooze_reason = null;
  }
  if (action === 'snooze') {
    const until = parseDate(body.snoozed_until);
    reason = String(body.reason || '').trim() || null;
    if (!until) throw new PendenciaError(422, 'Informe até quando a pendência fica adiada.', 'missing_snooze_until');
    if (!reason) throw new PendenciaError(422, 'Informe o motivo do adiamento.', 'missing_snooze_reason');
    patch.snoozed_until = until.toISOString();
    patch.snooze_reason = reason;
  }
  if (action === 'resume') {
    patch.snoozed_until = null;
    patch.snooze_reason = null;
    patch.scheduled_for = null;
  }
  if (action === 'sla') {
    const due = parseDate(body.sla_due_at);
    if (!due) throw new PendenciaError(422, 'Informe o novo prazo (SLA).', 'missing_sla');
    patch.sla_due_at = due.toISOString();
  }
  return { action, eventAction: ACTIONS[action], patch, reason };
}

async function updatePendencia(supabase, { empresaId, user, key, body, operationalScope = null }) {
  const actorId = user?.uid || user?.id || null;
  const { action, eventAction, patch, reason } = buildStatePatch(body, actorId);
  if (action === 'assume' && !actorId) throw new PendenciaError(422, 'Usuário responsável não identificado.', 'missing_actor');
  // A pendência precisa existir de verdade (derivada agora), senão o estado
  // viraria órfão apontando para algo já resolvido/inexistente.
  const { items } = await listPendencias(supabase, { empresaId, operationalScope });
  const item = items.find((i) => i.key === key);
  if (!item) throw new PendenciaError(404, 'Pendência não encontrada ou já resolvida.', 'pendencia_not_found');
  const row = {
    empresa_id: empresaId,
    task_key: item.key,
    source: item.source,
    code: item.code,
    entity_id: item.entity_id,
    created_by: actorId,
    ...patch,
  };
  const { data, error } = await supabase.from('pending_task_states')
    .upsert(row, { onConflict: 'empresa_id,task_key' }).select('*').single();
  if (error) {
    if (isMissingTable(error)) {
      throw new PendenciaError(503, 'Central de Pendências aguardando a migration 090 em produção.', 'pendencias_migration_pending');
    }
    throw error;
  }
  const { error: eventError } = await supabase.from('pending_task_events').insert({
    empresa_id: empresaId,
    task_key: item.key,
    action: eventAction,
    reason,
    payload: patch,
    actor_id: actorId,
  });
  if (eventError && !isMissingTable(eventError)) throw eventError;
  return { ...item, ...data, key: item.key, titulo: item.titulo, detalhe: item.detalhe, prioridade: item.prioridade };
}

module.exports = {
  PendenciaError,
  DEFAULT_SLA_RULES,
  normalizeSlaRules,
  deriveFleetPendencias,
  mergeState,
  buildStatePatch,
  getSlaSettings,
  updateSlaSettings,
  listPendencias,
  updatePendencia,
};
