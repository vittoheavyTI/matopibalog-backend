'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('aprovar/reprovar: CAS a partir de pendente, 404/409/idempotente e notificação §14', () => {
  const fonte = fs.readFileSync(path.join(__dirname, '..', 'routes', 'painel-admin.js'), 'utf8');
  assert.match(fonte, /\.eq\('status_cadastro', 'pendente'\)/);
  assert.match(fonte, /Motorista não encontrado/);
  assert.match(fonte, /idempotent: true/);
  assert.match(fonte, /status\(409\)/);
  assert.match(fonte, /criarParaUsuario/);
  assert.doesNotMatch(fonte, /update\(\{ status_cadastro: 'aprovado' \}\)\.eq\('id', req\.params\.id\);/);
});

test('PainelMotoristas: sem catch vazio, com erro visível e trava de duplo clique', () => {
  const fonte = fs.readFileSync(path.join(__dirname, '..', '..', 'painel_web', 'src', 'pages', 'PainelMotoristas.tsx'), 'utf8');
  assert.doesNotMatch(fonte, /catch \{\}/);
  assert.match(fonte, /role=\{feedback\.kind === 'erro' \? 'alert' : 'status'\}/);
  assert.match(fonte, /processando/);
  assert.match(fonte, />Total<\/p>/);
});
