#!/usr/bin/env node
// Backup recuperável do Supabase Storage — Matopiba Log (v2).
// Versionado em infra/backup em 2026-12-31 a partir do script v2 provado
// isolado (fixture local, 16/16). O backup real de produção AINDA NÃO foi
// executado: o wrapper backup.sh só chama este script com
// STORAGE_BACKUP_ENABLED=true (desligado por padrão), após gate de Jordão.
// Travas v2: vínculo ao project ref (produção só p/ backup; restore
// recusado no ref de produção com QUALQUER bucket), confirmações amarradas
// ao ref, bytes do resumo = bytes efetivamente baixados, --verify detecta
// arquivos extras/duplicados, manifesto v2 (config de bucket, totais,
// origem, campo data_url fora do Storage). Lista os buckets VIVOS da API,
// nunca uma lista fixa.
//
// DRY-RUN É O PADRÃO: sem --apply, o script só lista buckets/objetos e
// imprime contagens/bytes. Nada é baixado, gravado, enviado ou apagado.
//
// Modos:
//   (padrão)            dry-run: lista e reconcilia contagens (somente leitura)
//   --apply             baixa todos os objetos p/ --dest + manifesto SHA-256
//                       e re-verifica 100% dos hashes lendo o destino
//   --verify <dir>      re-verifica um backup local contra o manifesto
//   --restore --from <dir> --target-bucket <bucket-descartável>
//                       sobe os objetos p/ bucket de teste e re-baixa
//                       conferindo hash×manifesto (nunca produção por padrão:
//                       exige confirmação explícita do bucket-alvo)
//   --fixture <dir>     fonte sintética local (testes): <dir>/<bucket>/<path>
//                       substitui a Storage API; nenhum acesso de rede
//
// Credencial (só ambiente, nunca argumento/chat/log):
//   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY (ou SUPABASE_SERVICE_KEY)
// Project ref de produção (identificador público do projeto, não segredo):
//   rjahjogidyndphdxevom — SUPABASE_URL precisa ser exatamente
//   https://<ref>.supabase.co (sem porta/credencial/path/domínio custom).
// Confirmações (gate humano, valor exato, amarradas ao projeto):
//   --apply   exige MATOPIBA_BACKUP_CONFIRM=backup-storage-producao:<ref-prod>
//             e URL do ref de produção (outro projeto = recusa).
//   --restore exige MATOPIBA_RESTORE_PROJECT_REF=<ref descartável, != produção>,
//             URL exatamente desse ref e
//             MATOPIBA_RESTORE_CONFIRM=<ref-descartável>:<bucket-alvo>.
//             URL de produção recusa com qualquer bucket (não só
//             comprovantes/avatars); alvo com nome de bucket da origem
//             também é recusado. Fixture local simula o destino sem rede,
//             mas mantém as mesmas travas de ref/confirmação.
//
// Saída do --apply:
//   <dest>/objetos/<bucket>/<path...>   bytes originais, sem transformação
//   <dest>/manifest.json                {gerado_em, buckets[], objetos[]}
//   <dest>/manifest.sha256              sha256 do manifest.json
// O destino local NÃO é o backup final: o wrapper backup.sh empacota (tar),
// criptografa com age (AGE_RECIPIENT existente), gera checksum externo e
// envia via rclone para subpasta própria. Este script não criptografa nem
// envia; a chave privada age fica fora do Railway/repo, com Jordão.

import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const PAGE = 1000;
const REF_PRODUCAO = 'rjahjogidyndphdxevom';
const BUCKETS_PRODUCAO_CONHECIDOS = ['comprovantes', 'avatars'];

// Extrai e valida o project ref da SUPABASE_URL. Fail-closed: só aceita
// https://<ref>.supabase.co sem porta, credencial ou path.
function refDaUrl(urlBruta) {
  let u;
  try { u = new URL(urlBruta); } catch { throw new Error('SUPABASE_URL inválida'); }
  const m = /^([a-z0-9]{20})\.supabase\.co$/.exec(u.hostname);
  if (u.protocol !== 'https:' || !m || u.port || u.username || u.password
      || (u.pathname !== '/' && u.pathname !== '') || u.search || u.hash) {
    throw new Error('SUPABASE_URL recusada: esperado exatamente https://<project-ref>.supabase.co');
  }
  return m[1];
}

