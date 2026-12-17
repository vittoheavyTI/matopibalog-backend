'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { comTimeout } = require('../utils/comTimeout');

test('comTimeout resolve operação rápida', async () => {
  assert.equal(await comTimeout(Promise.resolve(42), 1000, 'teste'), 42);
});

test('comTimeout rejeita operação pendurada com etapa e código', async () => {
  await assert.rejects(
    comTimeout(new Promise(() => {}), 20, 'salvar integração da empresa'),
    (err) => err.codigo === 'integracao_timeout' && err.etapa === 'salvar integração da empresa',
  );
});

test('comTimeout assimila thenable do PostgREST sem .catch', async () => {
  const builder = { then(resolve) { resolve({ data: [], error: null }); } };
  assert.deepEqual(await comTimeout(builder, 1000, 'ler'), { data: [], error: null });
});
