const { test } = require('node:test');
const assert = require('node:assert/strict');
const { senhaValida, MENSAGEM_SENHA } = require('../utils/senha');
const { registerSchema, loginSchema } = require('../schemas/auth');
test('senha alfanumérica mínimo 8 sem símbolo/maiúscula obrigatórios', () => {
  assert.equal(senhaValida('abc12345'), true);
  assert.equal(senhaValida('abcdefgh'), false);
  assert.equal(senhaValida('12345678'), false);
  assert.equal(senhaValida('abc123'), false);
  assert.match(MENSAGEM_SENHA, /letras e números/);
});
test('cadastro exige regra nova; login aceita senha antiga', () => {
  assert.equal(registerSchema.safeParse({ nome: 'Teste', email: 'a@b.com', senha: 'abcdefgh' }).success, false);
  assert.equal(registerSchema.safeParse({ nome: 'Teste', email: 'a@b.com', senha: 'abc12345' }).success, true);
  assert.equal(loginSchema.safeParse({ email: 'a@b.com', senha: 'abc123' }).success, true);
});