// Trava central: modo backup/dry-run real só no ref de produção; restore
// só fora dele e só no ref descartável declarado. Retorna o ref conferido.
function conferirProjeto(modo) {
  const url = process.env.SUPABASE_URL;
  if (!url) throw new Error('Defina SUPABASE_URL no ambiente (nunca em argumento/chat).');
  const ref = refDaUrl(url);
  if (modo === 'restore') {
    const esperado = process.env.MATOPIBA_RESTORE_PROJECT_REF;
    if (!esperado) throw new Error('Restore exige MATOPIBA_RESTORE_PROJECT_REF=<ref do projeto descartável>.');
    if (esperado === REF_PRODUCAO || ref === REF_PRODUCAO) {
      throw new Error('Restore RECUSADO: projeto de produção não é alvo de restore, com nenhum bucket.');
    }
    if (ref !== esperado) {
      throw new Error(`Restore recusado: URL é do projeto ${ref}, esperado ${esperado}.`);
    }
  } else if (ref !== REF_PRODUCAO) {
    throw new Error(`Backup/dry-run recusado: URL é do projeto ${ref}, esperado produção ${REF_PRODUCAO}.`);
  }
  return ref;
}

function parseArgs(argv) {
  const args = { apply: false, restore: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--apply') args.apply = true;
    else if (a === '--restore') args.restore = true;
    else if (a === '--dest') args.dest = argv[++i];
    else if (a === '--verify') args.verify = argv[++i];
    else if (a === '--from') args.from = argv[++i];
    else if (a === '--target-bucket') args.targetBucket = argv[++i];
    else if (a === '--fixture') args.fixture = argv[++i];
    else if (a === '--buckets') args.buckets = argv[++i].split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--q3-json') args.q3Json = argv[++i];
    else throw new Error(`argumento desconhecido: ${a}`);
  }
  return args;
}

// Path de objeto nunca pode escapar do destino (nome vindo do Storage).
function caminhoSeguro(base, bucket, objeto) {
  const partes = [bucket, ...objeto.split('/')];
  for (const p of partes) {
    if (!p || p === '.' || p === '..' || /[\\\0-\x1f\x7f]/.test(p)) {
      throw new Error(`path de objeto inseguro recusado: ${bucket}/${objeto}`);
    }
  }
  const destino = path.resolve(base, ...partes);
  if (!destino.startsWith(path.resolve(base) + path.sep)) {
    throw new Error(`path escaparia do destino: ${bucket}/${objeto}`);
  }
  return destino;
}

// ── Fonte: Storage API (REST) ────────────────────────────────────────────────
function fonteSupabase(modo) {
  const ref = conferirProjeto(modo);
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY;
  if (!url || !key) {
    throw new Error('Defina SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY no ambiente (nunca em argumento/chat).');
  }
  const base = url.replace(/\/+$/, '');
  const headers = { apikey: key, Authorization: `Bearer ${key}` };
  async function req(metodo, rota, opcoes = {}) {
    const r = await fetch(`${base}/storage/v1${rota}`, { method: metodo, headers, ...opcoes });
    if (!r.ok) throw new Error(`Storage API ${metodo} ${rota} -> HTTP ${r.status}`);
    return r;
  }
  return {
    ref,
    async listarBuckets() {
      const r = await req('GET', '/bucket');
      return (await r.json()).map((b) => ({
        id: b.id, public: b.public === true,
        file_size_limit: b.file_size_limit ?? null,
        allowed_mime_types: b.allowed_mime_types ?? null,
        created_at: b.created_at ?? null, updated_at: b.updated_at ?? null,
      }));
    },
    async listarNivel(bucket, prefixo, offset) {
      const r = await req('POST', `/object/list/${encodeURIComponent(bucket)}`, {
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ prefix: prefixo, limit: PAGE, offset, sortBy: { column: 'name', order: 'asc' } }),
      });
      return r.json();
    },
    async baixar(bucket, objeto) {
      const rota = `/object/${encodeURIComponent(bucket)}/${objeto.split('/').map(encodeURIComponent).join('/')}`;
      const r = await req('GET', rota);
      return Buffer.from(await r.arrayBuffer());
    },
    async subir(bucket, objeto, bytes, mimetype) {
      const rota = `/object/${encodeURIComponent(bucket)}/${objeto.split('/').map(encodeURIComponent).join('/')}`;
      await req('POST', rota, {
        headers: { ...headers, 'Content-Type': mimetype || 'application/octet-stream', 'x-upsert': 'false' },
        body: bytes,
      });
    },
  };
}

