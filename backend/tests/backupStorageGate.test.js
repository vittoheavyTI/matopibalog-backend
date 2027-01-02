// Gate do backup (banco + Storage desligado) dentro do Backend CI existente.
// Motivo: nenhum workflow cobre infra/backup/** e a integracao GitHub atual
// nao tem permissao p/ criar workflow novo (403 em .github/workflows/*).
// Este teste executa as suites de stubs/fixture de infra/backup (sem rede,
// sem banco, sem Drive) para o head ser julgado pelo CI. Quando existir
// workflow proprio de backup, este gate pode sair da suite do backend.
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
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
  assert.match(out, /ok - retencao verifica conteudo remoto com hashsum --download/);
  assert.match(out, /ok - corrompido: zero exclusoes/);
  assert.match(out, /ok - corrompido abaixo do piso: fail-closed logado/);
  assert.match(out, /ok - erro verificacao: zero exclusoes/);
  assert.match(out, /ok - antigo corrompido apos 7: preservado, zero exclusao dele/);
  assert.match(out, /ok - antigo ilegivel apos 7: zero exclusoes/);
  assert.match(out, /ok - duplicado: zero exclusoes/);
  assert.match(out, /ok - duplicado checksum: zero exclusoes/);
  assert.match(out, /ok - listagem falhou: zero exclusoes/);
  assert.match(out, /ok - reidentificacao divergiu: zero exclusoes/);
  assert.match(out, /ok - exclusao falhou: checksum do par nao tentado/);
  assert.match(out, /ok - vazio nao sobe storage/);
  assert.match(out, /ok - stdout bruto storage nao vaza sentinela/);
});

test('backup: restore stubs', () => {
  const out = rodar('sh', ['infra/backup/test-restore.sh']);
  assert.match(out, /todos os testes passaram/);
});

// Build real da imagem (root infra/backup, como no Railway). Em CI,
// Docker indisponivel e FALHA, nunca skip: o CI tem de evidenciar o
// docker build e as verificacoes dentro da imagem. Fora do CI, sem
// Docker pula declarando que o build nao foi provado naquele ambiente
// (nunca finge prova). Nao publica imagem.
test('backup: build Docker da imagem quando docker disponivel', (t) => {
  const env = { PATH: process.env.PATH, HOME: process.env.HOME };
  const emCI = process.env.CI === 'true' || process.env.GITHUB_ACTIONS === 'true';
  try {
    execFileSync('docker', ['info'], { env, timeout: 30000, stdio: 'pipe' });
  } catch (err) {
    if (emCI) {
      assert.fail(`docker indisponivel em CI (${err.code || err.message}); `
        + 'build da imagem nao provado e skip nao e aceito em CI');
    }
    t.skip('docker indisponivel neste ambiente; build nao provado aqui');
    return;
  }
  const build = execFileSync('docker', ['build', '-t', 'matopiba-backup-ci:local', 'infra/backup'],
    { cwd: repo, env, timeout: 600000, encoding: 'utf8' });
  t.diagnostic(`docker build ok (ultimas linhas):\n${build.trim().split('\n').slice(-5).join('\n')}`);
  const out = execFileSync('docker', ['run', '--rm', '--entrypoint', 'sh',
    'matopiba-backup-ci:local', '-c',
    'node --version && rclone version | head -1 && age --version && pg_dump --version'
    + ' && test -x /usr/local/bin/backup.sh && test -x /usr/local/bin/restore-test.sh'
    + ' && test -x /usr/local/bin/storage-backup.mjs'
    + ' && sh -n /usr/local/bin/backup.sh && sh -n /usr/local/bin/restore-test.sh'
    + ' && node --check /usr/local/bin/storage-backup.mjs'
    + ' && rclone hashsum --help 2>/dev/null | grep -q -- --download && echo imagem-ok'],
    { env, timeout: 120000, encoding: 'utf8' });
  t.diagnostic(`verificacoes dentro da imagem:\n${out.trim()}`);
  assert.match(out, /rclone v/);
  assert.match(out, /imagem-ok/);
});

// Prova comportamental do gate acima: o mesmo teste, sem docker no PATH,
// falha em CI e pula (declarando nao provado) fora do CI. Roda so o teste
// do build no processo filho (sem recursao nas suites).
test('backup: gate Docker falha em CI sem docker e pula local sem docker', () => {
  const binVazio = fs.mkdtempSync(path.join(os.tmpdir(), 'sem-docker-'));
  try {
    const rodarFilho = (extra) => spawnSync(process.execPath,
      ['--test', '--test-name-pattern=^backup: build Docker da imagem', __filename],
      {
        cwd: repo, encoding: 'utf8', timeout: 120000,
        env: { PATH: binVazio, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, ...extra },
      });
    const emCI = rodarFilho({ CI: 'true' });
    assert.notEqual(emCI.status, 0, `CI sem docker tinha de falhar:\n${emCI.stdout}\n${emCI.stderr}`);
    assert.match(`${emCI.stdout}\n${emCI.stderr}`, /docker indisponivel em CI/);
    const local = rodarFilho({});
    assert.equal(local.status, 0, `local sem docker tinha de pular:\n${local.stdout}\n${local.stderr}`);
    assert.match(`${local.stdout}\n${local.stderr}`, /build nao provado aqui/);
  } finally {
    fs.rmSync(binVazio, { recursive: true, force: true });
  }
});
