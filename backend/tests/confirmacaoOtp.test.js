const test = require('node:test');
const assert = require('node:assert/strict');
const svc = require('../services/confirmacaoOtpService');

test('não expõe envio por signInWithOtp (template de link quebrava código/senha)', () => {
  assert.equal(svc.enviarCodigoConfirmacao, undefined);
});

test('código do motorista (magiclink) verifica no fallback email', async () => {
  const tipos = [];
  const cliente = { auth: { verifyOtp: async (a) => {
    tipos.push(a.type);
    return a.type === 'email'
      ? { data: { user: { id: '1' } }, error: null }
      : { data: null, error: { message: 'bad' } };
  } } };
  const r = await svc.verificarCodigoConfirmacao('a@b.com', '123456', { cliente });
  assert.equal(r.ok, true);
  assert.deepEqual(tipos, ['signup', 'email']);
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
