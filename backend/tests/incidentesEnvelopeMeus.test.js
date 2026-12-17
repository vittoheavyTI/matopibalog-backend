'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

test('envelope: builder PostgREST é thenable sem .catch — nunca encadear', () => {
  const src = read('controllers/fretesController.js');
  assert.doesNotMatch(src, /maybeSingle\(\)\s*\n\s*\.catch\(/);
});

test('tickets: /meus existe antes de /:id e id inválido vira 404, não 500', () => {
  const src = read('routes/tickets.js');
  const meus = src.indexOf("router.get('/meus'");
  const porId = src.indexOf("router.get('/:id'");
  assert.ok(meus > -1 && porId > -1 && meus < porId);
  assert.match(src, /req\.meusChamados = true/);
  assert.match(src, /\[0-9a-f\]\{8\}-\[0-9a-f\]\{4\}/);
});