// ── Fonte: fixture sintética local (teste, sem rede) ─────────────────────────
function fonteFixture(raiz) {
  return {
    ref: null,
    async listarBuckets() {
      const nomes = (await readdir(raiz, { withFileTypes: true }))
        .filter((d) => d.isDirectory()).map((d) => d.name).sort();
      return nomes.map((id) => ({ id, public: false, file_size_limit: null,
        allowed_mime_types: null, created_at: null, updated_at: null }));
    },
    async listarNivel(bucket, prefixo, offset) {
      const dir = prefixo ? path.join(raiz, bucket, prefixo) : path.join(raiz, bucket);
      if (!existsSync(dir)) return [];
      const itens = [];
      for (const d of (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
        if (d.isDirectory()) itens.push({ name: d.name, id: null, metadata: null });
        else {
          const st = await stat(path.join(dir, d.name));
          itens.push({ name: d.name, id: `fixture-${bucket}-${prefixo}-${d.name}`,
            metadata: { size: st.size, mimetype: 'application/octet-stream' } });
        }
      }
      return itens.slice(offset, offset + PAGE);
    },
    async baixar(bucket, objeto) {
      return readFile(path.join(raiz, bucket, objeto));
    },
    // Restore sintético isolado: grava em <raiz>/<bucket>/<path> local.
    // Nunca rede; as travas de ref/confirmação valem antes de chegar aqui.
    async subir(bucket, objeto, bytes) {
      const destino = caminhoSeguro(raiz, bucket, objeto);
      await mkdir(path.dirname(destino), { recursive: true });
      await writeFile(destino, bytes, { flag: 'wx' });
    },
  };
}

// Listagem recursiva paginada: pasta = id null. Duplicado = erro (nunca
// backup silenciosamente incompleto).
async function listarObjetos(fonte, bucket) {
  const objetos = [];
  const vistos = new Set();
  async function nivel(prefixo) {
    for (let offset = 0; ; offset += PAGE) {
      const itens = await fonte.listarNivel(bucket, prefixo, offset);
      if (!Array.isArray(itens)) throw new Error(`listagem inválida em ${bucket}/${prefixo}`);
      for (const item of itens) {
        const caminho = prefixo ? `${prefixo}/${item.name}` : item.name;
        if (!item.id) { await nivel(caminho); continue; }
        if (vistos.has(caminho)) throw new Error(`objeto duplicado na listagem: ${bucket}/${caminho}`);
        vistos.add(caminho);
        objetos.push({
          bucket, path: caminho,
          size_listagem: item.metadata?.size != null ? Number(item.metadata.size) : null,
          mimetype: item.metadata?.mimetype || item.metadata?.contentType || null,
          created_at: item.created_at || null,
          updated_at: item.updated_at || item.metadata?.lastModified || null,
          cache_control: item.metadata?.cacheControl || null,
          etag: item.metadata?.eTag || item.metadata?.etag || null,
        });
      }
      if (itens.length < PAGE) break;
    }
  }
  await nivel('');
  return objetos.sort((a, b) => a.path.localeCompare(b.path));
}

async function inventario(fonte, filtroBuckets) {
  let buckets = await fonte.listarBuckets();
  if (filtroBuckets?.length) buckets = buckets.filter((b) => filtroBuckets.includes(b.id));
  const objetos = [];
  for (const b of buckets) objetos.push(...await listarObjetos(fonte, b.id));
  return { buckets, objetos };
}

// Resumo da LISTAGEM (dry-run): bytes declarados pela API, nada baixado.
function resumoListagem(buckets, objetos) {
  return buckets.map((b) => {
    const doBucket = objetos.filter((o) => o.bucket === b.id);
    return {
      bucket: b.id, public: b.public, objetos: doBucket.length,
      bytes_listagem: doBucket.reduce((s, o) => s + (o.size_listagem || 0), 0),
      sem_tamanho_na_listagem: doBucket.filter((o) => o.size_listagem == null).length,
    };
  });
}

// Resumo do CONTEÚDO BAIXADO (apply/manifesto): soma dos bytes reais
// gravados, nunca da listagem.
function resumoBaixado(buckets, registros) {
  return buckets.map((b) => {
    const doBucket = registros.filter((o) => o.bucket === b.id);
    return {
      bucket: b.id, public: b.public,
      file_size_limit: b.file_size_limit ?? null,
      allowed_mime_types: b.allowed_mime_types ?? null,
      objetos: doBucket.length,
      bytes_baixados: doBucket.reduce((s, o) => s + o.size, 0),
    };
  });
}

async function verificarBackup(dir) {
  const manifestRaw = await readFile(path.join(dir, 'manifest.json'));
  const esperado = (await readFile(path.join(dir, 'manifest.sha256'), 'utf8')).trim().split(/\s+/)[0];
  if (sha256(manifestRaw) !== esperado) throw new Error('manifest.sha256 não confere — manifesto adulterado/corrompido');
  const manifest = JSON.parse(manifestRaw.toString('utf8'));
  const falhas = [];
  const esperados = new Set();
  for (const o of manifest.objetos) {
    const chave = `${o.bucket}/${o.path}`;
    if (esperados.has(chave)) falhas.push(`${chave}: duplicado no manifesto`);
    esperados.add(chave);
  }
  // Arquivo extra no destino (não consta do manifesto) = falha: backup
  // com conteúdo não auditado não é íntegro p/ reconstrução.
  const dirsEsperados = new Set();
  for (const chave of esperados) {
    const partes = chave.split('/');
    for (let i = 1; i < partes.length; i++) dirsEsperados.add(partes.slice(0, i).join('/'));
  }
  async function varrer(dirAtual, prefixo) {
    let entradas;
    try { entradas = await readdir(dirAtual, { withFileTypes: true }); }
    catch { return; }
    for (const e of entradas) {
      const rel = prefixo ? `${prefixo}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!dirsEsperados.has(rel)) falhas.push(`${rel}/: diretório extra fora do manifesto`);
        await varrer(path.join(dirAtual, e.name), rel);
      } else if (!esperados.has(rel)) falhas.push(`${rel}: arquivo extra fora do manifesto`);
    }
  }
  await varrer(path.join(dir, 'objetos'), '');
  for (const e of await readdir(dir, { withFileTypes: true })) {
    if (!['manifest.json', 'manifest.sha256', 'objetos'].includes(e.name)) {
      falhas.push(`${e.name}: item extra na raiz do backup`);
    }
  }
  for (const o of manifest.objetos) {
    const arquivo = caminhoSeguro(path.join(dir, 'objetos'), o.bucket, o.path);
    let bytes;
    try { bytes = await readFile(arquivo); } catch { falhas.push(`${o.bucket}/${o.path}: ausente`); continue; }
    if (bytes.length !== o.size) falhas.push(`${o.bucket}/${o.path}: tamanho ${bytes.length} ≠ ${o.size}`);
    else if (sha256(bytes) !== o.sha256) falhas.push(`${o.bucket}/${o.path}: sha256 diverge`);
  }
  return { manifest, falhas };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));

  if (args.verify) {
    const { manifest, falhas } = await verificarBackup(args.verify);
    console.log(JSON.stringify({ modo: 'verify', objetos: manifest.objetos.length,
      conferidos: manifest.objetos.length - falhas.length, falhas }, null, 2));
    if (falhas.length) process.exit(1);
    return;
  }

  if (args.restore) {
    if (!args.from || !args.targetBucket) throw new Error('--restore exige --from <dir> e --target-bucket <bucket>');
    // Trava de projeto ANTES de qualquer rede/escrita — inclusive fixture:
    // URL/ref de produção recusa com qualquer bucket, conhecido ou não.
    const refAlvo = conferirProjeto('restore');
    if (BUCKETS_PRODUCAO_CONHECIDOS.includes(args.targetBucket)) {
      throw new Error('restore recusado: alvo tem nome de bucket de produção. Use um bucket descartável privado.');
    }
    if (process.env.MATOPIBA_RESTORE_CONFIRM !== `${refAlvo}:${args.targetBucket}`) {
      throw new Error(`Defina MATOPIBA_RESTORE_CONFIRM=${refAlvo}:${args.targetBucket} (projeto:bucket exatos).`);
    }
    const { manifest, falhas } = await verificarBackup(args.from);
    if (falhas.length) throw new Error(`backup local não confere (${falhas.length} falhas); restore abortado`);
    if (manifest.origem?.project_ref && manifest.origem.project_ref === refAlvo) {
      throw new Error('restore recusado: alvo é o mesmo projeto de origem do backup.');
    }
    const bucketsOrigem = new Set((manifest.buckets || []).map((b) => b.bucket));
    if (bucketsOrigem.has(args.targetBucket)) {
      throw new Error('restore recusado: alvo tem nome de bucket presente na origem do backup.');
    }
    const fonte = args.fixture ? fonteFixture(args.fixture) : fonteSupabase('restore');
    let conferidos = 0;
    for (const o of manifest.objetos) {
      const bytes = await readFile(caminhoSeguro(path.join(args.from, 'objetos'), o.bucket, o.path));
      // Prefixo por bucket de origem: um bucket descartável prova todos.
      const destino = `${o.bucket}/${o.path}`;
      await fonte.subir(args.targetBucket, destino, bytes, o.mimetype);
      const volta = await fonte.baixar(args.targetBucket, destino);
      if (volta.length !== o.size || sha256(volta) !== o.sha256) {
        throw new Error(`restore diverge em ${destino} — prova de restauração FALHOU`);
      }
      conferidos++;
    }
    console.log(JSON.stringify({ modo: 'restore', projeto_alvo: refAlvo,
      alvo: args.targetBucket, sintetico: Boolean(args.fixture),
      objetos: manifest.objetos.length, conferidos }, null, 2));
    return;
  }

  // Gates antes de qualquer chamada de rede: projeto certo + confirmação
  // amarrada ao ref de produção. Fixture sintética dispensa ambos (sem rede).
  if (!args.fixture) conferirProjeto('backup');
  if (args.apply && !args.fixture
      && process.env.MATOPIBA_BACKUP_CONFIRM !== `backup-storage-producao:${REF_PRODUCAO}`) {
    throw new Error(`--apply exige MATOPIBA_BACKUP_CONFIRM=backup-storage-producao:${REF_PRODUCAO} (gate de Jordão).`);
  }
  const fonte = args.fixture ? fonteFixture(args.fixture) : fonteSupabase('backup');
  const { buckets, objetos } = await inventario(fonte, args.buckets);
  const porBucketListagem = resumoListagem(buckets, objetos);

  if (!args.apply) {
    console.log(JSON.stringify({ modo: 'dry-run',
      projeto: args.fixture ? 'fixture-sintetica' : REF_PRODUCAO,
      buckets: porBucketListagem,
      objetos: objetos.length,
      bytes_listagem: porBucketListagem.reduce((s, b) => s + b.bytes_listagem, 0),
      nota: 'bytes da LISTAGEM, nada baixado/gravado; --apply exige gate + confirmação com ref' }, null, 2));
    return;
  }

  // Piso anti-vazio: chave sem visibilidade (ex.: anon/rotacionada) lista
  // zero buckets/objetos e geraria backup vazio "OK" que a retenção usaria
  // p/ apagar cópias boas. Fail-closed; escape explícito só se o Storage
  // estiver legitimamente vazio (decisão registrada do operador).
  if ((buckets.length === 0 || objetos.length === 0)
      && process.env.MATOPIBA_BACKUP_ALLOW_EMPTY !== 'true') {
    throw new Error(`coleta vazia recusada: buckets=${buckets.length} objetos=${objetos.length} `
      + '(chave sem visibilidade?); MATOPIBA_BACKUP_ALLOW_EMPTY=true só com Storage legitimamente vazio');
  }
  if (!args.dest) throw new Error('--apply exige --dest <diretório novo>');
  if (existsSync(path.join(args.dest, 'manifest.json'))) {
    throw new Error('destino já contém um backup (manifest.json) — use diretório novo, nunca sobrescreva.');
  }

  const registros = [];
  for (const o of objetos) {
    const bytes = await fonte.baixar(o.bucket, o.path);
    if (o.size_listagem != null && bytes.length !== o.size_listagem) {
      throw new Error(`tamanho diverge na origem: ${o.bucket}/${o.path} listagem=${o.size_listagem} baixado=${bytes.length}`);
    }
    const arquivo = caminhoSeguro(path.join(args.dest, 'objetos'), o.bucket, o.path);
    await mkdir(path.dirname(arquivo), { recursive: true });
    await writeFile(arquivo, bytes, { flag: 'wx' });
    registros.push({ bucket: o.bucket, path: o.path, size: bytes.length,
      size_listagem: o.size_listagem, sha256: sha256(bytes),
      mimetype: o.mimetype, created_at: o.created_at,
      updated_at: o.updated_at, cache_control: o.cache_control, etag: o.etag });
  }
  const porBucket = resumoBaixado(buckets, registros);
  // Fotos data_url vivem no BANCO (usuarios.foto_url), fora do Storage:
  // este backup NÃO as contém. O manifesto registra o fato e, se a janela
  // fornecer o inventário Q3 (--q3-json), embute contagens + hash do arquivo
  // p/ alinhar backup do banco × Storage no tempo. Sem Q3 = pendência
  // explícita no manifesto, nunca silêncio.
  let dataUrl = { status: 'pendente_inventario_q3',
    nota: 'usuarios.foto_url data_url fora do Storage; alinhar com backup do banco da mesma janela' };
  if (args.q3Json) {
    const bruto = await readFile(args.q3Json);
    const q3 = JSON.parse(bruto.toString('utf8'));
    dataUrl = { status: 'inventario_q3_anexado', arquivo_sha256: sha256(bruto),
      contagens: q3,
      nota: 'contagens da janela; bytes data_url só existem no backup do banco' };
  }
  const manifest = {
    schema: 'matopiba-storage-backup-manifest/v2',
    gerado_em: new Date().toISOString(),
    origem: { fonte: args.fixture ? 'fixture-sintetica' : 'supabase-storage',
      project_ref: args.fixture ? null : REF_PRODUCAO },
    totais: { objetos: registros.length,
      bytes_baixados: registros.reduce((s, o) => s + o.size, 0) },
    buckets: porBucket,
    fora_do_storage: { usuarios_foto_url_data_url: dataUrl },
    reconstrucao: 'recriar buckets pela config acima (public/limites/MIME), '
      + 'subir objetos nos paths originais conferindo sha256, reaplicar '
      + 'policies das migrations; data_url vem do backup do banco alinhado',
    objetos: registros,
  };
  const manifestRaw = Buffer.from(JSON.stringify(manifest, null, 2) + '\n');
  await mkdir(args.dest, { recursive: true });
  await writeFile(path.join(args.dest, 'manifest.json'), manifestRaw, { flag: 'wx' });
  await writeFile(path.join(args.dest, 'manifest.sha256'),
    `${sha256(manifestRaw)}  manifest.json\n`, { flag: 'wx' });

  // Conferência 100%: relê do destino e compara hash×manifesto.
  const { falhas } = await verificarBackup(args.dest);
  console.log(JSON.stringify({ modo: 'apply', dest: args.dest, buckets: porBucket,
    objetos: registros.length,
    bytes_baixados: registros.reduce((s, o) => s + o.size, 0),
    data_url_fora_do_storage: dataUrl.status,
    hashes_conferidos: registros.length - falhas.length, falhas }, null, 2));
  if (falhas.length) process.exit(1);
}

main().catch((e) => { console.error(`ERRO: ${e.message}`); process.exit(2); });
