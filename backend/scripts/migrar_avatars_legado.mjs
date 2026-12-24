// Copia avatares legados comprovantes/avatars/<uid>/<arq> para o bucket
// público `avatars` (<uid>/<arq>) e regrava usuarios.foto_url.
//
// NÃO roda sozinho: dry-run é o padrão. Aplicar exige --apply explícito,
// depois da migration 151 aplicada e com gate de Jordão (janela Storage).
// Idempotente: objeto já copiado é pulado (upsert no mesmo path) e
// foto_url já apontando para o bucket novo não é tocada. Não apaga nada
// do bucket legado — a limpeza é etapa posterior, após o flip privado.
//
// Uso:
//   SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... \
//     node scripts/migrar_avatars_legado.mjs          # dry-run
//   ... node scripts/migrar_avatars_legado.mjs --apply
//
// Saída só com contagens (sem listar uid/URL/PII).

import { createClient } from '@supabase/supabase-js';

const APPLY = process.argv.includes('--apply');
const url = process.env.SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  console.error('Defina SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY (nunca no código/chat).');
  process.exit(2);
}
const supabase = createClient(url, key, { auth: { persistSession: false } });

async function listarPastas(bucket, prefixo) {
  const { data, error } = await supabase.storage.from(bucket).list(prefixo, { limit: 1000 });
  if (error) throw new Error(`list ${bucket}/${prefixo}: ${error.message}`);
  return data || [];
}

async function main() {
  // 1) Inventário legado: comprovantes/avatars/<uid>/<arquivo>
  const pastas = await listarPastas('comprovantes', 'avatars');
  let objetos = 0;
  const copias = [];
  for (const pasta of pastas) {
    if (pasta.id) continue; // arquivo solto na raiz de avatars/, sem uid: ignorar e contar à parte
    const arquivos = await listarPastas('comprovantes', `avatars/${pasta.name}`);
    for (const arq of arquivos) {
      if (!arq.id) continue;
      objetos += 1;
      copias.push({ de: `avatars/${pasta.name}/${arq.name}`, para: `${pasta.name}/${arq.name}` });
    }
  }

  // 2) foto_url legadas apontando para comprovantes/avatars/
  const { data: usuarios, error } = await supabase
    .from('usuarios')
    .select('id, foto_url')
    .like('foto_url', '%/object/public/comprovantes/avatars/%');
  if (error) throw new Error(`usuarios: ${error.message}`);

  console.log(JSON.stringify({
    modo: APPLY ? 'apply' : 'dry-run',
    objetos_legados: objetos,
    usuarios_foto_legada: (usuarios || []).length,
  }));
  if (!APPLY) {
    console.log('Dry-run: nada copiado nem regravado. Reexecute com --apply na janela aprovada.');
    return;
  }

  // 3) Copiar (download legado -> upload novo, mesmo path relativo)
  let copiados = 0;
  for (const { de, para } of copias) {
    const { data: blob, error: dlErr } = await supabase.storage.from('comprovantes').download(de);
    if (dlErr) throw new Error(`download legado falhou (${copiados}/${copias.length}): ${dlErr.message}`);
    const { error: upErr } = await supabase.storage.from('avatars')
      .upload(para, blob, { contentType: blob.type || 'image/jpeg', upsert: true });
    if (upErr) throw new Error(`upload avatars falhou (${copiados}/${copias.length}): ${upErr.message}`);
    copiados += 1;
  }

  // 4) Regravar foto_url só de quem ainda aponta para o legado
  let regravados = 0;
  for (const u of usuarios || []) {
    const m = String(u.foto_url).match(/\/object\/public\/comprovantes\/avatars\/(.+)$/);
    if (!m) continue;
    const { data: urlData } = supabase.storage.from('avatars').getPublicUrl(decodeURIComponent(m[1]));
    const { error: upErr } = await supabase.from('usuarios')
      .update({ foto_url: urlData.publicUrl }).eq('id', u.id)
      .like('foto_url', '%/object/public/comprovantes/avatars/%');
    if (upErr) throw new Error(`update foto_url falhou (${regravados}): ${upErr.message}`);
    regravados += 1;
  }
  console.log(JSON.stringify({ copiados, foto_url_regravados: regravados }));
}

main().catch((e) => { console.error(e.message); process.exit(1); });
