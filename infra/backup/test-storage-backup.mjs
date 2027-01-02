#!/usr/bin/env node
// Testes sintéticos ISOLADOS do script v2 de backup do Storage.
// Sem rede: fixture local + recusas que ocorrem antes de qualquer chamada.
// NÃO prova backup de produção nem a Storage API real.
// Uso: node infra/backup/test-storage-backup.mjs
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
const modulo = await import(pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), 'storage-backup.mjs')).href);

const script = path.join(path.dirname(fileURLToPath(import.meta.url)),
  'storage-backup.mjs');
const REF_PROD = 'rjahjogidyndphdxevom';
const REF_DESC = 'abcdefghijklmnopqrst'; // ref descartável fictício (20 chars)
const raiz = mkdtempSync(path.join(tmpdir(), 'matopiba-backup-v2-teste-'));
let pass = 0, fail = 0;
function check(nome, cond) {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${nome}`);
  cond ? pass++ : fail++;
}
function rodar(args, env = {}) {
  const base = { ...process.env };
  for (const k of Object.keys(base)) {
    if (k.startsWith('MATOPIBA_') || k.startsWith('SUPABASE_')) delete base[k];
  }
  try {
    const out = execFileSync('node', [script, ...args],
      { env: { ...base, ...env }, encoding: 'utf8' });
    return { code: 0, out };
  } catch (e) {
    return { code: e.status, out: `${e.stdout || ''}${e.stderr || ''}` };
  }
}
try {
  // Fixture: 2 buckets, 3 objetos (um aninhado).
  const fx = path.join(raiz, 'fixture');
  mkdirSync(path.join(fx, 'comprovantes', 'avatars', 'u1'), { recursive: true });
  mkdirSync(path.join(fx, 'avatars'), { recursive: true });
  writeFileSync(path.join(fx, 'comprovantes', 'doc1.pdf'), Buffer.alloc(100, 1));
  writeFileSync(path.join(fx, 'comprovantes', 'avatars', 'u1', 'foto.jpg'), Buffer.alloc(50, 2));
  writeFileSync(path.join(fx, 'avatars', 'a.png'), Buffer.alloc(25, 3));

  const dry = rodar(['--fixture', fx]);
  check('dry-run fixture rotula bytes_listagem=175',
    dry.code === 0 && JSON.parse(dry.out).bytes_listagem === 175);
  check('dry-run sem nome de bucket/objeto no log',
    !dry.out.includes('comprovantes') && !dry.out.includes('avatars')
    && !dry.out.includes('doc1.pdf') && dry.out.includes('bucket_'));

  const q3 = path.join(raiz, 'q3.json');
  writeFileSync(q3, JSON.stringify({ total_usuarios: 10, data_url: 2 }));
  const dest = path.join(raiz, 'backup');
  const apply = rodar(['--fixture', fx, '--apply', '--dest', dest, '--q3-json', q3]);
  const applyJson = apply.code === 0 ? JSON.parse(apply.out) : {};
  check('apply fixture bytes_baixados=175 (conteúdo real)',
    applyJson.bytes_baixados === 175 && applyJson.objetos === 3);
  check('apply sem bucket/caminho/destino no log',
    !apply.out.includes('comprovantes') && !apply.out.includes('doc1.pdf')
    && !apply.out.includes(dest));
  const manifest = JSON.parse(readFileSync(path.join(dest, 'manifest.json'), 'utf8'));
  check('manifesto v2: schema+totais+config bucket+data_url Q3',
    manifest.schema.endsWith('/v2') && manifest.totais.bytes_baixados === 175
    && 'file_size_limit' in manifest.buckets[0]
    && manifest.fora_do_storage.usuarios_foto_url_data_url.status === 'inventario_q3_anexado'
    && manifest.fora_do_storage.usuarios_foto_url_data_url.contagens.data_url === 2);
  check('verify íntegro passa', rodar(['--verify', dest]).code === 0);

  // Sem Q3: pendência explícita, nunca silêncio.
  const dest2 = path.join(raiz, 'backup2');
  rodar(['--fixture', fx, '--apply', '--dest', dest2]);
  const m2 = JSON.parse(readFileSync(path.join(dest2, 'manifest.json'), 'utf8'));
  check('sem Q3 manifesto marca data_url pendente',
    m2.fora_do_storage.usuarios_foto_url_data_url.status === 'pendente_inventario_q3');

  // Extra no destino e na raiz: verify detecta.
  writeFileSync(path.join(dest, 'objetos', 'comprovantes', 'SENTINELA-EXTRA.bin'), 'x');
  const vExtra = rodar(['--verify', dest]);
  check('verify detecta arquivo extra fora do manifesto',
    vExtra.code === 1 && vExtra.out.includes('extra fora do manifesto'));
  check('verify extra sem nome/caminho no log',
    !vExtra.out.includes('SENTINELA-EXTRA') && !vExtra.out.includes('comprovantes'));
  rmSync(path.join(dest, 'objetos', 'comprovantes', 'SENTINELA-EXTRA.bin'));
  writeFileSync(path.join(dest, 'solto.txt'), 'x');
  check('verify detecta item extra na raiz', rodar(['--verify', dest]).code === 1);
  rmSync(path.join(dest, 'solto.txt'));

  // Duplicado no manifesto (com sha refeito): verify detecta.
  const mDup = JSON.parse(readFileSync(path.join(dest2, 'manifest.json'), 'utf8'));
  mDup.objetos.push(mDup.objetos[0]);
  const rawDup = Buffer.from(JSON.stringify(mDup, null, 2) + '\n');
  writeFileSync(path.join(dest2, 'manifest.json'), rawDup);
  writeFileSync(path.join(dest2, 'manifest.sha256'),
    `${createHash('sha256').update(rawDup).digest('hex')}  manifest.json\n`);
  check('verify detecta duplicado no manifesto',
    rodar(['--verify', dest2]).out.includes('duplicado no manifesto'));

  // Restore em produção com OUTRO bucket: recusado pelo ref (o furo v1).
  const rProd = rodar(['--restore', '--from', dest, '--target-bucket', 'documentos'], {
    SUPABASE_URL: `https://${REF_PROD}.supabase.co`,
    MATOPIBA_RESTORE_PROJECT_REF: REF_PROD,
    MATOPIBA_RESTORE_CONFIRM: `${REF_PROD}:documentos`,
  });
  check('restore URL produção + bucket documentos RECUSADO',
    rProd.code === 2 && rProd.out.includes('produção não é alvo'));
  const rProd2 = rodar(['--restore', '--from', dest, '--target-bucket', 'documentos'], {
    SUPABASE_URL: `https://${REF_PROD}.supabase.co`,
    MATOPIBA_RESTORE_PROJECT_REF: REF_DESC,
    MATOPIBA_RESTORE_CONFIRM: `${REF_DESC}:documentos`,
  });
  check('restore URL produção disfarçado de descartável RECUSADO', rProd2.code === 2);
  const rMismatch = rodar(['--restore', '--from', dest, '--target-bucket', 'restore-teste'], {
    SUPABASE_URL: `https://${REF_DESC}.supabase.co`,
    MATOPIBA_RESTORE_PROJECT_REF: 'tsrqponmlkjihgfedcba',
    MATOPIBA_RESTORE_CONFIRM: 'tsrqponmlkjihgfedcba:restore-teste',
  });
  check('restore ref URL != ref declarado RECUSADO', rMismatch.code === 2);
  const rConfirmVelha = rodar(['--restore', '--from', dest, '--target-bucket', 'restore-teste',
    '--fixture', path.join(raiz, 'sink')], {
    SUPABASE_URL: `https://${REF_DESC}.supabase.co`,
    MATOPIBA_RESTORE_PROJECT_REF: REF_DESC,
    MATOPIBA_RESTORE_CONFIRM: 'restore-teste', // formato v1, sem ref
  });
  check('restore confirmação antiga (só bucket) RECUSADA', rConfirmVelha.code === 2);

  // Restore sintético válido em destino local descartável.
  const sink = path.join(raiz, 'sink');
  mkdirSync(sink, { recursive: true });
  const rOk = rodar(['--restore', '--from', dest, '--target-bucket', 'restore-teste',
    '--fixture', sink], {
    SUPABASE_URL: `https://${REF_DESC}.supabase.co`,
    MATOPIBA_RESTORE_PROJECT_REF: REF_DESC,
    MATOPIBA_RESTORE_CONFIRM: `${REF_DESC}:restore-teste`,
  });
  check('restore sintético descartável confere 3/3',
    rOk.code === 0 && JSON.parse(rOk.out).conferidos === 3);
  check('restore sem nome de bucket/objeto no log',
    !rOk.out.includes('restore-teste') && !rOk.out.includes('comprovantes')
    && !rOk.out.includes('doc1.pdf'));
  const rIdem = rodar(['--restore', '--from', dest, '--target-bucket', 'restore-teste',
    '--fixture', sink], {
    SUPABASE_URL: `https://${REF_DESC}.supabase.co`,
    MATOPIBA_RESTORE_PROJECT_REF: REF_DESC,
    MATOPIBA_RESTORE_CONFIRM: `${REF_DESC}:restore-teste`,
  });
  const rIdemJson = rIdem.code === 0 ? JSON.parse(rIdem.out) : {};
  check('restore idempotente: 2a vez mantem 3, envia 0',
    rIdemJson.ja_existentes === 3 && rIdemJson.enviados === 0);
  // Bucket-alvo publico: recusado.
  const sinkPub = path.join(raiz, 'sink-publico');
  mkdirSync(sinkPub, { recursive: true });
  writeFileSync(path.join(sinkPub, 'buckets.json'),
    JSON.stringify([{ id: 'restore-publico', public: true }]));
  const rPub = rodar(['--restore', '--from', dest, '--target-bucket', 'restore-publico',
    '--fixture', sinkPub], {
    SUPABASE_URL: `https://${REF_DESC}.supabase.co`,
    MATOPIBA_RESTORE_PROJECT_REF: REF_DESC,
    MATOPIBA_RESTORE_CONFIRM: `${REF_DESC}:restore-publico`,
  });
  check('restore em bucket publico RECUSADO sem nome no log',
    rPub.code === 2 && rPub.out.includes('público')
    && !rPub.out.includes('restore-publico'));
  // Ja existente divergente: aborta sem sobrescrever e sem nome no log.
  const sinkDiv = path.join(raiz, 'sink-divergente');
  mkdirSync(path.join(sinkDiv, 'restore-teste', 'comprovantes'), { recursive: true });
  writeFileSync(path.join(sinkDiv, 'restore-teste', 'comprovantes', 'doc1.pdf'),
    Buffer.alloc(100, 9));
  const rDiv = rodar(['--restore', '--from', dest, '--target-bucket', 'restore-teste',
    '--fixture', sinkDiv], {
    SUPABASE_URL: `https://${REF_DESC}.supabase.co`,
    MATOPIBA_RESTORE_PROJECT_REF: REF_DESC,
    MATOPIBA_RESTORE_CONFIRM: `${REF_DESC}:restore-teste`,
  });
  check('restore divergente existente RECUSADO sem nome no log',
    rDiv.code === 2 && rDiv.out.includes('divergente')
    && !rDiv.out.includes('doc1.pdf') && !rDiv.out.includes('comprovantes'));

  // Backup real: projeto errado e confirmação sem ref recusam antes da rede.
  const aErrado = rodar(['--apply', '--dest', path.join(raiz, 'x')], {
    SUPABASE_URL: `https://${REF_DESC}.supabase.co`,
    MATOPIBA_BACKUP_CONFIRM: `backup-storage-producao:${REF_PROD}`,
  });
  check('apply em projeto != produção RECUSADO', aErrado.code === 2);
  const aSemRef = rodar(['--apply', '--dest', path.join(raiz, 'y')], {
    SUPABASE_URL: `https://${REF_PROD}.supabase.co`,
    MATOPIBA_BACKUP_CONFIRM: 'backup-storage-producao', // formato v1
  });
  check('apply confirmação v1 sem ref RECUSADA (antes da rede)', aSemRef.code === 2);
  const urlCustom = rodar(['--apply', '--dest', path.join(raiz, 'z')], {
    SUPABASE_URL: 'https://exemplo.com',
    MATOPIBA_BACKUP_CONFIRM: `backup-storage-producao:${REF_PROD}`,
  });
  check('apply domínio custom RECUSADO (fail-closed)', urlCustom.code === 2);

  // Coleta vazia (chave sem visibilidade): recusada; escape explícito passa.
  const fxVazia = path.join(raiz, 'fixture-vazia');
  mkdirSync(fxVazia, { recursive: true });
  const vazia = rodar(['--fixture', fxVazia, '--apply', '--dest', path.join(raiz, 'bv')]);
  check('apply fixture vazia RECUSADO (piso anti-vazio)',
    vazia.code === 2 && vazia.out.includes('coleta vazia recusada'));
  const vaziaSoAllow = rodar(['--fixture', fxVazia, '--apply', '--dest', path.join(raiz, 'bv1')],
    { MATOPIBA_BACKUP_ALLOW_EMPTY: 'true' });
  check('apply vazio so com ALLOW_EMPTY (sem confirmacao independente) RECUSADO',
    vaziaSoAllow.code === 2);
  const vaziaSoConfirm = rodar(['--fixture', fxVazia, '--apply', '--dest', path.join(raiz, 'bv1b')],
    { MATOPIBA_BACKUP_ALLOW_EMPTY_CONFIRM: 'coleta-vazia-autorizada:fixture-sintetica' });
  check('apply vazio so com confirmacao (sem ALLOW_EMPTY) RECUSADO',
    vaziaSoConfirm.code === 2);
  const vaziaOk = rodar(['--fixture', fxVazia, '--apply', '--dest', path.join(raiz, 'bv2')],
    { MATOPIBA_BACKUP_ALLOW_EMPTY: 'true',
      MATOPIBA_BACKUP_ALLOW_EMPTY_CONFIRM: 'coleta-vazia-autorizada:fixture-sintetica' });
  check('apply vazio com dupla autorizacao passa e marca manifesto',
    vaziaOk.code === 0 && JSON.parse(vaziaOk.out).vazio_autorizado === true
    && JSON.parse(readFileSync(path.join(raiz, 'bv2', 'manifest.json'), 'utf8')).piso.vazio_autorizado === true);
  check('verify de vazio autorizado passa',
    rodar(['--verify', path.join(raiz, 'bv2')]).code === 0);
  mkdirSync(path.join(dest, 'objetos', 'comprovantes', 'vazia'), { recursive: true });
  check('verify detecta diretório extra vazio', rodar(['--verify', dest]).code === 1);
  rmSync(path.join(dest, 'objetos', 'comprovantes', 'vazia'), { recursive: true });


  // ── Logs sem sentinela: caminho invalido, link quebrado, adulteracao ──
  const fxBad = path.join(raiz, 'fixture-invalida');
  mkdirSync(path.join(fxBad, 'comprovantes'), { recursive: true });
  writeFileSync(path.join(fxBad, 'comprovantes', 'SENTINELA\\evil.pdf'), 'x');
  const rBad = rodar(['--fixture', fxBad, '--apply', '--dest', path.join(raiz, 'bbad')]);
  check('path invalido recusado sem sentinela/bucket no log',
    rBad.code === 2 && !rBad.out.includes('SENTINELA')
    && !rBad.out.includes('comprovantes') && rBad.out.includes('obj_'));
  const fxLink = path.join(raiz, 'fixture-link');
  mkdirSync(path.join(fxLink, 'comprovantes'), { recursive: true });
  symlinkSync(path.join(raiz, 'SENTINELA-ALVO-inexistente'),
    path.join(fxLink, 'comprovantes', 'link.pdf'));
  const rLink = rodar(['--fixture', fxLink, '--apply', '--dest', path.join(raiz, 'blink')]);
  check('falha de leitura/listagem sem sentinela/caminho no log',
    rLink.code === 2 && !rLink.out.includes('SENTINELA')
    && !rLink.out.includes('link.pdf') && !rLink.out.includes(fxLink));

  const dest3 = path.join(raiz, 'backup3');
  rodar(['--fixture', fx, '--apply', '--dest', dest3]);
  const alvoObj = path.join(dest3, 'objetos', 'comprovantes', 'doc1.pdf');
  writeFileSync(alvoObj, Buffer.alloc(100, 7)); // mesmo tamanho, hash diverge
  const vHash = rodar(['--verify', dest3]);
  check('verify sha divergente sem nome no log',
    vHash.code === 1 && vHash.out.includes('sha256 diverge')
    && !vHash.out.includes('doc1.pdf') && !vHash.out.includes('comprovantes'));
  rmSync(alvoObj);
  const vAusente = rodar(['--verify', dest3]);
  check('verify ausente sem nome no log',
    vAusente.code === 1 && vAusente.out.includes('ausente')
    && !vAusente.out.includes('doc1.pdf'));
  // Totais adulterados com sha do manifesto refeito: verify detecta.
  const dest4 = path.join(raiz, 'backup4');
  rodar(['--fixture', fx, '--apply', '--dest', dest4]);
  const mTot = JSON.parse(readFileSync(path.join(dest4, 'manifest.json'), 'utf8'));
  mTot.totais.objetos = 99;
  const rawTot = Buffer.from(JSON.stringify(mTot, null, 2) + '\n');
  writeFileSync(path.join(dest4, 'manifest.json'), rawTot);
  writeFileSync(path.join(dest4, 'manifest.sha256'),
    `${createHash('sha256').update(rawTot).digest('hex')}  manifest.json\n`);
  check('verify detecta totais adulterados',
    rodar(['--verify', dest4]).out.includes('totais'));
  // Manifesto adulterado sem refazer sha: recusado.
  const dest5 = path.join(raiz, 'backup5');
  rodar(['--fixture', fx, '--apply', '--dest', dest5]);
  writeFileSync(path.join(dest5, 'manifest.json'), '{"adulterado":true}\n');
  check('verify manifesto adulterado recusado',
    rodar(['--verify', dest5]).code === 2);

  // ── Pisos: minimo absoluto e queda brusca vs manifesto anterior ──
  const rMin = rodar(['--fixture', fx, '--apply', '--dest', path.join(raiz, 'bmin')],
    { MATOPIBA_BACKUP_MIN_OBJECTS: '10' });
  check('piso minimo de objetos recusa parcial', rMin.code === 2
    && rMin.out.includes('piso anti-parcial'));
  const fxPequena = path.join(raiz, 'fixture-pequena');
  mkdirSync(path.join(fxPequena, 'comprovantes'), { recursive: true });
  writeFileSync(path.join(fxPequena, 'comprovantes', 'unico.bin'), Buffer.alloc(10, 1));
  const rQueda = rodar(['--fixture', fxPequena, '--apply',
    '--dest', path.join(raiz, 'bqueda'), '--previous-manifest', dest]);
  check('queda brusca vs manifesto anterior recusada',
    rQueda.code === 2 && rQueda.out.includes('queda brusca'));
  const rSemQueda = rodar(['--fixture', fx, '--apply',
    '--dest', path.join(raiz, 'bsemqueda'), '--previous-manifest', dest]);
  check('sem queda vs anterior passa', rSemQueda.code === 0);

  // ── Unidade: duplicidade, download, tamanho, reconciliacao ──
  const fonteDup = { async listarNivel() {
    return [
      { name: 'SENTINELA-dup.pdf', id: '1', metadata: { size: 1 } },
      { name: 'SENTINELA-dup.pdf', id: '2', metadata: { size: 1 } },
    ]; } };
  let erroDup = '';
  try { await modulo.listarObjetos(fonteDup, 'comprovantes'); }
  catch (e) { erroDup = e.message; }
  check('duplicado na listagem sem sentinela/bucket',
    erroDup.includes('duplicado') && !erroDup.includes('SENTINELA')
    && !erroDup.includes('comprovantes') && erroDup.includes('obj_'));
  const objTeste = { bucket: 'comprovantes', path: 'SENTINELA-doc.pdf',
    size_listagem: 10, mimetype: null, created_at: null,
    updated_at: '2026-01-01T00:00:00Z', cache_control: null, etag: '"e1"' };
  let erroDl = '';
  try {
    await modulo.coletarObjetos(
      { async baixar() { throw new Error('falha SENTINELA-doc.pdf comprovantes'); } },
      [objTeste], path.join(raiz, 'bdl'));
  } catch (e) { erroDl = e.message; }
  check('download falho sem sentinela/bucket no erro',
    erroDl.includes('download falhou') && !erroDl.includes('SENTINELA')
    && !erroDl.includes('comprovantes'));
  let erroTam = '';
  try {
    await modulo.coletarObjetos(
      { async baixar() { return Buffer.alloc(3); } },
      [objTeste], path.join(raiz, 'btam'));
  } catch (e) { erroTam = e.message; }
  check('tamanho divergente sem sentinela/bucket no erro',
    erroTam.includes('tamanho diverge') && !erroTam.includes('SENTINELA')
    && !erroTam.includes('comprovantes'));
  const inv = (objetos) => ({ buckets: [{ id: 'comprovantes', public: false,
    file_size_limit: null, allowed_mime_types: null }], objetos });
  const recOk = modulo.reconciliarInventarios(inv([objTeste]), inv([{ ...objTeste }]));
  check('reconciliacao identica passa', recOk.objetos === 1 && recOk.etag_verificados === 1);
  for (const [nome, mut] of [
    ['contagem', []],
    ['etag divergente', [{ ...objTeste, etag: '"e2"' }]],
    ['etag nulo nao passa vacuamente', [{ ...objTeste, etag: null }]],
    ['updated_at nulo nao passa vacuamente', [{ ...objTeste, updated_at: null }]],
    ['tamanho nulo nao passa vacuamente', [{ ...objTeste, size_listagem: null }]],
    ['tamanho divergente', [{ ...objTeste, size_listagem: 11 }]],
  ]) {
    let erro = '';
    try { modulo.reconciliarInventarios(inv([objTeste]), inv(mut)); }
    catch (e) { erro = e.message; }
    check(`reconciliacao aborta: ${nome} (sem sentinela)`,
      erro.includes('reconciliação') && !erro.includes('SENTINELA')
      && !erro.includes('comprovantes'));
  }
  // ID tecnico nao e hash puro do caminho previsivel.
  const hashPuro = createHash('sha256')
    .update('comprovantes\0SENTINELA-doc.pdf').digest('hex').slice(0, 16);
  check('ID de log nao e hash puro bucket+path',
    modulo.idObjeto('comprovantes', 'SENTINELA-doc.pdf') !== `obj_${hashPuro}`);

  console.log(`\nTOTAL ${pass} pass / ${fail} fail (sintético isolado, sem rede)`);
  process.exit(fail ? 1 : 0);
} finally {
  rmSync(raiz, { recursive: true, force: true });
}
