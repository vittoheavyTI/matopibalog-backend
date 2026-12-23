'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mensagemNegacaoInbox } = require('../services/shipperPortal/shipperInboxNegacao');

// Regressão 2026-12-23: empresa com pedido/vínculo do embarcador não pode ler
// "Portal não habilitado" quando o que falta é o entitlement da operação.
test('campaign.create sem entitlement não culpa o Portal do Embarcador', () => {
  const msg = mensagemNegacaoInbox('campaign.create', 'entitlement_denied');
  assert.doesNotMatch(msg, /Portal do Embarcador não está habilitado/);
  assert.match(msg, /operação de escoamento não está habilitada/);
  assert.match(msg, /Mesa de Frete/);
});

test('campaign.create sem permissão orienta Mesa/administrador', () => {
  const msg = mensagemNegacaoInbox('campaign.create', 'role_ceiling');
  assert.doesNotMatch(msg, /não está habilitado/);
  assert.match(msg, /Mesa de Frete/);
});

test('chave do portal sem entitlement mantém a mensagem do portal', () => {
  assert.equal(
    mensagemNegacaoInbox('shipper_portal.requests.review', 'entitlement_denied'),
    'O Portal do Embarcador não está habilitado para esta empresa.',
  );
});

test('chave do portal sem permissão não fala em habilitação', () => {
  const msg = mensagemNegacaoInbox('shipper_portal.requests.review', 'default_deny');
  assert.match(msg, /Permissão insuficiente/);
});

// marcarLancadaNaMesa: sai de Novas, idempotente, sem duplicar.
const reviewSvc = require('../services/shipperPortal/shipperRequestReviewService');
function fakeSb(row) {
  return {
    from: () => ({ select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data: row, error: null }) }) }) }) }),
    rpc: async (fn, args) => ({ data: [{ ...row, status: 'ACCEPTED', accepted_snapshot: args.p_accepted_snapshot }], error: null }),
  };
}
test('marcarLancadaNaMesa aceita com marcador e replay é idempotente', async () => {
  const row = { id: 'r1', empresa_id: 'e1', status: 'SUBMITTED', reference_code: 'SOL-1', submitted_snapshot: { cargo_name: 'Soja' }, created_by: null };
  const r = await reviewSvc.marcarLancadaNaMesa(fakeSb(row), { empresaId: 'e1', requestId: 'r1', user: { uid: 'u1' } });
  assert.equal(r.status, 'ACCEPTED'); assert.equal(r.lancada_na_mesa, true); assert.equal(r.ja_lancada, false);
  const replay = await reviewSvc.marcarLancadaNaMesa(fakeSb({ ...row, status: 'ACCEPTED', accepted_snapshot: { lancamento_mesa: {} } }), { empresaId: 'e1', requestId: 'r1', user: { uid: 'u1' } });
  assert.equal(replay.ja_lancada, true);
});
