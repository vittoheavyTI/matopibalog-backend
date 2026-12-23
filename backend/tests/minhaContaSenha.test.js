const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { resetSenhaSchema } = require('../schemas/auth');

test('troca voluntária aceita senha_atual; obrigatória segue sem ela', () => {
  assert.equal(resetSenhaSchema.safeParse({ senha_atual: 'atual123', nova_senha: 'nova1234' }).success, true);
  assert.equal(resetSenhaSchema.safeParse({ nova_senha: 'nova1234' }).success, true);
  assert.equal(resetSenhaSchema.safeParse({ senha_atual: 'atual123', nova_senha: 'fraca' }).success, false);
});

test('rota trocar-senha só exige autenticação e atua no próprio uid', () => {
  const rota = fs.readFileSync(path.join(__dirname, '../routes/auth.js'), 'utf8');
  assert.match(rota, /router\.post\('\/trocar-senha', verifyToken,/);
  assert.doesNotMatch(rota, /trocar-senha[^\n]*require.*[Pp]ermission/);
  const ctrl = fs.readFileSync(path.join(__dirname, '../controllers/authController.js'), 'utf8');
  const trecho = ctrl.slice(ctrl.indexOf('exports.trocarSenha'), ctrl.indexOf('exports.esqueceuSenha'));
  assert.match(trecho, /updateUserById\(req\.user\.uid/);
  assert.match(trecho, /Senha atual incorreta/);
  // Regressão 2026-12-23: 401 aqui deslogava o Gestor no meio da troca.
  assert.match(trecho, /status\(422\)\.json\(\{ message: 'Senha atual incorreta\.'/);
  assert.doesNotMatch(trecho, /status\(401\)/);
  assert.doesNotMatch(trecho, /req\.(body|params|query)\.(id|uid|usuario)/);
});
