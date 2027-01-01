#!/usr/bin/env node
// Backup recuperável do Supabase Storage — Matopiba Log (v2).
// Versionado em infra/backup em 2026-12-31 a partir do script v2 provado
// isolado (fixture local). O backup real de produção AINDA NÃO foi
// executado: o wrapper backup.sh só chama este script com
// STORAGE_BACKUP_ENABLED=true (desligado por padrão), após gate de Jordão.
// Travas: vínculo ao project ref (produção só p/ backup; restore recusado
// no ref de produção com QUALQUER bucket), confirmações amarradas ao ref,
// bytes do resumo = bytes efetivamente baixados, --verify detecta extras/
// duplicados/adulteração, manifesto v2 (config de bucket, totais, origem,
// campo data_url fora do Storage). Lista os buckets VIVOS da API, nunca
// uma lista fixa.
//
// LOGS SEM NOMES/CAMINHOS: stdout/stderr nunca contêm nome de bucket,
// caminho ou nome de objeto. Objetos são citados só por ID técnico
// obj_<16 hex> = HMAC-SHA256 com sal aleatório gerado por execução
// (nunca hash puro de caminho previsível; o sal não é impresso nem
// gravado, então o ID não é reversível nem correlacionável entre
// execuções). Erros inesperados são resumidos sem a mensagem original
// (que poderia ecoar caminho/rota). Os nomes reais vivem só dentro do
// manifesto, que o wrapper criptografa com age antes de enviar.
//
// DRY-RUN É O PADRÃO: sem --apply, só lista buckets/objetos e imprime
// contagens/bytes. Nada é baixado, gravado, enviado ou apagado.
//
// Modos:
//   (padrão)            dry-run: lista e reconcilia contagens (somente leitura)
//   --apply             baixa todos os objetos p/ --dest + manifesto SHA-256,
//                       relista e reconcilia o inventário ao fim (divergência
//                       aborta sem manifesto) e re-verifica 100% dos hashes
//   --verify <dir>      re-verifica um backup local contra o manifesto
//   --restore --from <dir> --target-bucket <bucket-descartável-privado>
//                       sobe os objetos p/ bucket-alvo PRIVADO já existente
//                       (projeto descartável) e re-baixa conferindo hash;
//                       idempotente: objeto já presente e íntegro é mantido,
//                       divergente aborta sem sobrescrever (x-upsert=false)
//   --fixture <dir>     fonte sintética local (testes): <dir>/<bucket>/<path>
//                       substitui a Storage API; nenhum acesso de rede.
//                       <dir>/buckets.json opcional declara [{id,public}]
//                       p/ simular bucket público em teste.
//
// Pisos anti-vazio/parcial (fail-closed):
//   Coleta vazia (0 buckets ou 0 objetos) é recusada. Escape exige DUAS
//   autorizações independentes: MATOPIBA_BACKUP_ALLOW_EMPTY=true E
//   MATOPIBA_BACKUP_ALLOW_EMPTY_CONFIRM=coleta-vazia-autorizada:<ref-prod>
//   (fixture: ...:fixture-sintetica). Mesmo autorizada, o wrapper nunca
//   envia coleta vazia nem aciona retenção por ela (ver backup.sh).
//   MATOPIBA_BACKUP_MIN_OBJECTS / MATOPIBA_BACKUP_MIN_BYTES: piso absoluto
//   opcional. --previous-manifest <dir|manifest.json> (ou env
//   MATOPIBA_BACKUP_PREVIOUS_MANIFEST): queda de contagem/bytes maior que
//   MATOPIBA_BACKUP_MAX_DROP_PERCENT (padrão 50) vs manifesto anterior
//   aborta. Sem manifesto anterior nem piso absoluto configurados, não há
//   como detectar queda brusca — limite explícito no runbook.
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
//             URL de produção recusa com qualquer bucket; alvo com nome de
//             bucket da origem também é recusado; alvo precisa existir e
//             ser privado. Fixture local simula o destino sem rede, mas
//             mantém as mesmas travas de ref/confirmação.
//
// Saída do --apply:
//   <dest>/objetos/<bucket>/<path...>   bytes originais, sem transformação
//   <dest>/manifest.json                {gerado_em, buckets[], objetos[]}
//   <dest>/manifest.sha256              sha256 do manifest.json
// O destino local NÃO é o backup final: o wrapper backup.sh empacota (tar),
// criptografa com age (AGE_RECIPIENT existente), gera checksum externo e
// envia via rclone para subpasta própria. Este script não criptografa nem
// envia; a chave privada age fica fora do Railway/repo, com Jordão.

