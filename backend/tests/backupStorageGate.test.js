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
  // TMPDIR dedicado e removido no finally, mesmo se a suite falhar:
  // as suites shell limpam via trap, mas a de Storage chama
  // process.exit dentro do try (o finally dela nao roda) e vazava
  // matopiba-backup-v2-teste-* no TMPDIR do hospedeiro. Contido aqui,
  // nenhum temporario de suite resta apos o gate.
  const tmpSuite = fs.mkdtempSync(path.join(os.tmpdir(), 'matopiba-gate-suite-'));
  try {
    const r = spawnSync(comando, args, {
      cwd: repo, env: { ...envLimpo, TMPDIR: tmpSuite }, encoding: 'utf8',
      timeout: 120000, maxBuffer: 16 * 1024 * 1024,
    });
    // Falha local com o mesmo diagnostico nomeado/redigido das suites
    // na imagem (FALHOU com contexto dos dois fluxos), nao o dump cru
    // do execFileSync. Status nao-zero reprova sempre.
    exigirSucessoSuite(path.basename(args[0] || comando), r);
    return r.stdout;
  } finally {
    fs.rmSync(tmpSuite, { recursive: true, force: true });
  }
}

// Marcadores individuais das suites dentro da imagem: cada um so e
// emitido apos a respectiva suite terminar com sucesso (cadeia &&), e
// o gate exige os tres separadamente — um resumo TOTAL isolado nao
// prova que as tres suites rodaram.
// Pins apk conferidos pelo banco de instalados (/lib/apk/db/installed,
// registros P:/V:), NAO por `apk info -v`: no runner essa saida traz
// descricao sem versao (formato instavel entre versoes do apk) e a
// assercao reprovava imagem correta. O gate emite linhas
// `instalado:<pkg>=<versao>` e exige igualdade EXATA com o pin do
// Dockerfile, incluindo revisao -rN: versao parecida (26.15.10 x
// 26.15.1, -r1 x -r0) reprova, pacote ausente reprova.
const PACOTES_PINADOS = ['age', 'rclone', 'curl', 'ca-certificates', 'nodejs'];
function conferirPins(saida, dockerfile) {
  for (const pkg of PACOTES_PINADOS) {
    const m = dockerfile.match(new RegExp(`(?:^|\\s)${pkg}=([0-9][^\\s]*)`, 'm'));
    assert.ok(m, `pin apk ausente p/ ${pkg} no Dockerfile`);
    const pin = m[1];
    const linha = new RegExp(`^instalado:${pkg}=${pin.replace(/\./g, '\\.')}$`, 'm');
    assert.match(saida, linha, `${pkg} da imagem != pin ${pin}:\n${redigirSegredos(saida)}`);
  }
}

const MARCADORES_SUITES = ['SUITE_STORAGE_OK', 'SUITE_BACKUP_OK', 'SUITE_RESTORE_OK'];
// Diagnostico de falha de suite na imagem (CI 96ce3de: execFileSync
// lancava e o log so mostrava os ERROs esperados de testes negativos,
// sem dizer qual suite/check quebrou). Cada suite roda em container
// proprio via spawnSync e a falha nomeia suite, status/sinal e as
// ultimas linhas de stdout E stderr, com redacao de segredo aparente.
// Redacao de segredo aparente ANTES de imprimir ou gravar diagnostico.
// Cobre, e os testes provam com valores sinteticos: chaves
// senha/password/passwd/secret/token/chave/auth/credentials e compostas
// api_key/api-key/apikey/apiKey/"api key", access_token, refresh_token,
// client_secret, private_key (com :=, aspas simples/duplas na chave e/ou
// no valor, valor entre aspas com espacos), Authorization: Bearer/Basic/
// token e Bearer solto, e senha em URL (scheme://usuario:senha@host).
// Limite honesto: e heuristica de diagnostico, nao prova de ausencia de
// segredo — formato fora dessas formas (ex.: valor sem chave, aspas
// escapadas dentro do valor) pode passar; por isso as suites nao devem
// imprimir segredo na origem.
const CHAVE_SEGREDO = '(?:api[\\s_-]?key|access[\\s_-]?token|refresh[\\s_-]?token'
  + '|client[\\s_-]?secret|private[\\s_-]?key|senha|password|passwd|secret'
  + '|token|chave|credentials?|auth)';
