#!/usr/bin/env node
// Testes sintéticos ISOLADOS do script v2 de backup do Storage.
// Sem rede: fixture local + recusas que ocorrem antes de qualquer chamada.
// NÃO prova backup de produção nem a Storage API real.
// Uso: node infra/backup/test-storage-backup.mjs
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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
  try {
    const out = execFileSync('node', [script, ...args],
      { env: { ...process.env, ...env }, encoding: 'utf8' });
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

  const q3 = path.join(raiz, 'q3.json');
  writeFileSync(q3, JSON.stringify({ total_usuarios: 10, data_url: 2 }));
  const dest = path.join(raiz, 'backup');
  const apply = rodar(['--fixture', fx, '--apply', '--dest', dest, '--q3-json', q3]);
  const applyJson = apply.code === 0 ? JSON.parse(apply.out) : {};
  check('apply fixture bytes_baixados=175 (conteúdo real)',
    applyJson.bytes_baixados === 175 && applyJson.objetos === 3);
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
  writeFileSync(path.join(dest, 'objetos', 'comprovantes', 'extra.bin'), 'x');
  const vExtra = rodar(['--verify', dest]);
  check('verify detecta arquivo extra fora do manifesto',
    vExtra.code === 1 && vExtra.out.includes('extra fora do manifesto'));
  rmSync(path.join(dest, 'objetos', 'comprovantes', 'extra.bin'));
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
  const vaziaOk = rodar(['--fixture', fxVazia, '--apply', '--dest', path.join(raiz, 'bv2')],
    { MATOPIBA_BACKUP_ALLOW_EMPTY: 'true' });
  check('apply vazio com ALLOW_EMPTY explícito passa', vaziaOk.code === 0);
  mkdirSync(path.join(dest, 'objetos', 'comprovantes', 'vazia'), { recursive: true });
  check('verify detecta diretório extra vazio', rodar(['--verify', dest]).code === 1);
  rmSync(path.join(dest, 'objetos', 'comprovantes', 'vazia'), { recursive: true });

  console.log(`\nTOTAL ${pass} pass / ${fail} fail (sintético isolado, sem rede)`);
  process.exit(fail ? 1 : 0);
} finally {
  rmSync(raiz, { recursive: true, force: true });
}
