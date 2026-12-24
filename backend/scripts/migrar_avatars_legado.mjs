// Migração legada de avatares: dry-run padrão, sem PII nos logs.
// --apply exige gate operacional, migration 151 aplicada e projeto esperado.
import { createClient } from '@supabase/supabase-js';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { executarMigracao, listarPaginado } = require('../services/avatarMigracaoLegado.js');
const args=process.argv.slice(2);
if(args.some(a=>a!=='--apply')||args.filter(a=>a==='--apply').length>1){console.error('Uso: migrar_avatars_legado.mjs [--apply]');process.exit(2);}
const APPLY = args.includes('--apply');
const url = process.env.SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
const projectRef = process.env.MATOPIBA_SUPABASE_PROJECT_REF;
if (!url || !key || !projectRef) { console.error('Defina SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY e MATOPIBA_SUPABASE_PROJECT_REF.'); process.exit(2); }
let host; try { host = new URL(url).host; } catch { console.error('SUPABASE_URL inválida.'); process.exit(2); }
if (host !== `${projectRef}.supabase.co`) { console.error('Projeto Supabase divergente do esperado; execução recusada.'); process.exit(2); }
const supabase = createClient(url, key, { auth: { persistSession: false } });
const storage = {
  list: (bucket, prefixo, { limit, offset }) => supabase.storage.from(bucket).list(prefixo, { limit, offset, sortBy: { column: 'name', order: 'asc' } }),
  download: (bucket, path) => supabase.storage.from(bucket).download(path),
  upload: (bucket, path, bytes, opts) => supabase.storage.from(bucket).upload(path, bytes, opts),
  getPublicUrl: (bucket, path) => supabase.storage.from(bucket).getPublicUrl(path).data.publicUrl,
};
const db = {
  listarUsuarios: () => listarPaginado(({ limit, offset }) => supabase.from('usuarios')
    .select('id, foto_url').not('foto_url', 'is', null).order('id', { ascending: true })
    .range(offset, offset + limit - 1), 1000),
  atualizarFotoUrl: ({ id, fotoUrlAntiga, fotoUrlNova }) => supabase.from('usuarios')
    .update({ foto_url: fotoUrlNova }).eq('id', id).eq('foto_url', fotoUrlAntiga).select('id'),
};
async function precheck() {
  const origem = await supabase.storage.getBucket('comprovantes');
  if (origem.error || !origem.data) return { ok: false, motivo: 'bucket_origem_indisponivel' };
  const destino = await supabase.storage.getBucket('avatars');
  if (destino.error || !destino.data) return { ok: false, motivo: 'migration151_nao_aplicada' };
  const d = destino.data;
  const mimes = [...(d.allowed_mime_types || [])].sort().join(',');
  if (d.public !== true || Number(d.file_size_limit) !== 10485760 || mimes !== 'image/jpeg,image/png,image/webp')
    return { ok: false, motivo: 'bucket_destino_configuracao_divergente' };
  const leitura = await supabase.from('usuarios').select('id').limit(1);
  if (leitura.error) return { ok: false, motivo: 'sem_permissao_leitura_referencias' };
  return { ok: true };
}
const relatorio = await executarMigracao({ storage, db, apply: APPLY, pageSize: 100, hostEsperado: host, precheck });
console.log(JSON.stringify(relatorio, null, 2));
if (relatorio.resultado === 'bloqueado' || relatorio.resultado === 'concluido_com_excecoes') process.exit(1);
