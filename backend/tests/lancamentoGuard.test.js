'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { motoristaNoTenant, validarPatchLancamento } = require('../services/lancamentoGuard');

test('tenant: admin não lança para motorista de outra empresa; super-admin pode', () => {
  assert.equal(motoristaNoTenant({ isSuperAdmin: false, empresaAtor: 'a', empresaMotorista: 'b' }), false);
  assert.equal(motoristaNoTenant({ isSuperAdmin: false, empresaAtor: 'a', empresaMotorista: 'a' }), true);
  assert.equal(motoristaNoTenant({ isSuperAdmin: true, empresaAtor: 'a', empresaMotorista: 'b' }), true);
  assert.equal(motoristaNoTenant({ isSuperAdmin: false, empresaAtor: null, empresaMotorista: 'a' }), false);
});

test('PATCH: motorista não edita lançamento aprovado nem muda status', () => {
  const base = { role: 'motorista', isSuperAdmin: false, camposNumericos: { valor: 'positivo' } };
  assert.equal(validarPatchLancamento({ ...base, statusAtual: 'aprovado', body: { valor: 999 } }).status, 409);
  assert.equal(validarPatchLancamento({ ...base, statusAtual: 'pendente', body: { status: 'finalizado' } }).status, 403);
  assert.equal(validarPatchLancamento({ ...base, statusAtual: 'pendente', body: { valor: 50 } }).ok, true);
});

test('PATCH: status arbitrário e número inválido são 400, mesmo para admin', () => {
  const base = { role: 'admin', isSuperAdmin: false, statusAtual: 'aprovado', camposNumericos: { valor: 'positivo', litros: 'nao-negativo' } };
  assert.equal(validarPatchLancamento({ ...base, body: { status: 'qualquer' } }).status, 400);
  assert.equal(validarPatchLancamento({ ...base, body: { valor: -10 } }).status, 400);
  assert.equal(validarPatchLancamento({ ...base, body: { valor: 'abc' } }).status, 400);
  assert.equal(validarPatchLancamento({ ...base, body: { litros: 0 } }).ok, true);
  assert.equal(validarPatchLancamento({ ...base, body: { status: 'finalizado' } }).ok, true);
});

test('controllers aplicam tenant na criação/replay e guarda no PATCH', () => {
  for (const nome of ['despesasController.js', 'abastecimentosController.js', 'valesController.js']) {
    const fonte = fs.readFileSync(path.join(__dirname, '..', 'controllers', nome), 'utf8');
    assert.match(fonte, /motoristaNoTenant/, nome);
    assert.match(fonte, /validarPatchLancamento/, nome);
    assert.match(fonte, /existente\.empresa_id/, nome);
  }
});
