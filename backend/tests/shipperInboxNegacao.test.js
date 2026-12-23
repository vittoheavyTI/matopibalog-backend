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
