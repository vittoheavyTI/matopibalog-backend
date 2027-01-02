// Gate do backup (banco + Storage desligado) dentro do Backend CI existente.
// Motivo: o Backend CI cobre infra/backup/** nos paths (teste estrutural
// abaixo) e este gate e onde a imagem/suites sao julgadas no CI.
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

// Marcadores individuais das suites dentro da imagem: cada um so e
// emitido apos a respectiva suite terminar com sucesso (cadeia &&), e
// o gate exige os tres separadamente — um resumo TOTAL isolado nao
// prova que as tres suites rodaram.
const MARCADORES_SUITES = ['SUITE_STORAGE_OK', 'SUITE_BACKUP_OK', 'SUITE_RESTORE_OK'];
function exigirMarcadoresSuites(saida) {
  let pos = -1;
  for (const marcador of MARCADORES_SUITES) {
    const i = saida.search(new RegExp(`^${marcador}$`, 'm'));
    assert.ok(i > pos,
      `marcador ${marcador} ausente/fora de ordem na saida das suites na imagem:\n${saida}`);
    pos = i;
  }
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
    'echo alpine-release=$(cat /etc/alpine-release) && node --version && rclone version | head -1 && age --version && pg_dump --version'
    + ' && test -x /usr/local/bin/backup.sh && test -x /usr/local/bin/restore-test.sh'
    + ' && test -x /usr/local/bin/storage-backup.mjs'
    + ' && sh -n /usr/local/bin/backup.sh && sh -n /usr/local/bin/restore-test.sh'
    + ' && node --check /usr/local/bin/storage-backup.mjs'
    + ' && rclone hashsum --help 2>/dev/null | grep -q -- --download'
    + ' && apk info -v curl ca-certificates age rclone nodejs && echo imagem-ok'],
    { env, timeout: 120000, encoding: 'utf8' });
  t.diagnostic(`verificacoes dentro da imagem:\n${out.trim()}`);
  assert.match(out, /rclone v/);
  assert.match(out, /imagem-ok/);
  // Pins coerentes: as versoes dentro da imagem tem de ser as pinadas no
  // Dockerfile (base por digest + apk exato). Drift = falha, nao aviso.
  const dockerfile = fs.readFileSync(path.join(repo, 'infra/backup/Dockerfile'), 'utf8');
  assert.match(dockerfile, /FROM postgres:17-alpine@sha256:[0-9a-f]{64}/,
    'base sem pin de digest no Dockerfile');
  const pin = (pkg) => {
    const m = dockerfile.match(new RegExp(`${pkg}=([0-9][^\\s]*)`));
    assert.ok(m, `pin apk ausente p/ ${pkg} no Dockerfile`);
    return m[1];
  };
  // Fronteira exata via apk info -v (pacote-versao-rN, linha inteira):
  // prefixo nao casa (26.15.1 nao aceita 26.15.10) e os 5 pins sao
  // conferidos, nao so node/rclone/age.
  for (const pkg of ['age', 'rclone', 'curl', 'ca-certificates', 'nodejs']) {
    const linha = new RegExp(`^${pkg}-${pin(pkg).replace(/\./g, '\\.')}$`, 'm');
    assert.match(out, linha, `${pkg} da imagem != pin ${pin(pkg)}:\n${out}`);
  }
  // Alpine declarado x real: /etc/alpine-release da imagem tem de casar
  // major.minor com a constante ALPINE_VERSION do Dockerfile (fonte
  // unica). Pin de pacote nao comprova a versao da distribuicao.
  const alpineDeclarado = dockerfile.match(/^ARG ALPINE_VERSION=(\d+\.\d+)$/m);
  assert.ok(alpineDeclarado, 'ALPINE_VERSION ausente/invalido no Dockerfile');
  const alpineReal = out.match(/^alpine-release=(\d+\.\d+)\.\d+$/m);
  assert.ok(alpineReal, `alpine-release nao encontrado na saida da imagem:\n${out}`);
  assert.equal(alpineReal[1], alpineDeclarado[1],
    `Alpine da imagem ${alpineReal[1]} != declarado ${alpineDeclarado[1]}`);
  t.diagnostic(`alpine-release confere: declarado=${alpineDeclarado[1]} imagem=${alpineReal[0]}`);
  // Runtime real: as suites funcionais (fixture/stubs, sem rede) rodam
  // DENTRO da imagem, com o Node e o /bin/sh dela — nao so node --check.
  // O diretorio de testes entra read-only; nada e gravado no repo.
  const suites = execFileSync('docker', ['run', '--rm',
    '-v', `${path.join(repo, 'infra/backup')}:/opt/backup-testes:ro`,
    '--entrypoint', 'sh', 'matopiba-backup-ci:local', '-c',
    'node /opt/backup-testes/test-storage-backup.mjs && echo SUITE_STORAGE_OK'
    + ' && sh /opt/backup-testes/test-backup.sh && echo SUITE_BACKUP_OK'
    + ' && sh /opt/backup-testes/test-restore.sh && echo SUITE_RESTORE_OK'
    + ' && echo suites-na-imagem-ok'],
    { env, timeout: 600000, encoding: 'utf8' });
  t.diagnostic(`suites dentro da imagem (resumo):\n${suites.trim().split('\n').filter((l) => /TOTAL|todos os testes|SUITE_|suites-na-imagem/.test(l)).join('\n')}`);
  exigirMarcadoresSuites(suites);
  assert.match(suites, /TOTAL \d+ pass \/ 0 fail/);
  assert.ok((suites.match(/todos os testes passaram/g) || []).length >= 2,
    `resumos das suites shell ausentes na imagem:\n${suites}`);
  assert.match(suites, /suites-na-imagem-ok/);
});

