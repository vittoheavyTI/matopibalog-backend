'use strict';

// Validação de `usuarios.foto_url` recebido do corpo da requisição
// (createMotorista / createUsuario / updateUsuario no adminController).
//
// Contexto (auditoria 2026-12-27): o campo era gravado sem nenhuma
// validação — qualquer string entrava, inclusive URL externa arbitrária
// (tracking/integridade: painel e app renderizam a foto direto via
// <img>/NetworkImage, então um host de terceiro passa a ver IP/UA de
// quem abre a tela e pode trocar o conteúdo depois) e esquemas perigosos
// para consumidores futuros (javascript:, data:text/html, SVG com script).
// Não há SSRF hoje: nenhum código do backend busca foto_url no servidor
// (a migração de avatar só faz parse e baixa pelo path via Storage API).
//
// Valores legítimos atuais, que NÃO podem quebrar:
//  1. null / '' (sem foto; '' é o "remover foto" do painel);
//  2. data:image/...;base64 — o painel (Usuários e Motoristas) lê o
//     arquivo com FileReader.readAsDataURL e envia a foto assim no
//     criar/editar. É o fluxo vigente, não um legado morto;
//  3. URL pública do Storage do próprio projeto, nos dois caminhos de
//     avatar: .../object/public/avatars/<uid>/<arquivo> (bucket novo) e
//     .../object/public/comprovantes/avatars/<uid>/<arquivo> (legado,
//     enquanto a migration 151/cópia não concluem). O painel também
//     devolve o foto_url atual sem alteração ao editar — round-trip.
//
// Todo o resto é recusado na escrita. Valor já gravado fora da allowlist
// não é apagado nem bloqueia edição de outros campos: o updateUsuario
// aceita a repetição idêntica do valor atual (grandfather) e só recusa
// valor NOVO fora da allowlist.

const MENSAGEM_FOTO_URL_INVALIDA =
  'Foto inválida: envie uma imagem JPEG, PNG, WebP ou GIF, ou use o upload de foto de perfil.';

// Teto do data URL decodificado. O corpo JSON já é limitado a 2mb no
// server.js; 1,5 MiB de imagem (~2 MB em base64) fica abaixo disso e
// barra foto gigante gravada em texto na linha do usuário (o campo volta
// em listagens e no /auth/me).
const MAX_BYTES_DATA_URL = 1536 * 1024;
const MAX_CARACTERES_URL = 2048;

const MIME_DATA_URL = {
  'image/jpeg': (b) => b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  'image/png': (b) => b.length >= 8
    && b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
  'image/webp': (b) => b.length >= 12
    && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP',
  'image/gif': (b) => b.length >= 6
    && (b.toString('ascii', 0, 6) === 'GIF87a' || b.toString('ascii', 0, 6) === 'GIF89a'),
};

function segmentoSeguro(s) {
  return typeof s === 'string' && s.length > 0 && s !== '.' && s !== '..'
    && !/[\\/\0-\x1f\x7f#?%]/.test(s);
}

function validarDataUrl(valor) {
  const m = /^data:(image\/(?:jpeg|png|webp|gif));base64,([A-Za-z0-9+/]+={0,2})$/.exec(valor);
  if (!m) return false;
  const [, mime, base64] = m;
  if (base64.length % 4 !== 0) return false;
  let bytes;
  try { bytes = Buffer.from(base64, 'base64'); } catch (_) { return false; }
  if (bytes.length === 0 || bytes.length > MAX_BYTES_DATA_URL) return false;
  // Base64 canônico: re-codificar tem de reproduzir a entrada (barra
  // lixo que o decodificador tolerante do Node aceitaria em silêncio).
  if (bytes.toString('base64') !== base64) return false;
  return MIME_DATA_URL[mime](bytes);
}

function validarUrlStorage(valor, supabaseUrl) {
  if (valor.length > MAX_CARACTERES_URL) return false;
  let hostEsperado = null;
  try { hostEsperado = new URL(supabaseUrl).host; } catch (_) { return false; }
  if (!hostEsperado) return false;
  let u;
  try { u = new URL(valor); } catch (_) { return false; }
  if (u.protocol !== 'https:') return false;
  if (u.username || u.password) return false;
  if (u.host !== hostEsperado) return false;
  if (u.hash) return false;
  let dec;
  try {
    dec = u.pathname.split('/').filter(Boolean).map((x) => decodeURIComponent(x));
  } catch (_) { return false; }
  const base = ['storage', 'v1', 'object', 'public'];
  if (!base.every((v, i) => dec[i] === v)) return false;
  // Bucket novo: avatars/<uid>/<arquivo>
  if (dec[4] === 'avatars') {
    return dec.length === 7 && segmentoSeguro(dec[5]) && segmentoSeguro(dec[6]);
  }
  // Legado: comprovantes/avatars/<uid>/<arquivo> — só o prefixo de
  // avatar; URL pública de comprovante financeiro NÃO é foto de perfil.
  if (dec[4] === 'comprovantes' && dec[5] === 'avatars') {
    return dec.length === 8 && segmentoSeguro(dec[6]) && segmentoSeguro(dec[7]);
  }
  return false;
}

// Retorna { ok:true } ou { ok:false, erro }. `undefined`/`null`/`''`
// são "sem foto" e passam (quem chama decide gravar null ou '').
function validarFotoUrl(fotoUrl, opcoes = {}) {
  if (fotoUrl === undefined || fotoUrl === null || fotoUrl === '') return { ok: true };
  if (typeof fotoUrl !== 'string') return { ok: false, erro: MENSAGEM_FOTO_URL_INVALIDA };
  if (fotoUrl !== fotoUrl.trim()) return { ok: false, erro: MENSAGEM_FOTO_URL_INVALIDA };
  if (fotoUrl.startsWith('data:')) {
    return validarDataUrl(fotoUrl)
      ? { ok: true }
      : { ok: false, erro: MENSAGEM_FOTO_URL_INVALIDA };
  }
  const supabaseUrl = opcoes.supabaseUrl !== undefined
    ? opcoes.supabaseUrl
    : process.env.SUPABASE_URL;
  return validarUrlStorage(fotoUrl, supabaseUrl)
    ? { ok: true }
    : { ok: false, erro: MENSAGEM_FOTO_URL_INVALIDA };
}

module.exports = {
  validarFotoUrl,
  MENSAGEM_FOTO_URL_INVALIDA,
  MAX_BYTES_DATA_URL,
  MAX_CARACTERES_URL,
};
