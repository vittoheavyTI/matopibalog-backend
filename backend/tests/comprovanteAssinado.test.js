'use strict';

// Frente B — bucket comprovantes fase 1: path novo e URL pública legada
// viram signed URL na leitura; URL externa intacta.

const test = require('node:test');
const assert = require('node:assert/strict');
const { extrairPathComprovante, assinarLinhas } = require('../services/comprovanteAssinado');

test('extrairPath: path puro, URL pública legada, externa e vazios', () => {
  assert.equal(extrairPathComprovante('m1/despesas/1-foto.jpg'), 'm1/despesas/1-foto.jpg');
  assert.equal(
    extrairPathComprovante('https://proj.supabase.co/storage/v1/object/public/comprovantes/m1/vales/2%20foto.jpg'),
    'm1/vales/2 foto.jpg',
  );
  assert.equal(extrairPathComprovante('https://exemplo.com/foto.jpg'), null);
  assert.equal(extrairPathComprovante('https://proj.supabase.co/storage/v1/object/sign/comprovantes/m1/x.jpg?token=abc'), null);
  assert.equal(extrairPathComprovante(null), null);
  assert.equal(extrairPathComprovante(''), null);
});

function stubStorage() {
  return {
    storage: {
      from(bucket) {
        assert.equal(bucket, 'comprovantes');
        return {
          createSignedUrls: (paths, ttl) => Promise.resolve({
            data: paths.map((p) => ({ path: p, signedUrl: `https://assinado.test/${p}?ttl=${ttl}` })),
            error: null,
          }),
        };
      },
    },
  };
}

test('assinarLinhas: lote assina path e legado, preserva externa/nulo', async () => {
  const rows = [
    { id: '1', foto_url: 'm1/despesas/a.jpg' },
    { id: '2', foto_url: 'https://proj.supabase.co/storage/v1/object/public/comprovantes/m1/vales/b.jpg' },
    { id: '3', foto_url: 'https://exemplo.com/c.jpg' },
    { id: '4', foto_url: null },
  ];
  const out = await assinarLinhas(stubStorage(), rows);
  assert.match(out[0].foto_url, /^https:\/\/assinado\.test\/m1\/despesas\/a\.jpg/);
  assert.match(out[1].foto_url, /^https:\/\/assinado\.test\/m1\/vales\/b\.jpg/);
  assert.equal(out[2].foto_url, 'https://exemplo.com/c.jpg');
  assert.equal(out[3].foto_url, null);
  // linha única (detalhe/criação)
  const uma = await assinarLinhas(stubStorage(), { id: '9', foto_url: 'm1/despesas/z.jpg' });
  assert.match(uma.foto_url, /assinado\.test/);
});

test('assinarLinhas: falha ao assinar devolve como está', async () => {
  const supabase = { storage: { from: () => ({ createSignedUrls: () => Promise.resolve({ data: null, error: new Error('x') }) }) } };
  const rows = [{ id: '1', foto_url: 'https://proj.supabase.co/storage/v1/object/public/comprovantes/m1/a.jpg' }];
  const out = await assinarLinhas(supabase, rows);
  assert.equal(out[0].foto_url, rows[0].foto_url);
});