import { createHash, createHmac, randomBytes } from 'node:crypto';
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const PAGE = 1000;
const REF_PRODUCAO = 'rjahjogidyndphdxevom';
const BUCKETS_PRODUCAO_CONHECIDOS = ['comprovantes', 'avatars'];

// Sal por execução: IDs de log não reversíveis e não correlacionáveis.
const SAL_LOG = randomBytes(32);
export function idObjeto(bucket, objeto) {
  const h = createHmac('sha256', SAL_LOG)
    .update(`${bucket}\0${objeto}`).digest('hex').slice(0, 16);
  return `obj_${h}`;
}
function idBucket(bucket) {
  const h = createHmac('sha256', SAL_LOG)
    .update(`bucket\0${bucket}`).digest('hex').slice(0, 16);
  return `bucket_${h}`;
}
function idGenerico(texto) {
  const h = createHmac('sha256', SAL_LOG)
    .update(`item\0${texto}`).digest('hex').slice(0, 16);
  return `item_${h}`;
}

// Erro cuja mensagem é segura p/ log (sem nome/caminho/rota/segredo).
export class SafeError extends Error {}

function refDaUrl(urlBruta) {
  let u;
  try { u = new URL(urlBruta); } catch { throw new SafeError('SUPABASE_URL inválida'); }
  const m = /^([a-z0-9]{20})\.supabase\.co$/.exec(u.hostname);
  if (u.protocol !== 'https:' || !m || u.port || u.username || u.password
      || (u.pathname !== '/' && u.pathname !== '') || u.search || u.hash) {
    throw new SafeError('SUPABASE_URL recusada: esperado exatamente https://<project-ref>.supabase.co');
  }
  return m[1];
}

function conferirProjeto(modo) {
  const url = process.env.SUPABASE_URL;
  if (!url) throw new SafeError('Defina SUPABASE_URL no ambiente (nunca em argumento/chat).');
  const ref = refDaUrl(url);
  if (modo === 'restore') {
    const esperado = process.env.MATOPIBA_RESTORE_PROJECT_REF;
    if (!esperado) throw new SafeError('Restore exige MATOPIBA_RESTORE_PROJECT_REF (ref do projeto descartável).');
    if (esperado === REF_PRODUCAO || ref === REF_PRODUCAO) {
      throw new SafeError('Restore RECUSADO: projeto de produção não é alvo de restore, com nenhum bucket.');
    }
    if (ref !== esperado) {
      throw new SafeError('Restore recusado: URL não é do projeto descartável declarado.');
    }
  } else if (ref !== REF_PRODUCAO) {
    throw new SafeError('Backup/dry-run recusado: URL não é do projeto de produção esperado.');
  }
  return ref;
}

function parseArgs(argv) {
  const args = { apply: false, restore: false };
  const comValor = {
    '--dest': 'dest', '--verify': 'verify', '--from': 'from',
    '--target-bucket': 'targetBucket', '--fixture': 'fixture',
    '--q3-json': 'q3Json', '--previous-manifest': 'previousManifest',
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--apply') args.apply = true;
    else if (a === '--restore') args.restore = true;
    else if (a === '--buckets') {
      const v = argv[++i];
      if (!v) throw new SafeError('argumento sem valor recusado');
      args.buckets = v.split(',').map((s) => s.trim()).filter(Boolean);
    } else if (comValor[a]) {
      const v = argv[++i];
      if (!v) throw new SafeError('argumento sem valor recusado');
      args[comValor[a]] = v;
    } else throw new SafeError('argumento desconhecido recusado');
  }
  return args;
}

// Path de objeto nunca pode escapar do destino (nome vindo do Storage).
function caminhoSeguro(base, bucket, objeto) {
  const partes = [bucket, ...String(objeto).split('/')];
  for (const p of partes) {
    if (!p || p === '.' || p === '..' || /[\\\0-\x1f\x7f]/.test(p)) {
      throw new SafeError(`path de objeto inseguro recusado: ${idObjeto(bucket, objeto)}`);
    }
  }
  const destino = path.resolve(base, ...partes);
  if (!destino.startsWith(path.resolve(base) + path.sep)) {
    throw new SafeError(`path escaparia do destino: ${idObjeto(bucket, objeto)}`);
  }
  return destino;
}

