const test = require('node:test');
const assert = require('node:assert/strict');
const svc = require('../services/confirmacaoOtpService');

test('envia OTP sem criar usuário', async () => {
  let args;
  const cliente = { auth: { signInWithOtp: async (a) => { args = a; return { error: null }; } } };
  const r = await svc.enviarCodigoConfirmacao(' A@B.COM ', { cliente });
  assert.equal(r.enviado, true);
  assert.deepEqual(args, { email: 'a@b.com', options: { shouldCreateUser: false } });
});

test('verifica OTP e não devolve sessão', async () => {
  const tipos = [];
  const cliente = { auth: { verifyOtp: async (a) => { tipos.push(a.type); return { data: { user: { id: '1' }, session: { access_token: 'x' } }, error: null }; } } };
  const r = await svc.verificarCodigoConfirmacao('a@b.com', '123456', { cliente });
  assert.deepEqual(r, { ok: true, email: 'a@b.com' });
  assert.deepEqual(tipos, ['signup']); // signup preserva a senha do cadastro
});

test('OTP inválido recusado', async () => {
  const cliente = { auth: { verifyOtp: async () => ({ data: null, error: { message: 'bad' } }) } };
  const r = await svc.verificarCodigoConfirmacao('a@b.com', '000000', { cliente });
  assert.equal(r.ok, false); assert.equal(r.status, 401);
});
