// Gera os ícones do site (favicon/Apple/manifest) a partir da logomarca
// oficial já versionada no repositório (app_android/assets/Logo_icon.png),
// no build — sem commitar PNG binário novo e sem depender de biblioteca de
// imagem: decodifica o PNG RGBA (8 bits, sem entrelaçamento), recorta o
// símbolo ML, redimensiona e codifica cada tamanho com zlib do Node.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const aqui = path.dirname(fileURLToPath(import.meta.url));
export const CAMINHO_LOGOMARCA = path.resolve(
  aqui,
  '../app_android/assets/Logo_icon.png',
);

// nome do arquivo emitido -> [tamanho, fundo branco?, respiro (fração)]
export const ICONES = {
  'favicon-16x16.png': [16, false, 0.04],
  'favicon-32x32.png': [32, false, 0.04],
  'favicon-48x48.png': [48, false, 0.04],
  'apple-touch-icon.png': [180, true, 0.12],
  'icon-192.png': [192, true, 0.1],
  'icon-512.png': [512, true, 0.1],
  'icon-maskable-512.png': [512, true, 0.2],
};

const tabelaCrc = (() => {
  const tabela = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    tabela[n] = c;
  }
  return tabela;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++)
    c = tabelaCrc[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(tipo, dados) {
  const cab = Buffer.alloc(8);
  cab.writeUInt32BE(dados.length, 0);
  cab.write(tipo, 4, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([cab.subarray(4), dados])), 0);
  return Buffer.concat([cab, dados, crc]);
}

export function decodificarPngRgba(buf) {
  if (buf.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a')
    throw new Error('logomarca: arquivo não é PNG');
  let largura = 0;
  let altura = 0;
  const idats = [];
  for (let i = 8; i < buf.length; ) {
    const tam = buf.readUInt32BE(i);
    const tipo = buf.toString('ascii', i + 4, i + 8);
    const dados = buf.subarray(i + 8, i + 8 + tam);
    if (tipo === 'IHDR') {
      largura = dados.readUInt32BE(0);
      altura = dados.readUInt32BE(4);
      // 8 bits, cor tipo 6 (RGBA), sem entrelaçamento
      if (dados[8] !== 8 || dados[9] !== 6 || dados[12] !== 0)
        throw new Error('logomarca: PNG fora do formato esperado (RGBA 8 bits)');
    } else if (tipo === 'IDAT') idats.push(dados);
    i += 12 + tam;
    if (tipo === 'IEND') break;
  }
  const bruto = zlib.inflateSync(Buffer.concat(idats));
  const passo = largura * 4;
  const pixels = Buffer.alloc(passo * altura);
  for (let y = 0; y < altura; y++) {
    const filtro = bruto[y * (passo + 1)];
    const linha = bruto.subarray(y * (passo + 1) + 1, (y + 1) * (passo + 1));
    const atual = pixels.subarray(y * passo, (y + 1) * passo);
    const anterior = y ? pixels.subarray((y - 1) * passo, y * passo) : null;
    for (let x = 0; x < passo; x++) {
      const a = x >= 4 ? atual[x - 4] : 0;
      const b = anterior ? anterior[x] : 0;
      const c = anterior && x >= 4 ? anterior[x - 4] : 0;
      let v = linha[x];
      if (filtro === 1) v += a;
      else if (filtro === 2) v += b;
      else if (filtro === 3) v += (a + b) >> 1;
      else if (filtro === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      } else if (filtro !== 0) throw new Error(`logomarca: filtro PNG ${filtro}`);
      atual[x] = v & 0xff;
    }
  }
  return { largura, altura, pixels };
}

export function codificarPngRgba({ largura, altura, pixels }) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(largura, 0);
  ihdr.writeUInt32BE(altura, 4);
  ihdr[8] = 8; // bits
  ihdr[9] = 6; // RGBA
  const passo = largura * 4;
  const bruto = Buffer.alloc((passo + 1) * altura);
  for (let y = 0; y < altura; y++)
    pixels.copy(bruto, y * (passo + 1) + 1, y * passo, (y + 1) * passo);
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(bruto, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// Recorta a caixa do símbolo (alfa > 0) para o ML ocupar o ícone inteiro,
// em vez de ficar pequeno no meio do quadrado transparente original.
function recortarSimbolo({ largura, altura, pixels }) {
  let minX = largura;
  let minY = altura;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < altura; y++)
    for (let x = 0; x < largura; x++)
      if (pixels[(y * largura + x) * 4 + 3] > 0) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
  const w = maxX - minX + 1;
  const h = maxY - minY + 1;
  const saida = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++)
    pixels.copy(
      saida,
      y * w * 4,
      ((minY + y) * largura + minX) * 4,
      ((minY + y) * largura + minX + w) * 4,
    );
  return { largura: w, altura: h, pixels: saida };
}

