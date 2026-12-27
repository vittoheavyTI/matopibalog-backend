'use strict';

// Sanitização de imagem de avatar com Sharp (libvips), decisão de Jordão
// (2026-12-27) condicionada à compatibilidade no Railway: binário
// pré-compilado glibc x64 via dependências opcionais @img/*, sem script de
// instalação e sem compilação; Node >= 20.9 (backend usa Node 20).
//
// O que faz, numa passada: aplica a orientação EXIF aos pixels
// (rotate() sem argumento), remove TODOS os metadados (EXIF/GPS, XMP,
// IPTC, ICC, thumbnail embutida — padrão do Sharp sem withMetadata) e
// recodifica no MESMO formato (JPEG q90, PNG lossless, WebP q90).
// Os bytes originais nunca são publicados: quem chama grava só o retorno.
//
// Superfície nativa: só os loaders JPEG/PNG/WebP de Buffer ficam
// desbloqueados; SVG/TIFF/GIF/HEIF/PDF etc. são bloqueados no libvips
// mesmo que passem pelos magic bytes. Versão do Sharp é fixada exata no
// package.json porque o SHA-256 dos bytes transformados é o critério de
// identidade na cópia legada (avatarMigracaoLegado) — trocar a versão
// muda os bytes esperados e destinos já copiados viram conflito
// reportado (nunca sobrescrita), exigindo decisão manual.

const sharp = require('sharp');

// Cache de operações desligado: avatar é uso único e o cache só reteria
// memória no processo do backend.
sharp.cache(false);
sharp.block({ operation: ['VipsForeignLoad'] });
sharp.unblock({
  operation: [
    'VipsForeignLoadJpegBuffer',
    'VipsForeignLoadPngBuffer',
    'VipsForeignLoadWebpBuffer',
  ],
});

const FORMATO_POR_MIME = {
  'image/jpeg': 'jpeg',
  'image/png': 'png',
  'image/webp': 'webp',
};

// Teto de pixels decodificados (bomba de descompressão): 64 MP cobre foto
// de celular atual e limita a memória de uma imagem forjada de 10 MiB.
const LIMITE_PIXELS = 64_000_000;
// Mesmo teto do bucket/middleware (10 MiB): recodificação que estoura o
// limite falha fechado em vez de publicar objeto que o bucket recusaria.
const LIMITE_BYTES_SAIDA = 10 * 1024 * 1024;

const OPCOES_SAIDA = {
  jpeg: { quality: 90 },
  png: { compressionLevel: 9 },
  webp: { quality: 90, alphaQuality: 100 },
};

class ErroImagemAvatar extends Error {
  constructor(codigo) {
    super(codigo);
    this.name = 'ErroImagemAvatar';
    this.codigo = codigo;
  }
}

// buffer: bytes originais (não são modificados). mime: MIME já validado
// por magic bytes por quem chama; aqui o formato decodificado precisa
// conferir com ele. Retorna { buffer, mime, largura, altura,
// orientacaoOriginal, tinhaMetadados } ou lança ErroImagemAvatar.
// No máximo 2 decodificações simultâneas: cada foto grande ocupa dezenas
// de MB no libvips e uploads em paralelo não podem multiplicar a memória
// do processo sem teto. Excedentes aguardam na fila (ordem de chegada).
const MAX_SIMULTANEAS = 2;
// Fila também tem teto: sem ele, flood autenticado acumula buffers
// (até 10 MiB cada) esperando na memória do processo. Excedente é
// recusado com código próprio (429 em quem chama), nunca enfileirado
// sem limite nem processado sem sanitizar.
const MAX_FILA = 8;
let emAndamento = 0;
const fila = [];
async function comLimite(fn) {
  if (emAndamento >= MAX_SIMULTANEAS) {
    if (fila.length >= MAX_FILA) throw new ErroImagemAvatar('imagem_fila_cheia');
    await new Promise((r) => fila.push(r));
  }
  emAndamento++;
  try { return await fn(); } finally {
    emAndamento--;
    const proximo = fila.shift();
    if (proximo) proximo();
  }
}

async function sanitizarAvatar(buffer, mime) {
  return comLimite(() => sanitizarAvatarInterno(buffer, mime));
}

async function sanitizarAvatarInterno(buffer, mime) {
  const formato = FORMATO_POR_MIME[mime];
  if (!formato || !Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new ErroImagemAvatar('imagem_invalida');
  }
  let meta;
  try {
    meta = await sharp(buffer, { failOn: 'error', limitInputPixels: LIMITE_PIXELS }).metadata();
  } catch (_) {
    throw new ErroImagemAvatar('imagem_invalida');
  }
  if (meta.format !== formato || !meta.width || !meta.height) {
    throw new ErroImagemAvatar('imagem_invalida');
  }
  const tinhaMetadados = Boolean(meta.exif || meta.xmp || meta.iptc || meta.icc);
  const orientacaoOriginal = meta.orientation || 1;

  let saida;
  try {
    saida = await sharp(buffer, {
      failOn: 'error',
      limitInputPixels: LIMITE_PIXELS,
      sequentialRead: true,
    })
      .rotate()
      [formato](OPCOES_SAIDA[formato])
      .toBuffer();
  } catch (_) {
    throw new ErroImagemAvatar('imagem_invalida');
  }
  if (saida.length > LIMITE_BYTES_SAIDA) {
    throw new ErroImagemAvatar('imagem_sanitizada_excede_limite');
  }

  // Conferência do que será publicado: sem metadado e sem orientação
  // pendente. Se o Sharp um dia preservar algo, falha fechado.
  let metaSaida;
  try {
    metaSaida = await sharp(saida).metadata();
  } catch (_) {
    throw new ErroImagemAvatar('imagem_invalida');
  }
  if (
    metaSaida.format !== formato ||
    metaSaida.exif || metaSaida.xmp || metaSaida.iptc || metaSaida.icc ||
    (metaSaida.orientation && metaSaida.orientation !== 1)
  ) {
    throw new ErroImagemAvatar('metadados_nao_removidos');
  }

  return {
    buffer: saida,
    mime,
    largura: metaSaida.width,
    altura: metaSaida.height,
    orientacaoOriginal,
    tinhaMetadados,
  };
}

module.exports = { sanitizarAvatar, ErroImagemAvatar, LIMITE_PIXELS, LIMITE_BYTES_SAIDA, MAX_SIMULTANEAS, MAX_FILA };
