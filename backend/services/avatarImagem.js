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
//
// Parâmetros operacionais (Frente B, 2026-12-27; medição local em regime,
// processo de teste — NÃO é medição de produção): sem resize, 2×64 MP
// simultâneos picaram 1.186 MiB de RSS local (retenção de arenas do
// malloc da glibc, não vazamento: heap/cache planos, platô estável).
// Com resize p/ ≤1024 px o mesmo pior caso caiu p/ ~169 MiB (JPEG,
// shrink-on-load) e ~0,27 s. Por isso: resize ≤1024 px no maior lado
// (sem ampliar), 1 decodificação por vez, fila de espera com teto e
// timeout (excedente falha fechado, sem segurar buffer de até 10 MiB
// sem limite) e log de RSS/fila por operação p/ monitoramento.
// ATENÇÃO: resize ALTERA os bytes publicados e o SHA-256 esperado na
// cópia legada. A decisão de Jordão sobre estes parâmetros tem de
// anteceder a cópia legada (docs/BUCKET_COMPROVANTES_PRIVADO.md); se o
// tamanho mudar depois de copiado, destinos viram conflito reportado.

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
// Maior lado publicado: avatar não precisa de resolução integral e o
// resize derruba o pico de memória (ver cabeçalho). Sem ampliação:
// imagem menor que o teto sai no tamanho original.
const LIMITE_DIMENSAO = 1024;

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
// No máximo 1 decodificação por vez (antes 2): com resize o pico local
// do pior caso já é baixo, e serializar corta o pico pela metade sem
// custo perceptível num upload de avatar (~0,3 s no pior caso medido).
// Fila de espera com teto e timeout: quem espera segura o buffer do
// upload (até 10 MiB) na memória do processo; sem teto, N uploads
// simultâneos seguram N×10 MiB além do pico do Sharp. Fila cheia ou
// espera vencida falha fechado com código próprio (503 no controller,
// não 415: a imagem não é inválida, é o serviço que está ocupado).
const MAX_SIMULTANEAS = 1;
const MAX_FILA = 8;
const TIMEOUT_FILA_MS = 30_000;
let emAndamento = 0;
const fila = [];

function metricasAvatar() {
  const uso = process.memoryUsage();
  return {
    emAndamento,
    aguardando: fila.length,
    rssMb: Math.round(uso.rss / 1048576),
    heapUsedMb: Math.round(uso.heapUsed / 1048576),
    externalMb: Math.round(uso.external / 1048576),
  };
}

// Monitoramento: uma linha por operação (sem dado pessoal, sem bytes):
// RSS/heap/externa antes e depois + fila + duração. É a evidência p/
// conferir em produção se o patamar pós-upload estabiliza (retenção de
// alocador) ou cresce (vazamento) — local não prova produção.
function registrarOperacao(evento, dados) {
  console.info(`[avatarImagem] ${JSON.stringify({ evento, ...dados, ...metricasAvatar() })}`);
}

async function comLimite(fn, timeoutFilaMs = TIMEOUT_FILA_MS) {
  let vagaTransferida = false;
  if (emAndamento >= MAX_SIMULTANEAS) {
    if (fila.length >= MAX_FILA) {
      registrarOperacao('fila_cheia', {});
      throw new ErroImagemAvatar('imagem_fila_cheia');
    }
    vagaTransferida = await new Promise((resolve, reject) => {
      const entrada = { resolve, timer: null };
      entrada.timer = setTimeout(() => {
        const i = fila.indexOf(entrada);
        if (i >= 0) fila.splice(i, 1);
        registrarOperacao('fila_timeout', { timeoutFilaMs });
        reject(new ErroImagemAvatar('imagem_fila_timeout'));
      }, timeoutFilaMs);
      if (entrada.timer.unref) entrada.timer.unref();
      fila.push(entrada);
    });
  }
  // Vaga transferida de quem terminou já conta em emAndamento; só
  // incrementa quem entrou direto, senão um upload novo furaria o teto
  // no intervalo entre liberar a vaga e o próximo da fila acordar.
  if (!vagaTransferida) emAndamento++;
  const inicio = Date.now();
  try {
    const resultado = await fn();
    registrarOperacao('sanitizada', {
      duracaoMs: Date.now() - inicio,
      largura: resultado.largura,
      altura: resultado.altura,
      bytesSaida: resultado.buffer.length,
    });
    return resultado;
  } catch (erro) {
    registrarOperacao('falha', {
      duracaoMs: Date.now() - inicio,
      codigo: erro.codigo || 'erro_sem_codigo',
    });
    throw erro;
  } finally {
    const proximo = fila.shift();
    if (proximo) {
      clearTimeout(proximo.timer);
      proximo.resolve(true); // transfere a vaga, sem decrementar
    } else {
      emAndamento--;
    }
  }
}

async function sanitizarAvatar(buffer, mime, opcoes = {}) {
  const timeout = Number.isFinite(opcoes.timeoutFilaMs)
    ? opcoes.timeoutFilaMs : TIMEOUT_FILA_MS;
  return comLimite(() => sanitizarAvatarInterno(buffer, mime), timeout);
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
      .resize({
        width: LIMITE_DIMENSAO,
        height: LIMITE_DIMENSAO,
        fit: 'inside',
        withoutEnlargement: true,
      })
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
    metaSaida.width > LIMITE_DIMENSAO || metaSaida.height > LIMITE_DIMENSAO ||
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

module.exports = {
  sanitizarAvatar, ErroImagemAvatar, metricasAvatar,
  LIMITE_PIXELS, LIMITE_BYTES_SAIDA, LIMITE_DIMENSAO,
  MAX_SIMULTANEAS, MAX_FILA, TIMEOUT_FILA_MS,
};
