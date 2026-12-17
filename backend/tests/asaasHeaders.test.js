// Headers canônicos Asaas: User-Agent explícito (runbook go-live) em toda
// chamada legada, sem vazar nada além do access_token já usado.
const test = require('node:test');
const assert = require('node:assert/strict');
const { headersAsaas } = require('../utils/asaasHeaders');

test('headersAsaas sandbox inclui User-Agent e Content-Type', () => {
  const h = headersAsaas('chave-teste');
  assert.equal(h.access_token, 'chave-teste');
  assert.equal(h['Content-Type'], 'application/json');
  assert.equal(h['User-Agent'], 'MatopibaLog/1.0 (Node.js; sandbox)');
});

test('headersAsaas production rotula o ambiente sem trocar a chave', () => {
  const h = headersAsaas('chave-teste', 'production');
  assert.equal(h['User-Agent'], 'MatopibaLog/1.0 (Node.js; production)');
  assert.equal(h.access_token, 'chave-teste');
});
