'use strict';

// Validação de transporte de `usuarios.foto_url` recebido do corpo da
// requisição (createMotorista / createUsuario / updateUsuario no
// adminController).
//
// Contexto (auditoria 2026-12-27, integração #914 × #915): o campo era
// gravado sem validação — URL externa arbitrária (tracking/integridade:
// painel e app renderizam a foto direto via <img>/NetworkImage),
// esquemas perigosos (javascript:, data:text/html, SVG com script) e,
// o ponto desta integração, o data URL do painel era gravado CRU em
// `usuarios.foto_url`, contornando o sanitizador Sharp da #915: EXIF/GPS
// da foto de celular ficava persistido em texto na linha e era servido a
// quem abrisse a tela, fora do Storage e fora da migração de avatar.
//
// Contrato pós-integração — `foto_url` persistido é SOMENTE:
//  1. null / '' (sem foto; '' é o "remover foto" do painel);
//  2. URL pública do Storage do próprio projeto, nos dois caminhos de
//     avatar: .../object/public/avatars/<uid>/<arquivo> (bucket novo) e
//     .../object/public/comprovantes/avatars/<uid>/<arquivo> (legado,
//     enquanto a migration 151/cópia não concluem) — mas só a URL do
//     objeto NOVO publicado por fotoPainel.js com bytes sanitizados.
//     Referência NOVA informada no corpo (mesmo do próprio usuário) NÃO
//     é gravada como veio: propriedade do objeto não prova ausência de
//     EXIF/GPS (objeto legado pode ainda carregá-los); fotoPainel baixa,
//     valida, sanitiza e republica em objeto novo, sem sobrescrever o
//     antigo. Só o valor antigo repetido idêntico (item 3) é preservado;
//  3. valor antigo já gravado, repetido idêntico no update (grandfather:
//     editar nome/telefone não quebra por foto antiga; nada é apagado
//     nem migrado por este caminho).
//
// O data:image/...;base64 do painel (FileReader.readAsDataURL em
// Usuários/Motoristas) continua sendo o TRANSPORTE aceito, mas nunca o
// valor persistido: `services/fotoPainel.js` decodifica, sanitiza com
// Sharp (EXIF/GPS removidos, orientação aplicada) ANTES de qualquer
// escrita, publica os bytes sanitizados no Storage e só então grava a
// URL pública (item 2). Este módulo só valida o transporte e extrai os
// bytes; quem chama NUNCA grava o data URL.
//
// GIF saiu da allowlist: o sanitizador bloqueia o loader GIF no libvips
// (mesma allowlist JPEG/PNG/WebP do upload de foto de perfil). Foto GIF
// antiga já gravada segue pelo grandfather; GIF novo é recusado com
// mensagem clara.

const MENSAGEM_FOTO_URL_INVALIDA =
  'Foto inválida: envie uma imagem JPEG, PNG ou WebP, ou use o upload de foto de perfil.';
const MENSAGEM_FOTO_GRANDE =
  'Foto muito grande: envie uma imagem de até 1,4 MB.';

// Teto do data URL decodificado, alinhado ao parser JSON de 2mb do
// server.js (2.097.152 bytes). Base64 infla 4/3: 1,5 MiB decodificado
// viraria 2.097.152 caracteres só de base64, mais prefixo
// `data:image/jpeg;base64,` e os demais campos do JSON — ou seja, o teto
// antigo de 1,5 MiB era inalcançável: o parser recusava antes (413) e o
// validador nunca via a foto. 1.400 KiB decodificado = 1.911.468
// caracteres de base64, deixando ~185 KB para prefixo e demais campos
// (nome, e-mail, permissões etc. somam poucos KB): toda foto acima do
// teto chega ao validador e recebe 400 com mensagem própria, em vez de
// morrer no parser. Não subir o limite global do parser por causa da
// foto: 2mb protege todas as rotas JSON contra DoS por payload, e a foto
// sanitizada vai para o Storage — o teto aqui é só de transporte.
const MAX_BYTES_DATA_URL = 1400 * 1024;
const MAX_CARACTERES_URL = 2048;

const MIME_DATA_URL = {
  'image/jpeg': (b) => b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  'image/png': (b) => b.length >= 8
    && b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
  'image/webp': (b) => b.length >= 12
    && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP',
};