// Bilinear com alfa pré-multiplicado (sem halo escuro nas bordas).
function redimensionar(origem, destinoW, destinoH) {
  const { largura: sw, altura: sh, pixels: sp } = origem;
  const saida = Buffer.alloc(destinoW * destinoH * 4);
  for (let y = 0; y < destinoH; y++) {
    const fy = ((y + 0.5) * sh) / destinoH - 0.5;
    const y0 = Math.max(0, Math.floor(fy));
    const y1 = Math.min(sh - 1, y0 + 1);
    const ty = Math.min(1, Math.max(0, fy - y0));
    for (let x = 0; x < destinoW; x++) {
      const fx = ((x + 0.5) * sw) / destinoW - 0.5;
      const x0 = Math.max(0, Math.floor(fx));
      const x1 = Math.min(sw - 1, x0 + 1);
      const tx = Math.min(1, Math.max(0, fx - x0));
      const pesos = [
        [(1 - tx) * (1 - ty), x0, y0],
        [tx * (1 - ty), x1, y0],
        [(1 - tx) * ty, x0, y1],
        [tx * ty, x1, y1],
      ];
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (const [peso, px, py] of pesos) {
        const i = (py * sw + px) * 4;
        const alfa = sp[i + 3] / 255;
        r += sp[i] * alfa * peso;
        g += sp[i + 1] * alfa * peso;
        b += sp[i + 2] * alfa * peso;
        a += sp[i + 3] * peso;
      }
      const o = (y * destinoW + x) * 4;
      const alfa = a / 255;
      saida[o] = alfa ? Math.round(r / alfa) : 0;
      saida[o + 1] = alfa ? Math.round(g / alfa) : 0;
      saida[o + 2] = alfa ? Math.round(b / alfa) : 0;
      saida[o + 3] = Math.round(a);
    }
  }
  return { largura: destinoW, altura: destinoH, pixels: saida };
}

function comporIcone(simbolo, tamanho, fundoBranco, respiro) {
  const util = Math.round(tamanho * (1 - respiro * 2));
  const escala = Math.min(util / simbolo.largura, util / simbolo.altura);
  const w = Math.max(1, Math.round(simbolo.largura * escala));
  const h = Math.max(1, Math.round(simbolo.altura * escala));
  const mini = redimensionar(simbolo, w, h);
  const pixels = Buffer.alloc(tamanho * tamanho * 4);
  if (fundoBranco)
    for (let i = 0; i < pixels.length; i += 4) {
      pixels[i] = 255;
      pixels[i + 1] = 255;
      pixels[i + 2] = 255;
      pixels[i + 3] = 255;
    }
  const ox = Math.round((tamanho - w) / 2);
  const oy = Math.round((tamanho - h) / 2);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const o = ((oy + y) * tamanho + ox + x) * 4;
      const alfa = mini.pixels[i + 3] / 255;
      for (let canal = 0; canal < 3; canal++)
        pixels[o + canal] = Math.round(
          mini.pixels[i + canal] * alfa + pixels[o + canal] * (1 - alfa),
        );
      pixels[o + 3] = Math.round(
        mini.pixels[i + 3] + pixels[o + 3] * (1 - alfa),
      );
    }
  return codificarPngRgba({ largura: tamanho, altura: tamanho, pixels });
}

function montarIco(pngs) {
  // ICO com entradas PNG (16/32/48), aceito pelos navegadores atuais.
  const cab = Buffer.alloc(6 + pngs.length * 16);
  cab.writeUInt16LE(0, 0);
  cab.writeUInt16LE(1, 2);
  cab.writeUInt16LE(pngs.length, 4);
  let deslocamento = cab.length;
  pngs.forEach(({ tamanho, png }, idx) => {
    const o = 6 + idx * 16;
    cab[o] = tamanho >= 256 ? 0 : tamanho;
    cab[o + 1] = tamanho >= 256 ? 0 : tamanho;
    cab.writeUInt16LE(1, o + 4);
    cab.writeUInt16LE(32, o + 6);
    cab.writeUInt32LE(png.length, o + 8);
    cab.writeUInt32LE(deslocamento, o + 12);
    deslocamento += png.length;
  });
  return Buffer.concat([cab, ...pngs.map((p) => p.png)]);
}

let cache = null;
export function gerarIconesLogomarca() {
  if (cache) return cache;
  const simbolo = recortarSimbolo(
    decodificarPngRgba(fs.readFileSync(CAMINHO_LOGOMARCA)),
  );
  const arquivos = new Map();
  for (const [nome, [tamanho, fundoBranco, respiro]] of Object.entries(ICONES))
    arquivos.set(nome, comporIcone(simbolo, tamanho, fundoBranco, respiro));
  arquivos.set(
    'favicon.ico',
    montarIco(
      [16, 32, 48].map((tamanho) => ({
        tamanho,
        png: arquivos.get(`favicon-${tamanho}x${tamanho}.png`),
      })),
    ),
  );
  cache = arquivos;
  return arquivos;
}

// Plugin do Vite: emite os ícones no dist e serve os mesmos no dev.
export function pluginIconesLogomarca() {
  return {
    name: 'matopiba-icones-logomarca',
    generateBundle() {
      for (const [nome, conteudo] of gerarIconesLogomarca())
        this.emitFile({ type: 'asset', fileName: nome, source: conteudo });
    },
    configureServer(servidor) {
      servidor.middlewares.use((req, res, proximo) => {
        const nome = (req.url || '').split('?')[0].replace(/^\//, '');
        const conteudo = gerarIconesLogomarca().get(nome);
        if (!conteudo) return proximo();
        res.setHeader(
          'Content-Type',
          nome.endsWith('.ico') ? 'image/x-icon' : 'image/png',
        );
        res.end(conteudo);
      });
    },
  };
}
