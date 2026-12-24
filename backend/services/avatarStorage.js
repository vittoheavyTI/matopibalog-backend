'use strict';

// Avatar em bucket público próprio (`avatars`), separado de `comprovantes`
// (documento financeiro, a privatizar). Foto de perfil é consumida direto
// por painel/app via URL pública em usuarios.foto_url — sem signed URL,
// sem mudança nos consumidores e sem APK novo.
//
// Sequência segura: migration 151 (cria o bucket) + cópia do legado
// (scripts/migrar_avatars_legado.mjs) ANTES do flip de `comprovantes`.
// Se este código subir antes da 151, o upload cai no caminho legado
// (comprovantes/avatars/...) com log de alerta — nunca quebra a foto.

const BUCKET_AVATARS = 'avatars';
const BUCKET_LEGADO = 'comprovantes';

// Extensão derivada do MIME já validado (allowlist + magic bytes no
// middleware de upload), nunca do nome original do arquivo.
const EXT_POR_MIME = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
};

function extensaoAvatar(mimetype) {
  return EXT_POR_MIME[mimetype] || null;
}

// Path no bucket novo: <uid>/profile_<timestamp>.<ext> (nome único por
// upload evita cache congelado do NetworkImage/painel).
function pathAvatar(uid, mimetype, agora = Date.now()) {
  const ext = extensaoAvatar(mimetype);
  if (!uid || !ext) return null;
  return `${uid}/profile_${agora}${ext}`;
}

function pathAvatarLegado(uid, mimetype, agora = Date.now()) {
  const ext = extensaoAvatar(mimetype);
  if (!uid || !ext) return null;
  return `avatars/${uid}/profile_${agora}${ext}`;
}

// Bucket ainda não criado (migration 151 não aplicada) é o único erro que
// autoriza o fallback legado; qualquer outro erro de storage é falha real.
function bucketInexistente(error) {
  if (!error) return false;
  const msg = String(error.message || error || '');
  return /bucket not found/i.test(msg) || error.statusCode === '404' || error.status === 404;
}

// URL pública legada .../object/public/comprovantes/avatars/<uid>/<arq>
// -> path no bucket novo <uid>/<arq>. Qualquer outra coisa -> null.
function pathNovoDeUrlLegada(fotoUrl) {
  if (!fotoUrl || typeof fotoUrl !== 'string') return null;
  const m = fotoUrl.match(/\/storage\/v1\/object\/public\/comprovantes\/avatars\/(.+)$/);
  if (!m) return null;
  try {
    return decodeURIComponent(m[1].split('?')[0]);
  } catch (_) {
    return m[1].split('?')[0];
  }
}

module.exports = {
  BUCKET_AVATARS,
  BUCKET_LEGADO,
  extensaoAvatar,
  pathAvatar,
  pathAvatarLegado,
  bucketInexistente,
  pathNovoDeUrlLegada,
};
