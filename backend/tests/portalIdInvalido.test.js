const test = require('node:test');
const assert = require('node:assert/strict');
const { idUuidValido, validarParamId } = require('../utils/idUuid');
const { throwDb } = require('../services/shipperPortal/shipperBoundaryService');

test('id None/null/undefined/texto não é UUID; UUID canônico é', () => {
  for (const v of ['None', 'null', 'undefined', '', 'abc', null, undefined, 42]) {
    assert.equal(idUuidValido(v), false, String(v));
  }
  assert.equal(idUuidValido('123e4567-e89b-12d3-a456-426614174000'), true);
});

test('validarParamId: 400 para id malformado, next para UUID', () => {
  let status = null; let body = null; let nextChamado = false;
  const res = { status(c) { status = c; return this; }, json(b) { body = b; return this; } };
  validarParamId({}, res, () => { nextChamado = true; }, 'None');
  assert.equal(status, 400);
  assert.equal(body.code, 'identificador_invalido');
  assert.equal(nextChamado, false);
  validarParamId({}, res, () => { nextChamado = true; }, '123e4567-e89b-12d3-a456-426614174000');
  assert.equal(nextChamado, true);
});

test('throwDb: 22P02 vira 400, não 500', () => {
  assert.throws(
    () => throwDb({ code: '22P02', message: 'invalid input syntax for type uuid: "None"' }),
    (err) => err.status === 400 && err.code === 'identificador_invalido',
  );
});