function redigirSegredos(texto) {
  return String(texto || '')
    .replace(/(authorization["']?\s*[:=]\s*)["']?(?:(bearer|basic|token)\s+)?[^\s"']+["']?/gi,
      (m, prefixo, esquema) => `${prefixo}${esquema ? `${esquema} ` : ''}[redigido]`)
    .replace(/\b(bearer\s+)["']?[A-Za-z0-9._~+/=-]+["']?/gi, '$1[redigido]')
    .replace(new RegExp(`(["']?\\b${CHAVE_SEGREDO}["']?\\s*[:=]\\s*)(["'])(?:\\\\.|(?!\\2).)*\\2`, 'gi'),
      '$1$2[redigido]$2')
    .replace(new RegExp(`(["']?\\b${CHAVE_SEGREDO}["']?\\s*[:=]\\s*)[^\\s,;&\\]}"']+`, 'gi'),
      '$1[redigido]')
    .replace(/([a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:)[^@\s/]+@/gi, '$1[redigido]@');
}
function trechoDiagnostico(texto, maxLinhas = 80) {
  const linhas = redigirSegredos(texto).split('\n');
  return linhas.slice(-maxLinhas).join('\n');
}
// Todas as linhas FALHOU - de stdout E stderr, com contexto (3
// antes/depois de cada ocorrencia), onde quer que estejam: o tail de
// 80 linhas omitia a assercao quando ela ocorria cedo (CI 61536fb: so
// "1 teste(s) falharam" no log). Origem preservada em secao propria
// ([stdout]/[stderr]); intervalos sobrepostos fundidos POR ORIGEM
// (a mesma linha nos dois fluxos aparece nos dois); segredos redigidos
// antes de qualquer uso.
function extrairFalhasOrigem(texto, contexto = 3) {
  const linhas = redigirSegredos(texto).split('\n');
  const intervalos = [];
  linhas.forEach((linha, i) => {
    if (!/^FALHOU -/.test(linha.trim())) return;
    const ini = Math.max(0, i - contexto);
    const fim = Math.min(linhas.length - 1, i + contexto);
    const ultimo = intervalos[intervalos.length - 1];
    if (ultimo && ini <= ultimo[1] + 1) ultimo[1] = Math.max(ultimo[1], fim);
    else intervalos.push([ini, fim]);
  });
  return intervalos.map(([ini, fim]) => linhas.slice(ini, fim + 1).join('\n')).join('\n[...]\n');
}
function extrairFalhas(stdout, stderr) {
  const partes = [];
  for (const [origem, texto] of [['stdout', stdout], ['stderr', stderr]]) {
    const falhas = extrairFalhasOrigem(texto);
    if (falhas) partes.push(`[${origem}]\n${falhas}`);
  }
  return partes.join('\n[...]\n');
}
// Saida completa (redigida) em arquivo temporario de diagnostico, para
// inspecao pos-falha. Falha ao gravar NAO mascara a falha da suite:
// retorna o erro como nota, remove arquivo parcial se houver, e o
// assert de status segue valendo. `opcoes.escrever`/`opcoes.diretorio`
// existem para o teste simular falha de gravacao sem tocar no disco
// real; em producao vale o padrao (tmpdir + writeFileSync 0600).
function salvarDiagnostico(nome, r, opcoes = {}) {
  const diretorio = opcoes.diretorio || os.tmpdir();
  const escrever = opcoes.escrever || fs.writeFileSync;
  const arquivo = path.join(diretorio,
    `matopiba-backup-diagnostico-${nome}-${process.pid}-${Date.now()}.log`);
  try {
    escrever(arquivo,
      `suite=${nome} status=${r.status} sinal=${r.signal || '-'}\n`
      + `--- stdout completo ---\n${redigirSegredos(r.stdout)}\n`
      + `--- stderr completo ---\n${redigirSegredos(r.stderr)}\n`,
      { mode: 0o600 });
    return arquivo;
  } catch (err) {
    try { fs.rmSync(arquivo, { force: true }); } catch { /* nota abaixo vale */ }
    return `(diagnostico nao gravado: ${err.code || err.message})`;
  }
}
function diagnosticoSuite(nome, r, arquivo) {
  const falhas = extrairFalhas(r.stdout, r.stderr);
  const notaArquivo = !arquivo ? ''
    : arquivo.startsWith('(') ? `diagnostico: ${arquivo}\n`
      : `saida completa (redigida) em: ${arquivo}\n`;
  return `suite ${nome} falhou na imagem: status=${r.status} sinal=${r.signal || '-'}`
    + `${r.error ? ` erro=${redigirSegredos(r.error.code || r.error.message)}` : ''}\n`
    + notaArquivo
    + (falhas ? `--- linhas FALHOU - com contexto, por origem ---\n${falhas}\n`
      : '--- nenhuma linha FALHOU - na saida; vale o codigo de saida ---\n')
    + `--- stdout (ultimas linhas) ---\n${trechoDiagnostico(r.stdout)}\n`
    + `--- stderr (ultimas linhas) ---\n${trechoDiagnostico(r.stderr)}`;
}
// Status nao-zero e falha, com ou sem marcador FALHOU e mesmo com
// marcador SUITE_*_OK na saida; o diagnostico nunca transforma falha
// em sucesso, nem falha ao gravar o arquivo de diagnostico.
function exigirSucessoSuite(nome, r, opcoesDiagnostico) {
  if (r.status !== 0) {
    assert.fail(diagnosticoSuite(nome, r, salvarDiagnostico(nome, r, opcoesDiagnostico)));
  }
}
// Status 0 NAO dispensa o marcador da suite: sem SUITE_*_OK a suite
// reprova (cadeia && so emite o marcador apos sucesso real dela).
function exigirMarcadorSuite(nome, r, marcador) {
  assert.match(r.stdout || '', new RegExp(`^${marcador}$`, 'm'),
    `marcador ${marcador} ausente mesmo com status ${r.status}:\n${diagnosticoSuite(nome, r)}`);
}
// Limpeza dos temporarios de diagnostico criados PELOS TESTES (em falha
// real do gate o arquivo fica para inspecao pos-falha, de proposito).
// Snapshot antes/depois: remove no finally so os novos — inclusive o
// gerado via exigirSucessoSuite dentro de assert.throws — mesmo se o
// corpo falhar, preserva o erro original e prova que nenhum novo
// temporario restou. Preexistentes de outro processo nao sao tocados.
function listarDiagnosticosTmp() {
  try {
    return fs.readdirSync(os.tmpdir())
      .filter((n) => n.startsWith('matopiba-backup-diagnostico-')).sort();
  } catch { return []; }
}
function comLimpezaDiagnosticos(fn) {
  const antes = listarDiagnosticosTmp();
  let erroOriginal;
  try {
    fn();
  } catch (err) {
    erroOriginal = err;
  } finally {
    for (const nome of listarDiagnosticosTmp()) {
      if (!antes.includes(nome)) fs.rmSync(path.join(os.tmpdir(), nome), { force: true });
    }
  }
  const restantes = listarDiagnosticosTmp().filter((n) => !antes.includes(n));
  assert.deepEqual(restantes, [],
    `temporarios de diagnostico restantes apos limpeza: ${restantes.join(', ')}`);
  if (erroOriginal) throw erroOriginal;
}
function exigirMarcadoresSuites(saida) {
  let pos = -1;
  for (const marcador of MARCADORES_SUITES) {
    const i = saida.search(new RegExp(`^${marcador}$`, 'm'));
    assert.ok(i > pos,
      `marcador ${marcador} ausente/fora de ordem na saida das suites na imagem:\n${redigirSegredos(saida)}`);
    pos = i;
  }
}

test('backup: script v2 do Storage sintetico isolado (logs/reconciliacao/pisos/restore)', () => {
  const tmpAntes = fs.readdirSync(os.tmpdir())
    .filter((n) => n.startsWith('matopiba-gate-suite-') || n.startsWith('matopiba-backup-v2-teste-'));
  const out = rodar(process.execPath, ['infra/backup/test-storage-backup.mjs']);
  assert.match(out, /TOTAL \d+ pass \/ 0 fail/);
  assert.match(out, /PASS ID de log nao e hash puro/);
  assert.match(out, /PASS restore idempotente/);
  // Nenhum temporario novo da suite restou no TMPDIR do hospedeiro.
  const tmpDepois = fs.readdirSync(os.tmpdir())
    .filter((n) => n.startsWith('matopiba-gate-suite-') || n.startsWith('matopiba-backup-v2-teste-'));
  assert.deepEqual(tmpDepois.filter((n) => !tmpAntes.includes(n)), [],
    'temporario da suite de Storage vazou para o TMPDIR');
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
    + ' && for p in age rclone curl ca-certificates nodejs; do awk -v p="$p" '
    + '\'BEGIN{RS=""} {nome="";ver="";n=split($0,l,"\\n");'
    + 'for(i=1;i<=n;i++){if(l[i]~/^P:/)nome=substr(l[i],3);'
    + 'if(l[i]~/^V:/)ver=substr(l[i],3)}'
    + 'if(nome==p)print "instalado:"nome"="ver}\' /lib/apk/db/installed; done'
    + ' && echo imagem-ok'],
    { env, timeout: 120000, encoding: 'utf8' });
  t.diagnostic(`verificacoes dentro da imagem:\n${out.trim()}`);
  assert.match(out, /rclone v/);
  assert.match(out, /imagem-ok/);
  // Pins coerentes: as versoes dentro da imagem tem de ser as pinadas no
  // Dockerfile (base por digest + apk exato). Drift = falha, nao aviso.
  const dockerfile = fs.readFileSync(path.join(repo, 'infra/backup/Dockerfile'), 'utf8');
  assert.match(dockerfile, /FROM postgres:17-alpine@sha256:[0-9a-f]{64}/,
    'base sem pin de digest no Dockerfile');
  // Fronteira exata via /lib/apk/db/installed (conferirPins acima):
  // os 5 pins conferidos, nao so node/rclone/age.
  conferirPins(out, dockerfile);
  t.diagnostic(`pins conferidos na imagem:\n${out.split('\n').filter((l) => l.startsWith('instalado:')).join('\n')}`);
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
  // Uma suite por container, sem rede (fixture/stubs nao precisam) e
  // com HOME/TMPDIR explicitos: ambiente deterministico e falha
  // atribuivel a suite certa, com stdout+stderr no diagnostico.
  const definicoes = [
    ['storage', 'node /opt/backup-testes/test-storage-backup.mjs', 'SUITE_STORAGE_OK'],
    ['backup', 'sh /opt/backup-testes/test-backup.sh', 'SUITE_BACKUP_OK'],
    ['restore', 'sh /opt/backup-testes/test-restore.sh', 'SUITE_RESTORE_OK'],
  ];
  let suites = '';
  for (const [nome, comando, marcador] of definicoes) {
    const r = spawnSync('docker', ['run', '--rm', '--pull=never', '--network', 'none',
      '-e', 'HOME=/root', '-e', 'TMPDIR=/tmp',
      '-v', `${path.join(repo, 'infra/backup')}:/opt/backup-testes:ro`,
      '--entrypoint', 'sh', 'matopiba-backup-ci:local', '-c',
      `${comando} && echo ${marcador}`],
      { env, timeout: 300000, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
    exigirSucessoSuite(nome, r);
    exigirMarcadorSuite(nome, r, marcador);
    suites += `${r.stdout}\n`;
  }
  suites += 'suites-na-imagem-ok\n';
  t.diagnostic(`suites dentro da imagem (resumo):\n${suites.trim().split('\n').filter((l) => /TOTAL|todos os testes|SUITE_|suites-na-imagem/.test(l)).join('\n')}`);
  exigirMarcadoresSuites(suites);
  assert.match(suites, /TOTAL \d+ pass \/ 0 fail/);
  assert.ok((suites.match(/todos os testes passaram/g) || []).length >= 2,
    `resumos das suites shell ausentes na imagem:\n${redigirSegredos(suites)}`);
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
      // Item YAML: aspas simples/duplas/nenhuma e comentario final fora
      // das aspas nao fazem parte do caminho.
      let item = texto.slice(2).trim();
      const citado = item.match(/^'([^']*)'|^"([^"]*)"/);
      if (citado) item = citado[1] ?? citado[2];
      else item = item.replace(/\s+#.*$/, '').trim();
      paths.push(item);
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
  // O workflow real usa aspas SIMPLES em infra/backup/** e duplas em
  // backend/** (head dafefda): a mutacao tem de comentar a linha real,
  // qualquer que seja o estilo de aspas — mutacao que nao casa com o
  // arquivo nao prova nada (foi a falha 2 do CI).
  const linhaInfra = /^(\s*)- (['"])infra\/backup\/\*\*\2\s*$/gm;
  assert.equal((wf.match(linhaInfra) || []).length, 2,
    'esperadas 2 linhas reais de infra/backup/** no workflow');
  const mutado = wf.replace(linhaInfra, '$1# - infra/backup/** (comentado)');
  assert.ok(!pathsDoEvento(mutado, 'pull_request').includes('infra/backup/**'),
    `comentario contou como path em pull_request: ${JSON.stringify(pathsDoEvento(mutado, 'pull_request'))}`);
  assert.ok(!pathsDoEvento(mutado, 'push').includes('infra/backup/**'),
    `comentario contou como path em push: ${JSON.stringify(pathsDoEvento(mutado, 'push'))}`);
  // Variantes de estilo: aspas duplas, simples e sem aspas sao lidas;
  // item comentado em qualquer estilo e ignorado.
  for (const estilo of ['"infra/backup/**"', "'infra/backup/**'", 'infra/backup/**']) {
    const variante = wf.replace(linhaInfra, `$1- ${estilo}`);
    assert.ok(pathsDoEvento(variante, 'pull_request').includes('infra/backup/**'), estilo);
    assert.ok(pathsDoEvento(variante, 'push').includes('infra/backup/**'), estilo);
    const comentada = wf.replace(linhaInfra, `$1# - ${estilo}`);
    assert.ok(!pathsDoEvento(comentada, 'pull_request').includes('infra/backup/**'), `# ${estilo}`);
    assert.ok(!pathsDoEvento(comentada, 'push').includes('infra/backup/**'), `# ${estilo}`);
  }
});

// Pins: igualdade exata com revisao -rN. Fixture no formato emitido
// pelo gate a partir de /lib/apk/db/installed. Versao parecida,
// revisao diferente e pacote ausente reprovam; descricao estilo
// `apk info -v` (sem versao) nao satisfaz.
test('backup: conferencia de pins reprova versao parecida/ausente', () => {
  const dockerfile = fs.readFileSync(path.join(repo, 'infra/backup/Dockerfile'), 'utf8');
  const exata = PACOTES_PINADOS.map((pkg) => {
    const pin = dockerfile.match(new RegExp(`(?:^|\\s)${pkg}=([0-9][^\\s]*)`, 'm'))[1];
    return `instalado:${pkg}=${pin}`;
  }).join('\n') + '\n';
  conferirPins(exata, dockerfile);
  assert.throws(() => conferirPins(exata.replace('nodejs=26.15.1-r0', 'nodejs=26.15.10-r0'), dockerfile),
    /nodejs/, 'prefixo parecido tinha de reprovar');
  assert.throws(() => conferirPins(exata.replace('age=1.4.0-r0', 'age=1.4.0-r1'), dockerfile),
    /age/, 'revisao -r1 x pin -r0 tinha de reprovar');
  assert.throws(() => conferirPins(exata.replace(/^instalado:rclone=.*\n/m, ''), dockerfile),
    /rclone/, 'pacote ausente tinha de reprovar');
  assert.throws(() => conferirPins('nodejs-26.15.1-r0 JavaScript runtime\n', dockerfile),
    /age/, 'descricao sem formato instalado: nao satisfaz');
  // O gate nao pode voltar ao formato instavel do apk info -v.
  const fonte = fs.readFileSync(__filename, 'utf8');
  assert.ok(fonte.includes('/lib/apk/db/installed'));
  assert.ok(!fonte.includes("' && apk" + ' info'), 'gate nao pode conferir pins via apk info');
});

// Marcadores das suites na imagem: cada marcador vem depois da sua
// suite na cadeia && (so emite se ela passar) e a ausencia de qualquer
// um reprova — mesmo com TOTAL e suites-na-imagem-ok presentes.
test('backup: marcadores individuais das suites na imagem sao exigidos', () => {
  const fonte = fs.readFileSync(__filename, 'utf8');
  const cadeia = [
    "'storage', 'node /opt/backup-testes/test-storage-backup.mjs', 'SUITE_STORAGE_OK'",
    "'backup', 'sh /opt/backup-testes/test-backup.sh', 'SUITE_BACKUP_OK'",
    "'restore', 'sh /opt/backup-testes/test-restore.sh', 'SUITE_RESTORE_OK'",
  ];
  // Marcador so apos sucesso da suite (&&) e container sem rede.
  assert.ok(fonte.includes('`${comando} && echo ${marcador}`'));
  assert.ok(fonte.includes("'--network', 'none'"));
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

// Diagnostico de falha nomeia suite/status e traz stdout+stderr
// truncados, sem vazar segredo aparente (falha opaca do CI 96ce3de).
test('backup: diagnostico de suite na imagem nomeia falha e redige segredo', () => {
  const d = diagnosticoSuite('storage', {
    status: 1, signal: null,
    stdout: 'PASS a\nFAIL check x\n', stderr: 'ERRO esperado\nsenha=segredo-teste\n',
  });
  assert.match(d, /suite storage falhou na imagem: status=1/);
  assert.match(d, /FAIL check x/);
  assert.match(d, /ERRO esperado/);
  assert.ok(!d.includes('segredo-teste'), 'segredo vazou no diagnostico');
  const longo = diagnosticoSuite('backup', {
    status: null, signal: 'SIGKILL',
    stdout: 'linha\n'.repeat(200), stderr: 'erro\n'.repeat(200),
  });
  assert.match(longo, /sinal=SIGKILL/);
  assert.ok(longo.split('\n').length < 180, 'diagnostico sem truncamento dos dois fluxos');
});

// Redacao reforcada: cada forma com valor sintetico proprio tem de
// sumir do diagnostico impresso E do arquivo gravado; texto sem segredo
// (token ausente, autor, chave primaria) nao e mutilado.
test('backup: redacao cobre api_key, Bearer e valores entre aspas', () => {
  comLimpezaDiagnosticos(() => {
    const casos = [
      'api_key=VALOR-API-1', 'API-KEY: VALOR-API-2', 'apikey=VALOR-API-3',
      'apiKey: VALOR-API-4', '"api_key": "VALOR-API-5"', "'api-key': 'VALOR-API-6'",
      'x-api-key: VALOR-API-7', '"api key"=VALOR-API-8',
      'Authorization: Bearer VALOR-BEARER-1', 'authorization=bearer VALOR-BEARER-2',
      '"Authorization": "Bearer VALOR-BEARER-3"', 'Authorization: Basic VALOR-BASIC-1',
      'cabecalho Bearer VALOR-BEARER-4 solto',
      'password="VALOR COM ESPACOS 1"', "senha='VALOR COM ESPACOS 2'",
      '"password": "VALOR-JSON-1"', "'token': 'VALOR-JSON-2'", 'secret = "VALOR-ASPAS-1"',
      'senha=VALOR-SENHA-1', 'token: VALOR-TOKEN-1', 'chave=VALOR-CHAVE-1',
      'access_token=VALOR-ACCESS-1', 'client_secret=VALOR-CLIENT-1',
      'postgres://usuario:VALOR-URL-1@db.exemplo:5432/base',
    ];
    const r = {
      status: 1, signal: null,
      stdout: `FALHOU - redacao\n${casos.join('\n')}\n`,
      stderr: `${casos.join('\n')}\ntoken ausente\nautor=fulano\nchave primaria=123\n`,
    };
    const valores = casos.join(' ').match(/VALOR[-\w ]*?\d/g) || [];
    assert.ok(valores.length >= casos.length, 'fixture de redacao incompleta');
    const d = diagnosticoSuite('backup', r, salvarDiagnostico('backup', r));
    for (const valor of valores) {
      assert.ok(!d.includes(valor.trim()), `segredo sintetico vazou no diagnostico: ${valor}`);
    }
    assert.match(d, /api_key=\[redigido\]/);
    assert.match(d, /Authorization: Bearer \[redigido\]/);
    assert.match(d, /password="\[redigido\]"/);
    assert.match(d, /token ausente/);
    assert.match(d, /autor=fulano/);
    assert.match(d, /chave primaria=123/);
    // Arquivo gravado: mesma redacao, saida completa presente.
    const arquivo = salvarDiagnostico('backup', r);
    const conteudo = fs.readFileSync(arquivo, 'utf8');
    for (const valor of valores) {
      assert.ok(!conteudo.includes(valor.trim()), `segredo sintetico vazou no arquivo: ${valor}`);
    }
    assert.match(conteudo, /FALHOU - redacao/);
    assert.match(conteudo, /--- stderr completo ---/);
  });
});

// Regressao CI 61536fb: FALHOU cedo + >80 linhas depois sumia no tail.
// O diagnostico tem de nomear a assercao com contexto nos DOIS fluxos,
// preservar origem/codigo, gravar a saida completa redigida, nunca
// virar sucesso e nao deixar temporario dos testes para tras.
test('backup: diagnostico preserva FALHOU cedo, stderr, codigo e arquivo', () => {
  comLimpezaDiagnosticos(() => {
    const stdout = 'ok - antes\nFALHOU - cenario x: esperado 1 real 2\nok - depois\n'
      + 'ok - enchimento\n'.repeat(120) + '1 teste(s) falharam\n';
    const stderr = 'aviso antes\nFALHOU - cenario y no stderr\naviso depois\n'
      + 'ruido\n'.repeat(120) + 'erro real\ntoken=segredo-teste\n';
    const r = { status: 1, signal: null, stdout, stderr };
    const d = diagnosticoSuite('backup', r);
    assert.match(d, /\[stdout\]\nok - antes\nFALHOU - cenario x: esperado 1 real 2\nok - depois/);
    assert.match(d, /\[stderr\]\naviso antes\nFALHOU - cenario y no stderr\naviso depois/);
    assert.match(d, /status=1/);
    assert.match(d, /erro real/);
    assert.ok(!d.includes('segredo-teste'), 'segredo vazou no diagnostico');
    // Intervalos sobrepostos fundidos por origem; distantes separados
    // por [...]; mesma linha nos dois fluxos aparece uma vez em cada.
    const fundido = extrairFalhas(
      'a\nFALHOU - um\nb\nFALHOU - dois\nc\nd\ne\nf\ng\nh\ni\nj\nFALHOU - tres\nk\n',
      'x\nFALHOU - um\ny\n');
    assert.equal((fundido.match(/FALHOU - um/g) || []).length, 2, fundido);
    assert.equal((fundido.match(/FALHOU - dois/g) || []).length, 1, fundido);
    assert.match(fundido, /FALHOU - dois\nc\nd\ne\n\[\.\.\.\]\nh\ni\nj\nFALHOU - tres\nk/);
    assert.match(fundido, /\[\.\.\.\]\n\[stderr\]\nx\nFALHOU - um\ny/);
    // Arquivo temporario com saida completa redigida (limpo pelo helper).
    const arquivo = salvarDiagnostico('backup', r);
    const conteudo = fs.readFileSync(arquivo, 'utf8');
    assert.match(conteudo, /FALHOU - cenario x/);
    assert.match(conteudo, /FALHOU - cenario y no stderr/);
    assert.match(conteudo, /1 teste\(s\) falharam/);
    assert.match(conteudo, /erro real/);
    assert.ok(!conteudo.includes('segredo-teste'), 'segredo vazou no arquivo');
    // Diagnostico nao transforma falha em sucesso — nem com marcador
    // SUITE_*_OK na saida, nem sem linha FALHOU.
    assert.throws(() => exigirSucessoSuite('backup', r), /FALHOU - cenario x/);
    const comMarcador = { status: 2, signal: null, stdout: 'SUITE_BACKUP_OK\n', stderr: '' };
    assert.throws(() => exigirSucessoSuite('backup', comMarcador), /status=2/);
    const semMarcador = { status: 3, signal: null, stdout: 'ok - tudo\n', stderr: 'quebrou\n' };
    assert.match(diagnosticoSuite('restore', semMarcador), /nenhuma linha FALHOU/);
    assert.throws(() => exigirSucessoSuite('restore', semMarcador), /status=3/);
    // Sucesso continua sucesso, mas status 0 nao dispensa o marcador.
    exigirSucessoSuite('restore', { status: 0, signal: null, stdout: '', stderr: '' });
    assert.throws(
      () => exigirMarcadorSuite('backup', { status: 0, signal: null, stdout: 'ok\n', stderr: '' },
        'SUITE_BACKUP_OK'),
      /marcador SUITE_BACKUP_OK ausente mesmo com status 0/);
    exigirMarcadorSuite('backup',
      { status: 0, signal: null, stdout: 'ok\nSUITE_BACKUP_OK\n', stderr: '' }, 'SUITE_BACKUP_OK');
  });
});

// Falha ao gravar o diagnostico (simulada) vira nota, nao mascara o
// status original nem vira sucesso; arquivo parcial e removido. E a
// limpeza dos testes vale mesmo quando o corpo falha (try/finally):
// o temporario gerado por exigirSucessoSuite dentro do assert.throws
// nao resta, e o erro original e preservado.
test('backup: falha ao gravar diagnostico nao mascara status e limpeza vale em falha', () => {
  const r = {
    status: 1, signal: null,
    stdout: 'FALHOU - cenario z\n', stderr: 'erro real\n',
  };
  const escreverFalha = () => {
    const err = new Error('sem permissao sintetica'); err.code = 'EACCES'; throw err;
  };
  comLimpezaDiagnosticos(() => {
    assert.match(salvarDiagnostico('backup', r, { escrever: escreverFalha }),
      /\(diagnostico nao gravado: EACCES\)/);
    assert.throws(() => exigirSucessoSuite('backup', r, { escrever: escreverFalha }),
      /status=1[\s\S]*diagnostico nao gravado: EACCES[\s\S]*FALHOU - cenario z/);
    // Gravacao parcial que depois falha: arquivo parcial removido.
    const escreverParcial = (arquivo, conteudo, opcoes) => {
      fs.writeFileSync(arquivo, conteudo, opcoes);
      const err = new Error('disco cheio sintetico'); err.code = 'ENOSPC'; throw err;
    };
    assert.match(salvarDiagnostico('backup', r, { escrever: escreverParcial }),
      /\(diagnostico nao gravado: ENOSPC\)/);
  });
  // Corpo que falha de proposito apos gerar temporario via
  // exigirSucessoSuite: erro original sobe e nenhum temporario resta.
  const antes = listarDiagnosticosTmp();
  assert.throws(() => comLimpezaDiagnosticos(() => {
    assert.throws(() => exigirSucessoSuite('backup', r), /FALHOU - cenario z/);
    throw new Error('falha proposital do corpo');
  }), /falha proposital do corpo/);
  assert.deepEqual(listarDiagnosticosTmp(), antes,
    'temporario restou apos falha do corpo do teste');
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
  assert.ok(!fs.existsSync(binVazio), 'diretorio temporario sem-docker restou');
});
