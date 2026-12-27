'use strict';

// Migration 157 (preparada, não aplicada): a linha global id=1 de
// configuracoes deixa de ter empresa "dona" (empresa_id NULL). O código
// precisa funcionar nos dois estados:
//  - pré-157: linha existente com empresa dona → dono preservado;
//  - pós-157: linha existente com empresa_id NULL → continua NULL, nunca
//    reatribuída à empresa de quem salva (super-admin pode ter empresa);
//  - linha inexistente: nasce com a empresa do usuário se houver, senão
//    NULL (pós-157) — e o NOT NULL legado (23502) vira 400, não 500.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

let estado;
function novoEstado() {
  estado = { linha: null, usuario: null, upserts: [], erroUpsert: null };
  return estado;
}
novoEstado();

const supabaseMock = {
  from(table) {
    const b = {
      select() { return b; },
      eq() { return b; },
      async maybeSingle() {
        if (table === 'configuracoes') return { data: estado.linha, error: null };
        if (table === 'usuarios') return { data: estado.usuario, error: null };
        return { data: null, error: null };
      },
      async upsert(payload) {
        estado.upserts.push(payload);
        return { error: estado.erroUpsert };
      },
    };
    return b;
  },
};

const loadOriginal = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === '../config/supabase' || request.endsWith('/config/supabase')) {
    return supabaseMock;
  }
  return loadOriginal.apply(this, arguments);
};
const configController = require('../controllers/configController');
Module._load = loadOriginal;

function chamarUpdate(body = { footerText: 'x' }) {
  return new Promise((resolve) => {
    const req = { body, user: { uid: 'super-1', is_super_admin: true } };
    const res = {
      statusCode: 200,
      status(code) { this.statusCode = code; return this; },
      json(payload) { resolve({ status: this.statusCode, payload }); },
    };
    configController.update(req, res);
  });
}

test('157 pré: linha com empresa dona preserva o dono', async () => {
  novoEstado();
  estado.linha = { empresa_id: 'emp-dona', dados: { footerText: 'antigo' } };
  estado.usuario = { empresa_id: 'emp-do-super' };
  const r = await chamarUpdate();
  assert.equal(r.status, 200);
  assert.equal(estado.upserts.length, 1);
  assert.equal(estado.upserts[0].empresa_id, 'emp-dona');
});

test('157 pós: linha sem dona continua NULL (não reatribui)', async () => {
  novoEstado();
  estado.linha = { empresa_id: null, dados: { integracao_asaas: { x: 1 } } };
  estado.usuario = { empresa_id: 'emp-do-super' };
  const r = await chamarUpdate();
  assert.equal(r.status, 200);
  assert.equal(estado.upserts[0].empresa_id, null);
  assert.deepEqual(estado.upserts[0].dados.integracao_asaas, { x: 1 },
    'merge preserva o blob existente');
});

test('157 linha inexistente: nasce com a empresa do usuário, se houver', async () => {
  novoEstado();
  estado.linha = null;
  estado.usuario = { empresa_id: 'emp-do-super' };
  const r = await chamarUpdate();
  assert.equal(r.status, 200);
  assert.equal(estado.upserts[0].empresa_id, 'emp-do-super');
});

test('157 linha inexistente sem empresa: NULL pós-157; 23502 pré-157 vira 400', async () => {
  novoEstado();
  estado.linha = null;
  estado.usuario = { empresa_id: null };
  let r = await chamarUpdate();
  assert.equal(r.status, 200);
  assert.equal(estado.upserts[0].empresa_id, null);

  novoEstado();
  estado.linha = null;
  estado.usuario = { empresa_id: null };
  estado.erroUpsert = { code: '23502', message: 'null value in column empresa_id' };
  r = await chamarUpdate();
  assert.equal(r.status, 400);
});

test('157 integracoes: upsertConfigGlobal relê a linha e preserva NULL', () => {
  const fonte = fs.readFileSync(
    path.join(__dirname, '..', 'routes', 'integracoes.js'), 'utf8');
  assert.match(fonte, /async function upsertConfigGlobal\(supabase, req, novosDados\)/);
  assert.match(fonte, /atual \? \(atual\.empresa_id \?\? null\) : undefined/);
  assert.doesNotMatch(fonte, /upsertConfigGlobal\(supabase, req, [^)]*, atual\?\.empresa_id\)/);
  assert.match(fonte, /error\.code === '23502' \? 'empresa_id' : 'upsert'/);
});