function segmentoSeguro(s) {
  return typeof s === 'string' && s.length > 0 && s !== '.' && s !== '..'
    && !/[\\/\0-\x1f\x7f#?%]/.test(s);
}

// Extrai { mime, buffer } de um data URL válido, ou { erro }.
// Base64 canônico: re-codificar tem de reproduzir a entrada (barra lixo
// que o decodificador tolerante do Node aceitaria em silêncio).
function extrairDataUrlFoto(valor) {
  const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(valor);
  if (!m) return { erro: MENSAGEM_FOTO_URL_INVALIDA };
  const [, mime, base64] = m;
  if (base64.length % 4 !== 0) return { erro: MENSAGEM_FOTO_URL_INVALIDA };
  let buffer;
  try { buffer = Buffer.from(base64, 'base64'); } catch (_) {
    return { erro: MENSAGEM_FOTO_URL_INVALIDA };
  }
  if (buffer.length === 0) return { erro: MENSAGEM_FOTO_URL_INVALIDA };
  if (buffer.length > MAX_BYTES_DATA_URL) return { erro: MENSAGEM_FOTO_GRANDE };
  if (buffer.toString('base64') !== base64) return { erro: MENSAGEM_FOTO_URL_INVALIDA };
  if (!MIME_DATA_URL[mime](buffer)) return { erro: MENSAGEM_FOTO_URL_INVALIDA };
  return { mime, buffer };
}

// URL pública de avatar do próprio Storage -> { uid, bucket, path } do
// objeto referenciado, ou null. Bucket novo: avatars/<uid>/<arquivo>;
// legado: comprovantes/avatars/<uid>/<arquivo> — só o prefixo de
// avatar; URL pública de comprovante financeiro NÃO é foto de perfil.
// bucket/path permitem a fotoPainel baixar o objeto e sanitizar os
// bytes antes de republicar (referência nova nunca é aceita crua).
function analisarUrlAvatarStorage(valor, supabaseUrl) {
  if (typeof valor !== 'string' || valor.length > MAX_CARACTERES_URL) return null;
  let hostEsperado = null;
  try { hostEsperado = new URL(supabaseUrl).host; } catch (_) { return null; }
  if (!hostEsperado) return null;
  let u;
  try { u = new URL(valor); } catch (_) { return null; }
  if (u.protocol !== 'https:') return null;
  if (u.username || u.password) return null;
  if (u.host !== hostEsperado) return null;
  if (u.hash) return null;
  let dec;
  try {
    dec = u.pathname.split('/').filter(Boolean).map((x) => decodeURIComponent(x));
  } catch (_) { return null; }
  const base = ['storage', 'v1', 'object', 'public'];
  if (!base.every((v, i) => dec[i] === v)) return null;
  if (dec[4] === 'avatars') {
    return dec.length === 7 && segmentoSeguro(dec[5]) && segmentoSeguro(dec[6])
      ? { uid: dec[5], bucket: 'avatars', path: `${dec[5]}/${dec[6]}` }
      : null;
  }
  if (dec[4] === 'comprovantes' && dec[5] === 'avatars') {
    return dec.length === 8 && segmentoSeguro(dec[6]) && segmentoSeguro(dec[7])
      ? { uid: dec[6], bucket: 'comprovantes', path: `avatars/${dec[6]}/${dec[7]}` }
      : null;
  }
  return null;
}

// Retorna { ok:true } ou { ok:false, erro }. `undefined`/`null`/`''`
// são "sem foto" e passam (quem chama decide gravar null ou '').
// ATENÇÃO: ok para data URL significa transporte válido, NÃO valor
// persistível — ver contrato no topo; use fotoPainel.prepararFotoPainel.
function validarFotoUrl(fotoUrl, opcoes = {}) {
  if (fotoUrl === undefined || fotoUrl === null || fotoUrl === '') return { ok: true };
  if (typeof fotoUrl !== 'string') return { ok: false, erro: MENSAGEM_FOTO_URL_INVALIDA };
  if (fotoUrl !== fotoUrl.trim()) return { ok: false, erro: MENSAGEM_FOTO_URL_INVALIDA };
  if (fotoUrl.startsWith('data:')) {
    const extraido = extrairDataUrlFoto(fotoUrl);
    return extraido.erro ? { ok: false, erro: extraido.erro } : { ok: true };
  }
  const supabaseUrl = opcoes.supabaseUrl !== undefined
    ? opcoes.supabaseUrl
    : process.env.SUPABASE_URL;
  return analisarUrlAvatarStorage(fotoUrl, supabaseUrl)
    ? { ok: true }
    : { ok: false, erro: MENSAGEM_FOTO_URL_INVALIDA };
}

module.exports = {
  validarFotoUrl,
  extrairDataUrlFoto,
  analisarUrlAvatarStorage,
  MENSAGEM_FOTO_URL_INVALIDA,
  MENSAGEM_FOTO_GRANDE,
  MAX_BYTES_DATA_URL,
  MAX_CARACTERES_URL,
};
