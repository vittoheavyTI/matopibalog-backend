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

test('código de 8 dígitos (configuração atual do Supabase) é aceito e repassado inteiro', async () => {
  const tokens = [];
  const cliente = { auth: { verifyOtp: async (a) => { tokens.push(a.token); return { data: { user: { id: '1' } }, error: null }; } } };
  const r = await svc.verificarCodigoConfirmacao('a@b.com', '12345678', { cliente });
  assert.equal(r.ok, true);
  assert.deepEqual(tokens, ['12345678']);
});

test('código de 7 dígitos também é aceito (faixa 6-8)', async () => {
  const cliente = { auth: { verifyOtp: async () => ({ data: { user: { id: '1' } }, error: null }) } };
  const r = await svc.verificarCodigoConfirmacao('a@b.com', '1234567', { cliente });
  assert.equal(r.ok, true);
});

test('código fora da faixa 6-8 é recusado sem chamar o Supabase', async () => {
  let chamou = false;
  const cliente = { auth: { verifyOtp: async () => { chamou = true; return { data: { user: { id: '1' } }, error: null }; } } };
  for (const codigo of ['12345', '123456789', '']) {
    const r = await svc.verificarCodigoConfirmacao('a@b.com', codigo, { cliente });
    assert.equal(r.ok, false);
    assert.equal(r.status, 422);
    assert.doesNotMatch(r.message, /6 números/);
  }
  assert.equal(chamou, false);
});

test('schema da rota aceita 6-8 dígitos e recusa fora da faixa', () => {
  const { confirmarOtpSchema } = require('../schemas/auth');
  for (const codigo of ['123456', '1234567', '12345678']) {
    assert.equal(confirmarOtpSchema.safeParse({ email: 'a@b.com', codigo }).success, true, codigo);
  }
  for (const codigo of ['12345', '123456789', '12345a']) {
    assert.equal(confirmarOtpSchema.safeParse({ email: 'a@b.com', codigo }).success, false, codigo);
  }
});
