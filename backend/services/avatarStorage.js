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
function uidSeguro(uid){return typeof uid==='string'&&uid.length>0&&uid!=='.'&&uid!=='..'&&!/[\\/#?%]/.test(uid);}
function pathAvatar(uid, mimetype, agora = Date.now(), sufixo = '') {
  const ext = extensaoAvatar(mimetype);
  if (!uidSeguro(uid) || !ext) return null;
  const unico=sufixo?`_${String(sufixo).replace(/[^a-zA-Z0-9-]/g,'')}`:'';
  return `${uid}/profile_${agora}${unico}${ext}`;
}

function pathAvatarLegado(uid, mimetype, agora = Date.now(), sufixo = '') {
  const ext = extensaoAvatar(mimetype);
  if (!uidSeguro(uid) || !ext) return null;
  const unico=sufixo?`_${String(sufixo).replace(/[^a-zA-Z0-9-]/g,'')}`:'';
  return `avatars/${uid}/profile_${agora}${unico}${ext}`;
}

// Bucket ainda não criado (migration 151 não aplicada) é o único erro que
// autoriza o fallback legado; qualquer outro erro de storage é falha real.
function bucketInexistente(error) {
  if (!error) return false;
  const textos=[error.message,error.error,error.code,error.name].filter(Boolean).map(String).join(' ');
  return /bucket not found/i.test(textos);
}
function detectarMimeAvatar(buffer){
  if(!buffer||buffer.length<3)return null;
  if(buffer[0]===0xff&&buffer[1]===0xd8&&buffer[2]===0xff)return'image/jpeg';
  if(buffer.length>=8&&buffer.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))return'image/png';
  if(buffer.length>=12&&buffer.toString('ascii',0,4)==='RIFF'&&buffer.toString('ascii',8,12)==='WEBP')return'image/webp';
  return null;
}

// URL pública legada .../object/public/comprovantes/avatars/<uid>/<arq>
// -> path no bucket novo <uid>/<arq>. Qualquer outra coisa -> null.
function pathNovoDeUrlLegada(fotoUrl) {
  if (!fotoUrl || typeof fotoUrl !== 'string') return null;
  let u; try { u = new URL(fotoUrl); } catch (_) { return null; }
  let dec; try { dec = u.pathname.split('/').filter(Boolean).map((x) => decodeURIComponent(x)); } catch (_) { return null; }
  const esperado = ['storage','v1','object','public','comprovantes','avatars'];
  if (dec.length !== 8 || !esperado.every((v,i) => dec[i] === v)) return null;
  if ([dec[6], dec[7]].some((x) => !x || x === '.' || x === '..' || /[\\/]/.test(x))) return null;
  return `${dec[6]}/${dec[7]}`;
}

module.exports = {
  BUCKET_AVATARS,
  BUCKET_LEGADO,
  extensaoAvatar,
  pathAvatar,
  pathAvatarLegado,
  bucketInexistente,
  detectarMimeAvatar,
  pathNovoDeUrlLegada,
};
