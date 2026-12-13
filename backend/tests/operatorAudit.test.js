'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  buildAuditEvent, shouldAudit, sanitize, actionFromMethod,
} = require('../middlewares/operatorAudit');

function fakeReq(overrides = {}) {
  return {
    method: 'PATCH',
    originalUrl: '/fleet/assets/123e4567-e89b-12d3-a456-426614174000',
    path: '/fleet/assets/123e4567-e89b-12d3-a456-426614174000',
    body: { status: 'archived', motivo: 'Veículo vendido', senha: 'segredo' },
    headers: { 'user-agent': 'Teste' },
    ip: '203.0.113.10',
    user: { uid: 'user-1', nome: 'Operadora Ana', role: 'admin' },
    empresa_id: 'empresa-1',
    correlation: { request_id: 'req_1', correlation_id: 'req_1' },
    ...overrides,
  };
}

test('auditoria captura quem, quando implícito, motivo, IP e redige segredo', () => {
  const event = buildAuditEvent(fakeReq(), { statusCode: 200 }, { ok: true }, Date.now());
  assert.equal(event.actor_user_id, 'user-1');
  assert.equal(event.actor_name, 'Operadora Ana');
  assert.equal(event.empresa_id, 'empresa-1');
  assert.equal(event.module, 'fleet');
  assert.equal(event.entity_id, '123e4567-e89b-12d3-a456-426614174000');
  assert.equal(event.reason, 'Veículo vendido');
  assert.equal(event.ip, '203.0.113.10');
  assert.equal(event.request_payload.senha, '[redigido]');
  assert.equal(event.success, true);
  assert.equal(event.before_snapshot, null);
});

test('auditContext registra antes/depois reais do handler', () => {
  const req = fakeReq({
    auditContext: {
      entityType: 'fleet_asset', entityId: 'a1', action: 'archive',
      reason: 'Fim de vida útil', before: { status: 'active' }, after: { status: 'archived' },
    },
  });
  const event = buildAuditEvent(req, { statusCode: 200 }, { ok: true }, Date.now());
  assert.equal(event.action, 'archive');
  assert.deepEqual(event.before_snapshot, { status: 'active' });
  assert.deepEqual(event.after_snapshot, { status: 'archived' });
});

test('só escrita fora de /auth é auditada', () => {
  assert.equal(shouldAudit(fakeReq({ method: 'GET' })), false);
  assert.equal(shouldAudit(fakeReq({ method: 'POST', originalUrl: '/auth/login' })), false);
  assert.equal(shouldAudit(fakeReq({ method: 'POST', originalUrl: '/fretes' })), true);
  assert.equal(shouldAudit(fakeReq({ method: 'DELETE', originalUrl: '/fleet/assets/x' })), true);
});

test('ação inferida distingue criação, edição e cancelamento', () => {
  assert.equal(actionFromMethod('POST', '/fretes'), 'create_or_action');
  assert.equal(actionFromMethod('PATCH', '/fretes/1'), 'update');
  assert.equal(actionFromMethod('PATCH', '/fleet/maintenance/1/cancel'), 'cancel_or_archive');
  assert.equal(actionFromMethod('DELETE', '/fleet/assets/1'), 'cancel_or_archive');
});

test('sanitize redige chaves sensíveis aninhadas', () => {
  const clean = sanitize({ a: { token: 'x', nome: 'Ana' }, lista: [{ password: 'y' }] });
  assert.equal(clean.a.token, '[redigido]');
  assert.equal(clean.a.nome, 'Ana');
  assert.equal(clean.lista[0].password, '[redigido]');
});

test('migration 092 é aditiva, append-only e tenant-scoped', () => {
  const sql = fs.readFileSync(path.join(__dirname, '..', 'migrations', '092_operator_audit_global.sql'), 'utf8');
  assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.operator_audit_events/);
  assert.match(sql, /ENABLE ROW LEVEL SECURITY/);
  assert.match(sql, /FOR SELECT TO authenticated/);
  assert.doesNotMatch(sql, /DROP TABLE|DELETE FROM|FOR UPDATE|FOR DELETE/i);
});

test('sanitize redige pass de SMTP, chave Pix, código de convite e documento', () => {
  const clean = sanitize({
    config: { host: 'smtp.exemplo.com', pass: 'segredo-smtp' },
    chave_pix: '12345678901', codigo_convite: 'ABC123', cpf: '123.456.789-01',
    nome: 'Ana', valor: 100,
  });
  assert.equal(clean.config.pass, '[redigido]');
  assert.equal(clean.config.host, 'smtp.exemplo.com');
  assert.equal(clean.chave_pix, '[redigido]');
  assert.equal(clean.codigo_convite, '[redigido]');
  assert.equal(clean.cpf, '[redigido]');
  assert.equal(clean.nome, 'Ana');
  assert.equal(clean.valor, 100);
});
