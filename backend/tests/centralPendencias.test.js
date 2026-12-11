'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  deriveFleetPendencias, mergeState, buildStatePatch, PendenciaError,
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
