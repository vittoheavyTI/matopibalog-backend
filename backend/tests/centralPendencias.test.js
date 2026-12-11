'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  deriveFleetPendencias, mergeState, buildStatePatch, PendenciaError,
  DEFAULT_SLA_RULES, normalizeSlaRules, getSlaSettings, updateSlaSettings,
} = require('../services/pendencias/pendenciasService');

const overview = {
  assets: [{ id: 'a1', plate: 'ABC1D23', internal_identifier: 'CAV-01', status: 'active', created_at: '2026-12-01T10:00:00Z' }],
  compositions: [{ id: 'c1', code: 'COMP-01', status: 'active', created_at: '2026-12-01T10:00:00Z', vehicle_composition_members: [] }],
  maintenance: [
    { id: 'm1', asset_id: 'a1', status: 'open', work_order: 'OS-1', created_at: '2026-12-10T10:00:00Z' },
    { id: 'm2', asset_id: 'a1', status: 'scheduled', work_order: 'OS-2', scheduled_at: '2026-12-20T10:00:00Z' },
  ],
  documents: [
    { id: 'd1', asset_id: 'a1', document_type: 'CRLV', expires_at: '2026-12-01' },
    { id: 'd2', asset_id: 'a1', document_type: 'SEGURO', expires_at: '2026-12-25' },
  ],
  driver_assignments: [],
};

test('central deriva pendências da frota com prioridade e SLA', () => {
  const items = deriveFleetPendencias(overview, new Date('2026-12-11T12:00:00Z'));
  assert.equal(items.length, 6);
  const vencido = items.find((i) => i.code === 'documents_expired');
  assert.equal(vencido.prioridade, 'alta');
  assert.equal(vencido.key, 'fleet:documents_expired:d1');
  const agendada = items.find((i) => i.code === 'maintenance_scheduled');
  assert.equal(agendada.sla_due_at, '2026-12-20T10:00:00.000Z');
});

test('merge aplica responsável, adiamento e SLA vencido', () => {
  const now = new Date('2026-12-11T12:00:00Z');
  const items = mergeState(deriveFleetPendencias(overview, now), [{
    task_key: 'fleet:documents_expired:d1',
    responsible_user_id: 'u1',
    responsible_name: 'Operadora Ana',
    snoozed_until: '2026-12-12T12:00:00Z',
    snooze_reason: 'Aguardando despachante',
  }], now);
  const vencido = items.find((i) => i.code === 'documents_expired');
  assert.equal(vencido.status, 'adiada');
  assert.equal(vencido.responsible_name, 'Operadora Ana');
  assert.equal(vencido.sla_vencido, false);
  const aberta = items.find((i) => i.code === 'maintenance_open');
  assert.equal(aberta.status, 'aberta');
});

test('adiar exige motivo e agendar exige data', () => {
  assert.throws(
    () => buildStatePatch({ action: 'snooze', snoozed_until: '2026-12-12T10:00' }, 'u1'),
    (error) => error instanceof PendenciaError && error.code === 'missing_snooze_reason',
  );
  assert.throws(
    () => buildStatePatch({ action: 'schedule' }, 'u1'),
    (error) => error instanceof PendenciaError && error.code === 'missing_schedule',
  );
  const { patch, eventAction } = buildStatePatch(
    { action: 'snooze', snoozed_until: '2026-12-12T10:00', reason: 'Oficina sem retorno' }, 'u1',
  );
  assert.equal(eventAction, 'snoozed');
  assert.equal(patch.snooze_reason, 'Oficina sem retorno');
});

test('migration 090 é aditiva, tenant-scoped e com auditoria', () => {
  const sql = fs.readFileSync(path.join(__dirname, '..', 'migrations', '090_central_pendencias.sql'), 'utf8');
  assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.pending_task_states/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.pending_task_events/);
  assert.match(sql, /ENABLE ROW LEVEL SECURITY/);
  assert.doesNotMatch(sql, /DROP TABLE|DELETE FROM/i);
});

test('SLA padrão reproduz os prazos anteriores à configuração', () => {
  const items = deriveFleetPendencias(overview, new Date('2026-12-11T12:00:00Z'));
  const byCode = Object.fromEntries(items.map((i) => [i.code, i]));
  assert.equal(byCode.assets_without_assignment.sla_due_at, '2026-12-08T10:00:00.000Z');
  assert.equal(byCode.compositions_without_driver.sla_due_at, '2026-12-08T10:00:00.000Z');
  assert.equal(byCode.maintenance_open.sla_due_at, '2026-12-13T10:00:00.000Z');
  assert.equal(byCode.maintenance_scheduled.sla_due_at, '2026-12-20T10:00:00.000Z');
  assert.equal(byCode.documents_expired.sla_due_at, '2026-12-01T00:00:00.000Z');
  assert.equal(byCode.documents_expiring.sla_due_at, '2026-12-25T00:00:00.000Z');
  assert.deepEqual(normalizeSlaRules(null), JSON.parse(JSON.stringify(DEFAULT_SLA_RULES)));
});

