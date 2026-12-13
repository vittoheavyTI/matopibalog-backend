'use strict';

// Validação por magic bytes (Frente B item 5): o mimetype do multipart é
// declarado pelo cliente — um executável/HTML renomeado para .jpg passava no
// fileFilter e ia para o Storage com contentType de imagem. Aqui conferimos
// a assinatura real do conteúdo contra o mimetype declarado.

function comecaCom(buffer, bytes, offset = 0) {
  if (!buffer || buffer.length < offset + bytes.length) return false;
  return bytes.every((b, i) => buffer[offset + i] === b);
}

function ehXml(buffer) {
  if (!buffer || buffer.length === 0) return false;
  let inicio = 0;
  // BOM UTF-8
  if (comecaCom(buffer, [0xef, 0xbb, 0xbf])) inicio = 3;
  const texto = buffer.subarray(inicio, inicio + 512).toString('utf8').trimStart();
  if (!texto.startsWith('<')) return false;
  // HTML disfarçado de XML não é documento fiscal.
  if (/^<!doctype\s+html/i.test(texto) || /^<html[\s>]/i.test(texto)) return false;
  return true;
}

const ASSINATURAS = {
  'image/jpeg': (b) => comecaCom(b, [0xff, 0xd8, 0xff]),
  'image/png': (b) => comecaCom(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  'image/webp': (b) => comecaCom(b, [0x52, 0x49, 0x46, 0x46]) // RIFF
    && b.length >= 12 && b.subarray(8, 12).toString('ascii') === 'WEBP',
  'application/pdf': (b) => comecaCom(b, [0x25, 0x50, 0x44, 0x46, 0x2d]), // %PDF-
  'text/xml': ehXml,
  'application/xml': ehXml,
};

function magicBytesConfere(buffer, mimetype) {
  const validar = ASSINATURAS[mimetype];
  if (!validar) return false;
  try {
    return validar(buffer) === true;
  } catch (_) {
    return false;
  }
}

module.exports = { magicBytesConfere };
