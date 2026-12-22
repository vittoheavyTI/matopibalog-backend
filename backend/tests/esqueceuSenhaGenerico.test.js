const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const express = require('express');
const { registerSchema, esqueceuSenhaSchema } = require('../schemas/auth');
const { criarEmailPublicoLimiter, chaveEmailPublico } = require('../middlewares/authRateLimit');

const controllerPath = require.resolve('../controllers/authController');
function carregarController(cenario = {}) {
  const chamadas = { reset: [] };
  const supabaseMock = {
    auth: {
      async resetPasswordForEmail(email, opts) {
        chamadas.reset.push({ email, opts });
        if (cenario.throw) throw new Error('infra fora');
        return { error: cenario.error || null };
      },
    },
    from() { throw new Error('não deveria consultar tabelas'); },
  };
  const originalLoad = Module._load;
  delete require.cache[controllerPath];
  Module._load = function (request, parent, isMain) {
    if (request === '../config/supabase') return supabaseMock;
    if (request === '@supabase/supabase-js') return { createClient: () => ({ auth: {} }) };
    return originalLoad.call(this, request, parent, isMain);
  };
  const controller = require(controllerPath);
  Module._load = originalLoad;
  return { controller, chamadas };
}
function fakeRes() {
  const res = { statusCode: 200, body: null };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  return res;
}

test('esqueceu-senha: sucesso, erro do provedor e exceção → mesma resposta genérica', async () => {
  const respostas = [];
  for (const cenario of [{}, { error: { status: 422, message: 'User not found' } }, { throw: true }]) {
    const { controller, chamadas } = carregarController(cenario);
    const res = fakeRes();
    await controller.esqueceuSenha({ body: { email: '  User@Example.COM ' } }, res);
    delete require.cache[controllerPath];
    respostas.push({ statusCode: res.statusCode, body: res.body });
    assert.equal(chamadas.reset[0].email, 'user@example.com', 'e-mail normalizado no envio');
  }
  assert.deepEqual(respostas[0], respostas[1]);
  assert.deepEqual(respostas[1], respostas[2]);
  assert.equal(respostas[0].statusCode, 200);
  assert.match(respostas[0].body.message, /Se houver uma conta/);
  assert.equal(JSON.stringify(respostas[0].body).includes('User not found'), false);
});

test('schema: e-mail normalizado; tipo proprietario/admin rejeitado, motorista ok', () => {
  const r = esqueceuSenhaSchema.safeParse({ email: '  User@Example.COM ' });
  assert.equal(r.success, true);
  assert.equal(r.data.email, 'user@example.com');

  const base = { nome: 'Motorista Teste', email: 'm@example.com', senha: 'abc12345' };
  assert.equal(registerSchema.safeParse({ ...base, tipo: 'motorista' }).success, true);
  assert.equal(registerSchema.safeParse(base).success, true);
  assert.equal(registerSchema.safeParse({ ...base, tipo: 'proprietario' }).success, false);
  assert.equal(registerSchema.safeParse({ ...base, tipo: 'admin' }).success, false);
});

test('rate limit: variantes de caixa/espaço do e-mail dividem o mesmo balde', async () => {
  assert.equal(
    chaveEmailPublico({ ip: '127.0.0.1', body: { email: ' User@Example.com ' } }),
    chaveEmailPublico({ ip: '127.0.0.1', body: { email: 'user@example.com' } }),
  );
  const app = express();
  app.use(express.json());
  app.use('/auth/esqueceu-senha', criarEmailPublicoLimiter({ windowMs: 60 * 1000, max: 2 }));
  app.post('/auth/esqueceu-senha', (_req, res) => res.status(200).json({ ok: true }));
  const server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
  try {
    const base = `http://127.0.0.1:${server.address().port}/auth/esqueceu-senha`;
    const post = (email) => fetch(base, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
    });
    assert.equal((await post('User@Example.com')).status, 200);
    assert.equal((await post(' user@example.COM ')).status, 200);
    assert.equal((await post('USER@example.com')).status, 429);
    assert.equal((await post('outro@example.com')).status, 200, 'outro e-mail tem balde próprio');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