test('SLA configurado por empresa muda prazos e janela de aviso', () => {
  const rules = {
    maintenance_open: { sla_days: 5 },
    maintenance_scheduled: { sla_offset_days: -2 },
    documents_expired: { grace_days: 10 },
    documents_expiring: { window_days: 10, priority_days: 3, sla_days_before_expiry: 2 },
  };
  const items = deriveFleetPendencias(overview, new Date('2026-12-11T12:00:00Z'), rules);
  const byCode = Object.fromEntries(items.map((i) => [i.code, i]));
  assert.equal(byCode.maintenance_open.sla_due_at, '2026-12-15T10:00:00.000Z');
  assert.equal(byCode.maintenance_scheduled.sla_due_at, '2026-12-18T10:00:00.000Z');
  assert.equal(byCode.documents_expired.sla_due_at, '2026-12-11T00:00:00.000Z');
  // Vence em 14 dias: fora da janela de aviso de 10 dias, não aparece.
  assert.equal(byCode.documents_expiring, undefined);
  const perto = deriveFleetPendencias(overview, new Date('2026-12-20T12:00:00Z'), rules)
    .find((i) => i.code === 'documents_expiring');
  assert.equal(perto.sla_due_at, '2026-12-23T00:00:00.000Z');
});

test('configuração de SLA rejeita tipo, campo e valor inválidos', () => {
  for (const input of [
    { desconhecido: { sla_days: 1 } },
    { maintenance_open: { campo: 1 } },
    { maintenance_open: { sla_days: 1.5 } },
    { maintenance_open: { sla_days: -1 } },
    { documents_expiring: { window_days: 10, priority_days: 11 } },
    { documents_expiring: { window_days: 10, sla_days_before_expiry: 11 } },
  ]) {
    assert.throws(() => normalizeSlaRules(input),
      (error) => error instanceof PendenciaError && error.code === 'invalid_sla_rules');
  }
});

function fakeSupabaseSla({ missing = false } = {}) {
  const state = { row: null, events: [] };
  const missingError = { code: 'PGRST205', message: "Could not find the table 'public.pending_task_sla_settings' in the schema cache" };
  return {
    state,
    from(table) {
      return {
        select() { return this; },
        eq() { return this; },
        async maybeSingle() {
          if (missing) return { data: null, error: missingError };
          return { data: state.row, error: null };
        },
        upsert(row) {
          state.row = { ...row, created_at: '2026-12-11T12:00:00Z' };
          return { select: () => ({ single: async () => ({ data: state.row, error: null }) }) };
        },
        async insert(row) {
          if (table === 'pending_task_sla_setting_events') state.events.push(row);
          return { error: null };
        },
      };
    },
  };
}

test('SLA da empresa persiste com auditoria antes/depois', async () => {
  const supabase = fakeSupabaseSla();
  const antes = await getSlaSettings(supabase, { empresaId: 'emp-1' });
  assert.equal(antes.configured, false);
  assert.equal(antes.rules.maintenance_open.sla_days, 3);
  const salvo = await updateSlaSettings(supabase, {
    empresaId: 'emp-1', user: { uid: 'u-admin' },
    body: { rules: { maintenance_open: { sla_days: 5 } } },
  });
  assert.equal(salvo.configured, true);
  assert.equal(salvo.rules.maintenance_open.sla_days, 5);
  assert.equal(salvo.rules.assets_without_assignment.sla_days, 7);
  assert.equal(supabase.state.events.length, 1);
  assert.equal(supabase.state.events[0].actor_id, 'u-admin');
  assert.equal(supabase.state.events[0].previous_rules.maintenance_open.sla_days, 3);
  assert.equal(supabase.state.events[0].new_rules.maintenance_open.sla_days, 5);
});

test('antes da migration 091 leitura usa padrões e escrita bloqueia com 503', async () => {
  const supabase = fakeSupabaseSla({ missing: true });
  const leitura = await getSlaSettings(supabase, { empresaId: 'emp-1' });
  assert.equal(leitura.available, false);
  assert.equal(leitura.rules.maintenance_open.sla_days, 3);
  await assert.rejects(
    updateSlaSettings(supabase, { empresaId: 'emp-1', user: { uid: 'u1' }, body: { rules: {} } }),
    (error) => error instanceof PendenciaError && error.status === 503,
  );
});

test('permissão pendencias.sla.manage: administrador e gerente de frota no baseline', () => {
  const { PERMISSION_BY_KEY, TEMPLATE_BASELINE_ALLOW, TEMPLATE_KEYS } = require('../services/permissions/permissionRegistry');
  assert.ok(PERMISSION_BY_KEY['pendencias.sla.manage']);
  assert.ok(TEMPLATE_BASELINE_ALLOW[TEMPLATE_KEYS.ADMINISTRADOR].includes('pendencias.sla.manage'));
  assert.ok(TEMPLATE_BASELINE_ALLOW[TEMPLATE_KEYS.GERENTE_FROTA].includes('pendencias.sla.manage'));
  assert.ok(!TEMPLATE_BASELINE_ALLOW[TEMPLATE_KEYS.OPERADOR].includes('pendencias.sla.manage'));
});

test('migration 091 é aditiva, tenant-scoped, com auditoria e permissão', () => {
  const sql = fs.readFileSync(path.join(__dirname, '..', 'migrations', '091_central_pendencias_sla_config.sql'), 'utf8');
  assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.pending_task_sla_settings/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.pending_task_sla_setting_events/);
  assert.match(sql, /ENABLE ROW LEVEL SECURITY/);
  assert.match(sql, /pendencias\.sla\.manage/);
  assert.doesNotMatch(sql, /DROP TABLE|DELETE FROM/i);
});
