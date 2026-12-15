// Tipo de conta (vinculado × autônomo puro × autônomo com administrador),
// regra do vale e cadastro de motorista só pelo app (2026-12-15).
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  resolverTipoConta,
  podePegarVale,
  cadastroMotoristaBloqueadoNaWeb,
} = require('../utils/tipoConta');

test('vinculado: empresa não-autônoma, com ou sem administrador', () => {
  assert.equal(resolverTipoConta({ empresaTipo: 'transportadora', temAdministrador: true }), 'vinculado');
  assert.equal(resolverTipoConta({ empresaTipo: 'transportadora', temAdministrador: false }), 'vinculado');
  assert.equal(resolverTipoConta({ empresaTipo: null }), 'vinculado');
});

test('autônomo puro × autônomo com administrador', () => {
  assert.equal(resolverTipoConta({ empresaTipo: 'autonomo', temAdministrador: false }), 'autonomo');
  assert.equal(resolverTipoConta({ empresaTipo: 'autonomo', temAdministrador: true }), 'autonomo_admin');
});

test('vale só para vinculado e autônomo com administrador', () => {
  assert.equal(podePegarVale('vinculado'), true);
  assert.equal(podePegarVale('autonomo_admin'), true);
  assert.equal(podePegarVale('autonomo'), false);
  assert.equal(podePegarVale(null), false);
});

test('cadastro de motorista: web explícito bloqueado, app e legado liberados', () => {
  assert.equal(cadastroMotoristaBloqueadoNaWeb({ headers: { 'x-client-platform': 'web' }, body: {} }), true);
  assert.equal(cadastroMotoristaBloqueadoNaWeb({ headers: {}, body: { client_type: 'web' } }), true);
  assert.equal(cadastroMotoristaBloqueadoNaWeb({ headers: { 'x-client-platform': 'app' }, body: {} }), false);
  assert.equal(cadastroMotoristaBloqueadoNaWeb({ headers: {}, body: { client_type: 'android' } }), false);
  // APK antigo sem assinatura continua cadastrando (também é app).
  assert.equal(cadastroMotoristaBloqueadoNaWeb({ headers: {}, body: {} }), false);
});