// ── Fonte: Storage API (REST) ────────────────────────────────────────────────
function fonteSupabase(modo) {
  const ref = conferirProjeto(modo);
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY;
  if (!url || !key) {
    throw new SafeError('Defina SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY no ambiente (nunca em argumento/chat).');
  }
  const base = url.replace(/\/+$/, '');
  const headers = { apikey: key, Authorization: `Bearer ${key}` };
  async function req(metodo, rota, opcoes = {}) {
    let r;
    try {
      r = await fetch(`${base}/storage/v1${rota}`, { method: metodo, headers, ...opcoes });
    } catch {
      throw new SafeError(`Storage API ${metodo} falhou (rede, detalhes omitidos)`);
    }
    if (!r.ok) {
      // Nunca logar a rota: ela contém bucket/caminho do objeto.
      const e = new SafeError(`Storage API ${metodo} -> HTTP ${r.status}`);
      e.status = r.status;
      throw e;
    }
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
      const declarados = path.join(raiz, 'buckets.json');
      if (existsSync(declarados)) {
        const lista = JSON.parse(await readFile(declarados, 'utf8'));
        return lista.map((b) => ({ id: b.id, public: b.public === true,
          file_size_limit: b.file_size_limit ?? null,
          allowed_mime_types: b.allowed_mime_types ?? null,
          created_at: null, updated_at: null }));
      }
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
          const iso = st.mtime.toISOString();
          itens.push({ name: d.name, id: `fixture-${st.size}-${Math.round(st.mtimeMs)}`,
            created_at: iso, updated_at: iso,
            metadata: { size: st.size, mimetype: 'application/octet-stream',
              eTag: `"fixture-${st.size}-${Math.round(st.mtimeMs)}"`,
              lastModified: iso } });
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
export async function listarObjetos(fonte, bucket) {
  const objetos = [];
  const vistos = new Set();
  async function nivel(prefixo) {
    for (let offset = 0; ; offset += PAGE) {
      let itens;
      try {
        itens = await fonte.listarNivel(bucket, prefixo, offset);
      } catch (e) {
        if (e instanceof SafeError) throw e;
        throw new SafeError(`listagem falhou: ${idBucket(bucket)}`);
      }
      if (!Array.isArray(itens)) {
        throw new SafeError(`listagem inválida: ${idBucket(bucket)}`);
      }
      for (const item of itens) {
        if (!item || typeof item.name !== 'string' || !item.name) {
          throw new SafeError(`item de listagem inválido: ${idBucket(bucket)}`);
        }
        const caminho = prefixo ? `${prefixo}/${item.name}` : item.name;
        if (!item.id) { await nivel(caminho); continue; }
        if (vistos.has(caminho)) {
          throw new SafeError(`objeto duplicado na listagem: ${idObjeto(bucket, caminho)}`);
        }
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
  let buckets;
  try {
    buckets = await fonte.listarBuckets();
  } catch (e) {
    if (e instanceof SafeError) throw e;
    throw new SafeError('listagem de buckets falhou (detalhes omitidos)');
  }
  if (!Array.isArray(buckets)) throw new SafeError('listagem de buckets inválida');
  if (filtroBuckets?.length) buckets = buckets.filter((b) => filtroBuckets.includes(b.id));
  const objetos = [];
  for (const b of buckets) objetos.push(...await listarObjetos(fonte, b.id));
  return { buckets, objetos };
}

// Resumo da LISTAGEM (dry-run/log): sem nome de bucket, só ID técnico.
function resumoListagem(buckets, objetos) {
  return buckets.map((b) => {
    const doBucket = objetos.filter((o) => o.bucket === b.id);
    return {
      bucket_id: idBucket(b.id), public: b.public, objetos: doBucket.length,
      bytes_listagem: doBucket.reduce((s, o) => s + (o.size_listagem || 0), 0),
      sem_tamanho_na_listagem: doBucket.filter((o) => o.size_listagem == null).length,
      sem_etag_na_listagem: doBucket.filter((o) => !o.etag).length,
      sem_updated_at_na_listagem: doBucket.filter((o) => !o.updated_at).length,
    };
  });
}

// Resumo p/ o MANIFESTO (interno, criptografado pelo wrapper): nomes reais
// são necessários p/ reconstrução e nunca vão p/ log.
function resumoManifesto(buckets, registros) {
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

// Reconciliação final: inventário inicial × relistagem ao fim da coleta.
// Divergência (conjunto, tamanho, etag, updated_at, config de bucket)
// aborta. Metadado ausente (size/etag/updated_at nulos) NÃO passa
// vacuamente: é não verificável e aborta — critério fail-closed; o
// dry-run expõe as contagens sem_* p/ conferir antes de habilitar.
export function reconciliarInventarios(inicial, final) {
  const bucketsIni = new Map(inicial.buckets.map((b) => [b.id, b]));
  const bucketsFim = new Map(final.buckets.map((b) => [b.id, b]));
  if (bucketsIni.size !== bucketsFim.size) {
    throw new SafeError(`reconciliação falhou: buckets ${bucketsIni.size} -> ${bucketsFim.size}`);
  }
  for (const [id, b] of bucketsIni) {
    const f = bucketsFim.get(id);
    if (!f) throw new SafeError(`reconciliação falhou: bucket sumiu ${idBucket(id)}`);
    if (b.public !== f.public
        || (b.file_size_limit ?? null) !== (f.file_size_limit ?? null)
        || JSON.stringify(b.allowed_mime_types ?? null)
           !== JSON.stringify(f.allowed_mime_types ?? null)) {
      throw new SafeError(`reconciliação falhou: config de bucket mudou ${idBucket(id)}`);
    }
  }
  const chave = (o) => `${o.bucket}\0${o.path}`;
  const ini = new Map(inicial.objetos.map((o) => [chave(o), o]));
  const fim = new Map(final.objetos.map((o) => [chave(o), o]));
  if (ini.size !== fim.size) {
    throw new SafeError(`reconciliação falhou: objetos ${ini.size} -> ${fim.size}`);
  }
  for (const [k, o] of ini) {
    const f = fim.get(k);
    if (!f) throw new SafeError(`reconciliação falhou: objeto sumiu ${idObjeto(o.bucket, o.path)}`);
    for (const campo of ['size_listagem', 'etag', 'updated_at']) {
      if (o[campo] == null || o[campo] === '' || f[campo] == null || f[campo] === '') {
        throw new SafeError(
          `reconciliação não verificável: ${campo} ausente em ${idObjeto(o.bucket, o.path)}`);
      }
      if (String(o[campo]) !== String(f[campo])) {
        throw new SafeError(
          `reconciliação falhou: ${campo} divergiu em ${idObjeto(o.bucket, o.path)}`);
      }
    }
  }
  return {
    objetos: ini.size,
    bytes_listagem: inicial.objetos.reduce((s, o) => s + o.size_listagem, 0),
    etag_verificados: ini.size,
    updated_at_verificados: ini.size,
  };
}

// Download de todos os objetos p/ o destino, com erros sanitizados.
export async function coletarObjetos(fonte, objetos, dest) {
  const registros = [];
  for (const o of objetos) {
    let bytes;
    try {
      bytes = await fonte.baixar(o.bucket, o.path);
    } catch (e) {
      const status = Number.isInteger(e?.status) ? ` HTTP ${e.status}` : '';
      throw new SafeError(`download falhou${status}: ${idObjeto(o.bucket, o.path)}`);
    }
    if (o.size_listagem != null && bytes.length !== o.size_listagem) {
      throw new SafeError(
        `tamanho diverge na origem: ${idObjeto(o.bucket, o.path)} `
        + `listagem=${o.size_listagem} baixado=${bytes.length}`);
    }
    const arquivo = caminhoSeguro(path.join(dest, 'objetos'), o.bucket, o.path);
    try {
      await mkdir(path.dirname(arquivo), { recursive: true });
      await writeFile(arquivo, bytes, { flag: 'wx' });
    } catch (e) {
      const codigo = /^[A-Z0-9_]+$/.test(e?.code || '') ? ` codigo=${e.code}` : '';
      throw new SafeError(`gravação local falhou${codigo}: ${idObjeto(o.bucket, o.path)}`);
    }
    registros.push({ bucket: o.bucket, path: o.path, size: bytes.length,
      size_listagem: o.size_listagem, sha256: sha256(bytes),
      mimetype: o.mimetype, created_at: o.created_at,
      updated_at: o.updated_at, cache_control: o.cache_control, etag: o.etag });
  }
  return registros;
}

function inteiroEnv(nome) {
  const v = process.env[nome];
  if (v == null || v === '') return null;
  if (!/^\d+$/.test(v)) throw new SafeError(`configuração inválida: ${nome} precisa ser inteiro >= 0`);
  return Number(v);
}

// Pisos anti-vazio/parcial. Retorna o registro p/ o manifesto.
async function conferirPisos({ buckets, objetos, fixture, previousManifest }) {
  const bytesListagem = objetos.reduce((s, o) => s + (o.size_listagem || 0), 0);
  const vazio = buckets.length === 0 || objetos.length === 0;
  let vazioAutorizado = false;
  if (vazio) {
    const confirmEsperado = `coleta-vazia-autorizada:${fixture ? 'fixture-sintetica' : REF_PRODUCAO}`;
    if (process.env.MATOPIBA_BACKUP_ALLOW_EMPTY !== 'true'
        || process.env.MATOPIBA_BACKUP_ALLOW_EMPTY_CONFIRM !== confirmEsperado) {
      throw new SafeError(
        `coleta vazia recusada: buckets=${buckets.length} objetos=${objetos.length} `
        + '(chave sem visibilidade?); escape exige ALLOW_EMPTY + confirmação '
        + 'independente amarrada ao projeto, e mesmo assim o wrapper não '
        + 'envia coleta vazia nem aciona retenção por ela');
    }
    vazioAutorizado = true;
  }
  const minObjetos = inteiroEnv('MATOPIBA_BACKUP_MIN_OBJECTS');
  const minBytes = inteiroEnv('MATOPIBA_BACKUP_MIN_BYTES');
  if (minObjetos != null && objetos.length < minObjetos) {
    throw new SafeError(
      `piso anti-parcial: objetos=${objetos.length} abaixo do mínimo configurado=${minObjetos}`);
  }
  if (minBytes != null && bytesListagem < minBytes) {
    throw new SafeError(
      `piso anti-parcial: bytes_listagem=${bytesListagem} abaixo do mínimo configurado=${minBytes}`);
  }
  let anterior = null;
  const caminhoAnterior = previousManifest
    || process.env.MATOPIBA_BACKUP_PREVIOUS_MANIFEST || null;
  if (caminhoAnterior && !vazio) {
    let bruto;
    try {
      const alvo = caminhoAnterior.endsWith('.json')
        ? caminhoAnterior : path.join(caminhoAnterior, 'manifest.json');
      bruto = JSON.parse(await readFile(alvo, 'utf8'));
    } catch {
      throw new SafeError('manifesto anterior ilegível (detalhes omitidos)');
    }
    const prevObjetos = bruto?.totais?.objetos;
    const prevBytes = bruto?.totais?.bytes_baixados;
    if (!Number.isInteger(prevObjetos) || !Number.isInteger(prevBytes)) {
      throw new SafeError('manifesto anterior sem totais válidos');
    }
    const quedaMax = inteiroEnv('MATOPIBA_BACKUP_MAX_DROP_PERCENT') ?? 50;
    if (quedaMax > 99) {
      throw new SafeError('configuração inválida: MATOPIBA_BACKUP_MAX_DROP_PERCENT precisa ser 0..99');
    }
    const pisoObjetos = Math.ceil(prevObjetos * (100 - quedaMax) / 100);
    const pisoBytes = Math.ceil(prevBytes * (100 - quedaMax) / 100);
    if (objetos.length < pisoObjetos) {
      throw new SafeError(
        `queda brusca de contagem recusada: objetos=${objetos.length} `
        + `anterior=${prevObjetos} piso=${pisoObjetos} (queda máx. ${quedaMax}%)`);
    }
    if (objetos.every((o) => o.size_listagem != null) && bytesListagem < pisoBytes) {
      throw new SafeError(
        `queda brusca de bytes recusada: bytes_listagem=${bytesListagem} `
        + `anterior=${prevBytes} piso=${pisoBytes} (queda máx. ${quedaMax}%)`);
    }
    anterior = { objetos: prevObjetos, bytes_baixados: prevBytes,
      queda_max_percent: quedaMax };
  }
  return { vazio_autorizado: vazioAutorizado,
    minimo_objetos: minObjetos, minimo_bytes: minBytes, anterior };
}

export async function verificarBackup(dir) {
  let manifestRaw;
  let esperado;
  try {
    manifestRaw = await readFile(path.join(dir, 'manifest.json'));
    esperado = (await readFile(path.join(dir, 'manifest.sha256'), 'utf8'))
      .trim().split(/\s+/)[0];
  } catch {
    throw new SafeError('backup local sem manifesto legível (detalhes omitidos)');
  }
  if (!/^[0-9a-f]{64}$/.test(esperado || '') || sha256(manifestRaw) !== esperado) {
    throw new SafeError('manifest.sha256 não confere — manifesto adulterado/corrompido');
  }
  let manifest;
  try { manifest = JSON.parse(manifestRaw.toString('utf8')); } catch {
    throw new SafeError('manifesto não é JSON válido');
  }
  if (manifest?.schema !== 'matopiba-storage-backup-manifest/v2'
      || !Array.isArray(manifest.objetos) || !Array.isArray(manifest.buckets)
      || !Number.isInteger(manifest.totais?.objetos)
      || !Number.isInteger(manifest.totais?.bytes_baixados)) {
    throw new SafeError('manifesto com estrutura inválida');
  }
  const falhas = [];
  const esperados = new Set();
  for (const o of manifest.objetos) {
    if (!o || typeof o.bucket !== 'string' || !o.bucket
        || typeof o.path !== 'string' || !o.path
        || !Number.isInteger(o.size) || o.size < 0
        || !/^[0-9a-f]{64}$/.test(o.sha256 || '')) {
      falhas.push(`${idGenerico(JSON.stringify(o))}: registro inválido no manifesto`);
      continue;
    }
    const chave = `${o.bucket}/${o.path}`;
    if (esperados.has(chave)) falhas.push(`${idObjeto(o.bucket, o.path)}: duplicado no manifesto`);
    esperados.add(chave);
  }
  if (manifest.totais.objetos !== manifest.objetos.length) {
    falhas.push('totais: contagem de objetos diverge do manifesto');
  }
  const somaBytes = manifest.objetos.reduce(
    (s, o) => s + (Number.isInteger(o?.size) ? o.size : 0), 0);
  if (manifest.totais.bytes_baixados !== somaBytes) {
    falhas.push('totais: bytes divergem da soma dos objetos');
  }
  const bucketsDeclarados = new Set();
  for (const b of manifest.buckets) {
    if (b?.bucket && bucketsDeclarados.has(b.bucket)) {
      falhas.push(`${idBucket(b.bucket)}: bucket duplicado no manifesto`);
    }
    if (b?.bucket) bucketsDeclarados.add(b.bucket);
  }
  for (const b of manifest.buckets) {
    if (!b || typeof b.bucket !== 'string') {
      falhas.push(`${idGenerico(JSON.stringify(b))}: bucket inválido no manifesto`);
      continue;
    }
    const doBucket = manifest.objetos.filter((o) => o?.bucket === b.bucket);
    if (b.objetos !== doBucket.length
        || b.bytes_baixados !== doBucket.reduce((s, o) => s + (o.size || 0), 0)) {
      falhas.push(`${idBucket(b.bucket)}: resumo do bucket diverge dos objetos`);
    }
  }
  for (const o of manifest.objetos) {
    if (o?.bucket && !bucketsDeclarados.has(o.bucket)) {
      falhas.push(`${idObjeto(o.bucket, o.path)}: bucket não declarado no manifesto`);
    }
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
        if (!dirsEsperados.has(rel)) {
          falhas.push(`${idGenerico(rel)}: diretório extra fora do manifesto`);
        }
        await varrer(path.join(dirAtual, e.name), rel);
      } else if (!esperados.has(rel)) {
        falhas.push(`${idGenerico(rel)}: arquivo extra fora do manifesto`);
      }
    }
  }
  await varrer(path.join(dir, 'objetos'), '');
  let raiz;
  try { raiz = await readdir(dir, { withFileTypes: true }); } catch { raiz = []; }
  for (const e of raiz) {
    if (!['manifest.json', 'manifest.sha256', 'objetos'].includes(e.name)) {
      falhas.push(`${idGenerico(e.name)}: item extra na raiz do backup`);
    }
  }
  for (const o of manifest.objetos) {
    if (!o?.bucket || !o?.path) continue;
    const arquivo = caminhoSeguro(path.join(dir, 'objetos'), o.bucket, o.path);
    let bytes;
    try { bytes = await readFile(arquivo); } catch {
      falhas.push(`${idObjeto(o.bucket, o.path)}: ausente`);
      continue;
    }
    if (bytes.length !== o.size) {
      falhas.push(`${idObjeto(o.bucket, o.path)}: tamanho ${bytes.length} ≠ ${o.size}`);
    } else if (sha256(bytes) !== o.sha256) {
      falhas.push(`${idObjeto(o.bucket, o.path)}: sha256 diverge`);
    }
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
    if (!args.from || !args.targetBucket) {
      throw new SafeError('--restore exige --from <dir> e --target-bucket <bucket>');
    }
    // Trava de projeto ANTES de qualquer rede/escrita — inclusive fixture:
    // URL/ref de produção recusa com qualquer bucket, conhecido ou não.
    const refAlvo = conferirProjeto('restore');
    if (BUCKETS_PRODUCAO_CONHECIDOS.includes(args.targetBucket)) {
      throw new SafeError('restore recusado: alvo tem nome de bucket de produção. Use um bucket descartável privado.');
    }
    if (process.env.MATOPIBA_RESTORE_CONFIRM !== `${refAlvo}:${args.targetBucket}`) {
      throw new SafeError('Defina MATOPIBA_RESTORE_CONFIRM=<ref-descartável>:<bucket-alvo> exatos.');
    }
    const { manifest, falhas } = await verificarBackup(args.from);
    if (falhas.length) {
      throw new SafeError(`backup local não confere (${falhas.length} falhas); restore abortado`);
    }
    if (manifest.origem?.project_ref && manifest.origem.project_ref === refAlvo) {
      throw new SafeError('restore recusado: alvo é o mesmo projeto de origem do backup.');
    }
    const bucketsOrigem = new Set((manifest.buckets || []).map((b) => b.bucket));
    if (bucketsOrigem.has(args.targetBucket)) {
      throw new SafeError('restore recusado: alvo tem nome de bucket presente na origem do backup.');
    }
    const fonte = args.fixture ? fonteFixture(args.fixture) : fonteSupabase('restore');
    // Bucket-alvo precisa existir e ser PRIVADO (restore nunca expõe
    // objeto em bucket público). Fixture: diretório local é privado por
    // construção e pode ser criado; bucket declarado público em
    // buckets.json é recusado igual ao real.
    let bucketsAlvo;
    try { bucketsAlvo = await fonte.listarBuckets(); } catch (e) {
      if (e instanceof SafeError) throw e;
      throw new SafeError('listagem de buckets do alvo falhou (detalhes omitidos)');
    }
    const alvo = bucketsAlvo.find((b) => b.id === args.targetBucket);
    if (alvo && alvo.public) {
      throw new SafeError('restore recusado: bucket-alvo é público; exige bucket privado.');
    }
    if (!alvo && !args.fixture) {
      throw new SafeError('restore recusado: bucket-alvo inexistente; crie-o privado antes (restore não cria bucket).');
    }
    if (!alvo && args.fixture) {
      await mkdir(path.join(args.fixture, args.targetBucket),
        { recursive: true, mode: 0o700 });
    }
    // Idempotência: inventário atual do alvo decide enviar × manter.
    // Presente e íntegro = mantido; presente e divergente = aborta sem
    // sobrescrever; ausente = envia com x-upsert=false e re-baixa.
    const existentes = new Map(
      (await listarObjetos(fonte, args.targetBucket)).map((o) => [o.path, o]));
    let conferidos = 0;
    let enviados = 0;
    let jaExistentes = 0;
    for (const o of manifest.objetos) {
      const destino = `${o.bucket}/${o.path}`;
      const bytes = await readFile(
        caminhoSeguro(path.join(args.from, 'objetos'), o.bucket, o.path));
      if (existentes.has(destino)) {
        let atual;
        try { atual = await fonte.baixar(args.targetBucket, destino); } catch {
          throw new SafeError(`restore: leitura do já existente falhou: ${idObjeto(o.bucket, o.path)}`);
        }
        if (atual.length !== o.size || sha256(atual) !== o.sha256) {
          throw new SafeError(
            `restore recusado: objeto já existe divergente no alvo, sem sobrescrever: ${idObjeto(o.bucket, o.path)}`);
        }
        jaExistentes++;
        conferidos++;
        continue;
      }
      try {
        await fonte.subir(args.targetBucket, destino, bytes, o.mimetype);
      } catch (e) {
        const status = Number.isInteger(e?.status) ? ` HTTP ${e.status}` : '';
        throw new SafeError(`restore: upload falhou${status}: ${idObjeto(o.bucket, o.path)}`);
      }
      enviados++;
      let volta;
      try { volta = await fonte.baixar(args.targetBucket, destino); } catch {
        throw new SafeError(`restore: re-download de conferência falhou: ${idObjeto(o.bucket, o.path)}`);
      }
      if (volta.length !== o.size || sha256(volta) !== o.sha256) {
        throw new SafeError(
          `restore diverge: ${idObjeto(o.bucket, o.path)} — prova de restauração FALHOU`);
      }
      conferidos++;
    }
    const esperadosAlvo = new Set(manifest.objetos.map((o) => `${o.bucket}/${o.path}`));
    const extrasNoAlvo = [...existentes.keys()]
      .filter((p) => !esperadosAlvo.has(p)).length;
    console.log(JSON.stringify({ modo: 'restore',
      alvo_id: idBucket(args.targetBucket), alvo_privado: true,
      sintetico: Boolean(args.fixture),
      objetos: manifest.objetos.length, conferidos,
      enviados, ja_existentes: jaExistentes, extras_no_alvo: extrasNoAlvo },
    null, 2));
    return;
  }

  // Gates antes de qualquer chamada de rede: projeto certo + confirmação
  // amarrada ao ref de produção. Fixture sintética dispensa ambos (sem rede).
  if (!args.fixture) conferirProjeto('backup');
  if (args.apply && !args.fixture
      && process.env.MATOPIBA_BACKUP_CONFIRM !== `backup-storage-producao:${REF_PRODUCAO}`) {
    throw new SafeError('--apply exige confirmação exata amarrada ao ref de produção (gate de Jordão).');
  }
  const fonte = args.fixture ? fonteFixture(args.fixture) : fonteSupabase('backup');
  const inicial = await inventario(fonte, args.buckets);
  const { buckets, objetos } = inicial;
  const porBucketListagem = resumoListagem(buckets, objetos);

  if (!args.apply) {
    console.log(JSON.stringify({ modo: 'dry-run',
      projeto: args.fixture ? 'fixture-sintetica' : 'producao',
      buckets: porBucketListagem,
      objetos: objetos.length,
      bytes_listagem: porBucketListagem.reduce((s, b) => s + b.bytes_listagem, 0),
      nota: 'bytes da LISTAGEM, nada baixado/gravado; --apply exige gate + confirmação com ref' }, null, 2));
    return;
  }

  const piso = await conferirPisos({ buckets, objetos,
    fixture: Boolean(args.fixture), previousManifest: args.previousManifest });
  if (!args.dest) throw new SafeError('--apply exige --dest <diretório novo>');
  if (existsSync(path.join(args.dest, 'manifest.json'))) {
    throw new SafeError('destino já contém um backup (manifest.json) — use diretório novo, nunca sobrescreva.');
  }

  // Metadado ausente torna a reconciliação não verificável: abortar antes
  // de baixar qualquer byte (fail-closed, sem coleta parcial inútil).
  const semMetadado = objetos.filter(
    (o) => o.size_listagem == null || !o.etag || !o.updated_at).length;
  if (semMetadado > 0) {
    throw new SafeError(
      `reconciliação não verificável: ${semMetadado} objeto(s) sem `
      + 'tamanho/etag/updated_at na listagem; coleta abortada');
  }
  const registros = await coletarObjetos(fonte, objetos, args.dest);

  // Reconciliação final: relistar e comparar antes de selar o manifesto.
  // Divergência aborta sem manifesto (coleta parcial nunca vira backup).
  // Limite honesto: a Storage API não oferece snapshot transacional;
  // isto detecta mudança entre as duas listagens, não garante atomicidade
  // contra escrita concorrente após a relistagem.
  const final = await inventario(fonte, args.buckets);
  const reconciliacao = reconciliarInventarios(inicial, final);

  const porBucket = resumoManifesto(buckets, registros);
  // Fotos data_url vivem no BANCO (usuarios.foto_url), fora do Storage:
  // este backup NÃO as contém. O manifesto registra o fato e, se a janela
  // fornecer o inventário Q3 (--q3-json), embute contagens + hash do arquivo
  // p/ alinhar backup do banco × Storage no tempo. Sem Q3 = pendência
  // explícita no manifesto, nunca silêncio.
  let dataUrl = { status: 'pendente_inventario_q3',
    nota: 'usuarios.foto_url data_url fora do Storage; alinhar com backup do banco da mesma janela' };
  if (args.q3Json) {
    let bruto;
    try { bruto = await readFile(args.q3Json); } catch {
      throw new SafeError('arquivo Q3 ilegível (detalhes omitidos)');
    }
    let q3;
    try { q3 = JSON.parse(bruto.toString('utf8')); } catch {
      throw new SafeError('arquivo Q3 não é JSON válido');
    }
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
    piso,
    reconciliacao,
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
  console.log(JSON.stringify({ modo: 'apply',
    objetos: registros.length,
    buckets: resumoListagem(buckets, objetos),
    bytes_baixados: registros.reduce((s, o) => s + o.size, 0),
    vazio_autorizado: piso.vazio_autorizado,
    reconciliacao,
    data_url_fora_do_storage: dataUrl.status,
    hashes_conferidos: registros.length - falhas.length, falhas }, null, 2));
  if (falhas.length) process.exit(1);
}

const executadoDireto = process.argv[1]
  && import.meta.url === pathToFileURL(process.argv[1]).href;
if (executadoDireto) {
  main().catch((e) => {
    if (e instanceof SafeError) {
      console.error(`ERRO: ${e.message}`);
    } else {
      // Mensagem original pode ecoar caminho/rota/segredo: nunca imprimir.
      const codigo = /^[A-Z0-9_]+$/.test(e?.code || '') ? e.code : 'desconhecido';
      console.error(`ERRO: falha interna não detalhada (codigo=${codigo}); `
        + 'nomes/caminhos omitidos por segurança');
    }
    process.exit(2);
  });
}