// CI futuro: alteracao so em infra/backup/** tem de disparar o Backend CI
// (onde vive este gate), em PR e em push p/ main. Sem isso o gate apodrece.
// Verificacao ESTRUTURAL: parse por indentacao de on.<evento>.paths —
// comentario ou texto solto com o caminho nao conta, e path no evento
// errado nao satisfaz o outro.
function pathsDoEvento(wf, evento) {
  const linhas = wf.split('\n');
  let emOn = false; let emEvento = false; let emPaths = false; const paths = [];
  for (const linha of linhas) {
    if (/^\s*#/.test(linha) || linha.trim() === '') continue;
    const indent = linha.match(/^ */)[0].length;
    const texto = linha.trim();
    if (indent === 0) { emOn = texto === 'on:'; emEvento = false; emPaths = false; continue; }
    if (!emOn) continue;
    if (indent === 2) { emEvento = texto === `${evento}:`; emPaths = false; continue; }
    if (!emEvento) continue;
    if (indent === 4) { emPaths = texto === 'paths:'; continue; }
    if (emPaths && indent >= 6 && texto.startsWith('- ')) {
      paths.push(texto.slice(2).trim().replace(/^["']|["']$/g, ''));
    }
  }
  return paths;
}

test('backup: Backend CI dispara em infra/backup/** (estrutural)', () => {
  const wf = fs.readFileSync(path.join(repo, '.github/workflows/backend-ci.yml'), 'utf8');
  for (const evento of ['pull_request', 'push']) {
    const paths = pathsDoEvento(wf, evento);
    assert.ok(paths.includes('infra/backup/**'),
      `on.${evento}.paths sem infra/backup/**: ${JSON.stringify(paths)}`);
    assert.ok(paths.includes('backend/**'),
      `on.${evento}.paths sem backend/**: ${JSON.stringify(paths)}`);
  }
  // Mutacoes: comentario com o caminho nao conta; path so num evento nao
  // satisfaz o outro. Prova que o parser nao e contagem de texto.
  const mutado = wf.replaceAll('- "infra/backup/**"', '# - "infra/backup/**"');
  assert.ok(!pathsDoEvento(mutado, 'pull_request').includes('infra/backup/**'));
  assert.ok(!pathsDoEvento(mutado, 'push').includes('infra/backup/**'));
});

// Marcadores das suites na imagem: cada marcador vem depois da sua
// suite na cadeia && (so emite se ela passar) e a ausencia de qualquer
// um reprova — mesmo com TOTAL e suites-na-imagem-ok presentes.
test('backup: marcadores individuais das suites na imagem sao exigidos', () => {
  const fonte = fs.readFileSync(__filename, 'utf8');
  const cadeia = [
    'test-storage-backup.mjs && echo SUITE_STORAGE_OK',
    'test-backup.sh && echo SUITE_BACKUP_OK',
    'test-restore.sh && echo SUITE_RESTORE_OK',
  ];
  let pos = -1;
  for (const trecho of cadeia) {
    const i = fonte.indexOf(trecho);
    assert.ok(i > pos, `trecho fora de ordem/ausente na cadeia: ${trecho}`);
    pos = i;
  }
  const completa = 'TOTAL 49 pass / 0 fail\nSUITE_STORAGE_OK\ntodos os testes passaram\n'
    + 'SUITE_BACKUP_OK\ntodos os testes passaram\nSUITE_RESTORE_OK\nsuites-na-imagem-ok\n';
  exigirMarcadoresSuites(completa);
  for (const marcador of MARCADORES_SUITES) {
    assert.throws(() => exigirMarcadoresSuites(completa.replace(`${marcador}\n`, '')),
      new RegExp(marcador), `ausencia de ${marcador} tinha de reprovar`);
  }
});

// Alpine declarado: constante unica e valida no Dockerfile, com assert
// de build contra /etc/alpine-release. A conferencia na imagem construida
// e do gate Docker acima (so prova com Docker/CI).
test('backup: ALPINE_VERSION declarado e assert de build presentes', () => {
  const dockerfile = fs.readFileSync(path.join(repo, 'infra/backup/Dockerfile'), 'utf8');
  const declaracoes = dockerfile.match(/^ARG ALPINE_VERSION=\d+\.\d+$/gm) || [];
  assert.equal(declaracoes.length, 1, `esperado 1 ALPINE_VERSION, achei ${declaracoes.length}`);
  assert.match(dockerfile, /cut -d\. -f1,2 \/etc\/alpine-release/);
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
