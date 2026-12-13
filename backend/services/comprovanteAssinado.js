'use strict';

// Migração do bucket público `comprovantes` para privado (Frente B) — fase 1,
// sem quebrar URLs existentes:
//  - uploads novos gravam só o PATH em foto_url (nunca URL pública);
//  - leitura (lista/detalhe/criação) devolve signed URL de curta duração,
//    tanto para path novo quanto para URL pública legada já gravada
//    (extraímos o path dela e assinamos);
//  - URL externa (outro host/bucket) passa intacta.
// Com isso, tornar o bucket privado depois (gate do dono, ver
// docs/bucket-comprovantes-privado.md) não quebra painel/app: eles já
// consomem signed URL da API. Avatar (usuarios.foto_url) fica fora desta
// fase — é consumido direto em várias telas e exige frente própria.

const BUCKET = 'comprovantes';
const TTL_SEGUNDOS = 3600;

function extrairPathComprovante(valor) {
  if (!valor || typeof valor !== 'string') return null;
  const texto = valor.trim();
  if (!texto) return null;
  if (!/^https?:\/\//i.test(texto)) {
    // Path puro gravado pela fase 1.
    return texto.replace(/^\/+/, '');
  }
  const marcador = `/storage/v1/object/public/${BUCKET}/`;
  const idx = texto.indexOf(marcador);
  if (idx === -1) return null; // URL externa/assinada: não mexer
  const resto = texto.slice(idx + marcador.length).split('?')[0];
  try {
    return decodeURIComponent(resto);
  } catch (_) {
    return resto;
  }
}

async function assinarLinhas(supabase, rows) {
  const lista = Array.isArray(rows) ? rows : [rows];
  const paths = [];
  const porLinha = lista.map((row) => {
    const path = row ? extrairPathComprovante(row.foto_url) : null;
    if (path) paths.push(path);
    return path;
  });
  if (!paths.length) return rows;
  try {
    const { data, error } = await supabase.storage
      .from(BUCKET)
      .createSignedUrls([...new Set(paths)], TTL_SEGUNDOS);
    if (error) throw error;
    const urlPorPath = new Map();
    for (const item of data || []) {
      if (item?.path && item?.signedUrl) urlPorPath.set(item.path, item.signedUrl);
    }
    const assinadas = lista.map((row, i) => {
      const path = porLinha[i];
      if (!path || !urlPorPath.has(path)) return row;
      return { ...row, foto_url: urlPorPath.get(path) };
    });
    return Array.isArray(rows) ? assinadas : assinadas[0];
  } catch (_) {
    // Assinar falhou: devolve como está (URL pública legada ainda funciona
    // enquanto o bucket for público; path puro não vaza conteúdo).
    return rows;
  }
}

module.exports = { extrairPathComprovante, assinarLinhas, BUCKET_COMPROVANTES: BUCKET };
