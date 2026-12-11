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

// Deriva as pendências da Frota do mesmo overview que alimenta a página,
// já com prioridade e SLA padrão por tipo. Pura e testável.
function deriveFleetPendencias(overview, now = new Date()) {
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
      plusDays(parseDate(asset.created_at) || now, 7)));
  compositions.filter((c) => c.status === 'active' && !composicoesComMotorista.has(c.id))
    .forEach((composition) => push('compositions_without_driver', composition.id, composition.code,
      'Composição sem motorista ativo', 'media',
      plusDays(parseDate(composition.created_at) || now, 7)));
  maintenance.filter((m) => m.status === 'open')
    .forEach((m) => push('maintenance_open', m.id,
      `Manutenção aberta${m.work_order ? ` · OS ${m.work_order}` : ''}`,
      `${assetLabel(assetById.get(m.asset_id))}${m.supplier ? ` · ${m.supplier}` : ''}`, 'alta',
      plusDays(parseDate(m.created_at) || now, 3)));
  maintenance.filter((m) => m.status === 'scheduled')
    .forEach((m) => push('maintenance_scheduled', m.id,
      `Manutenção agendada${m.work_order ? ` · OS ${m.work_order}` : ''}`,
      assetLabel(assetById.get(m.asset_id)), 'baixa',
      parseDate(m.scheduled_at) || plusDays(now, 7)));
  documents.forEach((doc) => {
    const expires = parseDate(doc.expires_at);
    if (!expires) return;
    const diff = expires.getTime() - now.getTime();
    if (diff < 0) {
      push('documents_expired', doc.id, doc.nome_documento || doc.document_type,
        `${assetLabel(assetById.get(doc.asset_id))} · documento vencido`, 'alta', expires);
    } else if (diff <= 30 * DAY_MS) {
      push('documents_expiring', doc.id, doc.nome_documento || doc.document_type,
        `${assetLabel(assetById.get(doc.asset_id))} · documento vencendo`, diff <= 7 * DAY_MS ? 'media' : 'baixa', expires);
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
  || /pending_task_(states|events)/.test(String(error.message || '')) && /not exist|schema cache|Could not find/.test(String(error.message || ''))
);

async function listPendencias(supabase, { empresaId, operationalScope = null, now = new Date() }) {
  const overview = await fleet.getOverview(supabase, { empresaId, query: {}, operationalScope });
  const derived = deriveFleetPendencias(overview, now);
  let states = [];
  let stateAvailable = true;
  const { data, error } = await supabase.from('pending_task_states')
    .select('*').eq('empresa_id', empresaId);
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
  deriveFleetPendencias,
  mergeState,
  buildStatePatch,
  listPendencias,
  updatePendencia,
};
