'use strict';

// Migration 157 (preparada, não aplicada): a linha global id=1 de
// configuracoes deixa de ter empresa "dona" (empresa_id NULL). O código
// precisa funcionar nos dois estados:
//  - pré-157: linha existente com empresa dona → dono preservado;
//  - pós-157: linha existente com empresa_id NULL → continua NULL, nunca
//    reatribuída à empresa de quem salva (super-admin pode ter empresa);
//  - linha inexistente: nasce com a empresa do usuário se houver, senão
//    NULL (pós-157) — e o NOT NULL legado (23502) vira 400, não 500;
//  - falha de LEITURA (error do maybeSingle) não é "linha inexistente":
//    nenhum dos dois escritores grava (reatribuiria a linha global e, no
//    configController, apagaria o merge com o blob atual).

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

let estado;
function novoEstado() {
  estado = { linha: null, usuario: null, upserts: [], erroUpsert: null,
    erroLeituraLinha: null, erroLeituraUsuario: null };
  return estado;
}
novoEstado();

const supabaseMock = {
  from(table) {
    const b = {
      select() { return b; },
      eq() { return b; },
      async maybeSingle() {
        if (table === 'configuracoes') {
          return { data: estado.erroLeituraLinha ? null : estado.linha,
            error: estado.erroLeituraLinha };
        }
        if (table === 'usuarios') {
          return { data: estado.erroLeituraUsuario ? null : estado.usuario,
            error: estado.erroLeituraUsuario };
        }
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

test('157 configController: falha de leitura aborta sem gravar (não reatribui, não apaga merge)', async () => {
  novoEstado();
  estado.linha = { empresa_id: null, dados: { integracao_asaas: { x: 1 } } };
  estado.usuario = { empresa_id: 'emp-do-super' };
  estado.erroLeituraLinha = { code: '08006', message: 'connection failure' };
  let r = await chamarUpdate();
  assert.equal(r.status, 500);
  assert.equal(estado.upserts.length, 0, 'sem upsert após falha de leitura da linha');

  novoEstado();
  estado.linha = null;
  estado.usuario = { empresa_id: 'emp-do-super' };
  estado.erroLeituraUsuario = { code: '08006', message: 'connection failure' };
  r = await chamarUpdate();
  assert.equal(r.status, 500);
  assert.equal(estado.upserts.length, 0, 'sem upsert após falha de leitura do usuário');
});

// upsertConfigGlobal é exportado de routes/integracoes só p/ este teste
// comportamental (antes era só regex de fonte, que não prova nada).
Module._load = function (request, parent, isMain) {
  if (request === '../config/supabase' || request.endsWith('/config/supabase')) {
    return supabaseMock;
  }
  return loadOriginal.apply(this, arguments);
};
const { upsertConfigGlobal } = require('../routes/integracoes');
Module._load = loadOriginal;

function fakeSupabase({ linha = null, usuario = null, erroLinha = null,
  erroUsuario = null, erroUpsert = null } = {}) {
  const upserts = [];
  return {
    upserts,
    from(table) {
      const b = {
        select() { return b; },
        eq() { return b; },
        async maybeSingle() {
          if (table === 'configuracoes') {
            return { data: erroLinha ? null : linha, error: erroLinha };
          }
          return { data: erroUsuario ? null : usuario, error: erroUsuario };
        },
        async upsert(payload) { upserts.push(payload); return { error: erroUpsert }; },
      };
      return b;
    },
  };
}
const reqSuper = { user: { uid: 'super-1', is_super_admin: true } };

test('157 upsertConfigGlobal: preserva dona pré-157 e NULL pós-157', async () => {
  let sb = fakeSupabase({ linha: { empresa_id: 'emp-dona' },
    usuario: { empresa_id: 'emp-do-super' } });
  await upsertConfigGlobal(sb, reqSuper, { a: 1 });
  assert.equal(sb.upserts.length, 1);
  assert.equal(sb.upserts[0].empresa_id, 'emp-dona');
  assert.deepEqual(sb.upserts[0].dados, { a: 1 });

  sb = fakeSupabase({ linha: { empresa_id: null },
    usuario: { empresa_id: 'emp-do-super' } });
  await upsertConfigGlobal(sb, reqSuper, { a: 1 });
  assert.equal(sb.upserts[0].empresa_id, null, 'NULL pós-157 nunca reatribuído');

  sb = fakeSupabase({ linha: null, usuario: { empresa_id: 'emp-do-super' } });
  await upsertConfigGlobal(sb, reqSuper, { a: 1 });
  assert.equal(sb.upserts[0].empresa_id, 'emp-do-super',
    'linha inexistente nasce com a empresa do usuário');
});

test('157 upsertConfigGlobal: falha de leitura aborta sem gravar', async () => {
  const erro = { code: '08006', message: 'connection failure' };
  let sb = fakeSupabase({ linha: { empresa_id: null },
    usuario: { empresa_id: 'emp-do-super' }, erroLinha: { ...erro } });
  await assert.rejects(upsertConfigGlobal(sb, reqSuper, { a: 1 }),
    (e) => e.code === '08006' && e.etapa === 'leitura');
  assert.equal(sb.upserts.length, 0,
    'falha ao reler a linha não vira "inexistente" nem reatribui a global');

  sb = fakeSupabase({ linha: null, usuario: { empresa_id: 'emp-do-super' },
    erroUsuario: { ...erro } });
  await assert.rejects(upsertConfigGlobal(sb, reqSuper, { a: 1 }),
    (e) => e.code === '08006' && e.etapa === 'leitura');
  assert.equal(sb.upserts.length, 0);
});

test('157 upsertConfigGlobal: 23502 pré-157 marca etapa empresa_id', async () => {
  const sb = fakeSupabase({ linha: null, usuario: { empresa_id: null },
    erroUpsert: { code: '23502', message: 'null value in column empresa_id' } });
  await assert.rejects(upsertConfigGlobal(sb, reqSuper, { a: 1 }),
    (e) => e.code === '23502' && e.etapa === 'empresa_id');
});
