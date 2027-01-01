// Gate do backup (banco + Storage desligado) dentro do Backend CI existente.
// Motivo: nenhum workflow cobre infra/backup/** e a integracao GitHub atual
// nao tem permissao p/ criar workflow novo (403 em .github/workflows/*).
// Este teste executa as suites de stubs/fixture de infra/backup (sem rede,
// sem banco, sem Drive) para o head ser julgado pelo CI. Quando existir
// workflow proprio de backup, este gate pode sair da suite do backend.
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const path = require('node:path');

const repo = path.join(__dirname, '..', '..');
const envLimpo = { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR };

function rodar(comando, args) {
  return execFileSync(comando, args, { cwd: repo, env: envLimpo, encoding: 'utf8', timeout: 120000 });
}

test('backup: script v2 do Storage sintetico isolado (logs/reconciliacao/pisos/restore)', () => {
  const out = rodar(process.execPath, ['infra/backup/test-storage-backup.mjs']);
  assert.match(out, /TOTAL \d+ pass \/ 0 fail/);
  assert.match(out, /PASS ID de log nao e hash puro/);
  assert.match(out, /PASS restore idempotente/);
});

test('backup: wrapper desligado/habilitado/falha preserva banco (stubs)', () => {
  const out = rodar('sh', ['infra/backup/test-backup.sh']);
  assert.match(out, /todos os testes passaram/);
  assert.match(out, /ok - desligado nao chama node\/rede/);
  assert.match(out, /ok - retencao nunca apaga dump do banco/);
  assert.match(out, /ok - vazio nao sobe storage/);
  assert.match(out, /ok - stdout bruto storage nao vaza sentinela/);
});

test('backup: restore stubs', () => {
  const out = rodar('sh', ['infra/backup/test-restore.sh']);
  assert.match(out, /todos os testes passaram/);
});
