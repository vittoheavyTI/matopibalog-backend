'use strict';
// Sanitização real com Sharp: imagens sintéticas decodificáveis com
// EXIF (GPS + orientação) nos 3 formatos aceitos, provando remoção de
// metadados, orientação aplicada aos pixels, determinismo (mesma entrada
// -> mesmo SHA-256, critério de identidade da cópia legada), idempotência
// semântica e falha fechada. A idempotência da migração (reexecução
// reconhece o destino pelo hash do transformado) é provada aqui com
// executarMigracao no padrão de produção, sem injeção.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const sharp = require('sharp');
const { sanitizarAvatar } = require('../services/avatarImagem');
const { executarMigracao, detectarMime } = require('../services/avatarMigracaoLegado');

const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');
const EXIF_GPS = {
  IFD0: { Make: 'TestCam', Model: 'X1' },
  IFD3: {
    GPSLatitudeRef: 'S', GPSLatitude: '15/1 5/1 0/1',
    GPSLongitudeRef: 'W', GPSLongitude: '47/1 55/1 0/1',
  },
};

async function imagemComExif(formato, orientacao = 6, largura = 40, altura = 20) {
  const base = await sharp({
    create: { width: largura, height: altura, channels: 3, background: { r: 180, g: 40, b: 40 } },
  })[formato]().toBuffer();
  return sharp(base)
    .withMetadata({ orientation: orientacao, exif: EXIF_GPS })
    [formato]()
    .toBuffer();
}

for (const [formato, mime] of [['jpeg', 'image/jpeg'], ['png', 'image/png'], ['webp', 'image/webp']]) {
  test(`${formato}: strip de GPS/EXIF, orientação 6 aplicada, formato preservado`, async () => {
    const original = await imagemComExif(formato, 6);
    const metaOriginal = await sharp(original).metadata();
    assert.ok(metaOriginal.exif, 'fixture precisa ter EXIF');
    assert.equal(metaOriginal.orientation, 6);

    const r = await sanitizarAvatar(original, mime);
    assert.equal(r.mime, mime);
    assert.equal(detectarMime(r.buffer), mime, 'magic bytes preservados');
    assert.equal(r.tinhaMetadados, true);
    assert.equal(r.orientacaoOriginal, 6);
    // 40x20 com orientação 6 vira 20x40 nos pixels publicados.
    assert.equal(r.largura, 20);
    assert.equal(r.altura, 40);

    const meta = await sharp(r.buffer).metadata();
    assert.equal(meta.format, formato);
    assert.equal(meta.exif, undefined);
    assert.equal(meta.xmp, undefined);
    assert.equal(meta.iptc, undefined);
    assert.equal(meta.icc, undefined);
    assert.ok(!meta.orientation || meta.orientation === 1);
    assert.ok(!r.buffer.includes(Buffer.from('TestCam')), 'sem resíduo textual do EXIF');
  });

  test(`${formato}: determinismo e idempotência semântica`, async () => {
    const original = await imagemComExif(formato, 6);
    const a = await sanitizarAvatar(original, mime);
    const b = await sanitizarAvatar(original, mime);
    // Critério de identidade da cópia legada: mesma origem, mesmo hash.
    assert.equal(sha256(a.buffer), sha256(b.buffer));
    // Sanitizar o já sanitizado não reintroduz metadado nem gira de novo.
    const c = await sanitizarAvatar(a.buffer, mime);
    assert.equal(c.tinhaMetadados, false);
    assert.equal(c.largura, a.largura);
    assert.equal(c.altura, a.altura);
    const meta = await sharp(c.buffer).metadata();
    assert.equal(meta.exif, undefined);
  });
}

test('jpeg: orientações 1/3 mantêm dimensões, 6/8 invertem', async () => {
  for (const [orientacao, largura, altura] of [[1, 40, 20], [3, 40, 20], [6, 20, 40], [8, 20, 40]]) {
    const r = await sanitizarAvatar(await imagemComExif('jpeg', orientacao), 'image/jpeg');
    assert.equal(r.largura, largura, `orientação ${orientacao}`);
    assert.equal(r.altura, altura, `orientação ${orientacao}`);
  }
});

test('sem EXIF: sanitiza igual, tinhaMetadados=false', async () => {
  const limpa = await sharp({
    create: { width: 10, height: 10, channels: 3, background: { r: 0, g: 0, b: 0 } },
  }).jpeg().toBuffer();
  const r = await sanitizarAvatar(limpa, 'image/jpeg');
  assert.equal(r.tinhaMetadados, false);
  assert.equal(r.orientacaoOriginal, 1);
});

test('falha fechada: truncado, formato divergente do MIME, SVG/GIF, vazio', async () => {
  const jpg = await imagemComExif('jpeg', 1);
  await assert.rejects(() => sanitizarAvatar(jpg.subarray(0, Math.floor(jpg.length / 2)), 'image/jpeg'));
  await assert.rejects(() => sanitizarAvatar(jpg, 'image/png'));
  await assert.rejects(() => sanitizarAvatar(
    Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>'), 'image/png'));
  await assert.rejects(() => sanitizarAvatar(
    Buffer.from('R0lGODlhAQABAAAAACw=', 'base64'), 'image/png'));
  await assert.rejects(() => sanitizarAvatar(Buffer.alloc(0), 'image/jpeg'));
  await assert.rejects(() => sanitizarAvatar(jpg, 'image/gif'));
});

// --- Migração legada com a transformação real (padrão de produção) ---
const HOST = 'proj.supabase.co';
function mockMigracao({ origem = {}, destino = {}, usuarios = [] } = {}) {
  const buckets = { comprovantes: new Map(Object.entries(origem)), avatars: new Map(Object.entries(destino)) };
  const chamadas = { upload: 0, update: 0 };
  const storage = {
    async list(bucket, prefixo, { limit, offset }) {
      const filhos = new Map();
      for (const [p, bytes] of buckets[bucket]) {
        let resto = p;
        if (prefixo) { if (!p.startsWith(prefixo + '/')) continue; resto = p.slice(prefixo.length + 1); }
        const [nome, ...restoPartes] = resto.split('/');
        if (restoPartes.length === 0) filhos.set(nome, { name: nome, id: p, metadata: { size: bytes.length, mimetype: detectarMime(bytes) } });
        else if (!filhos.has(nome)) filhos.set(nome, { name: nome, id: null, metadata: null });
      }
      const todos = [...filhos.values()].sort((x, y) => x.name.localeCompare(y.name));
      return { data: todos.slice(offset, offset + limit), error: null };
    },
    async download(bucket, p) {
      const b = buckets[bucket].get(p);
      return b ? { data: b, error: null } : { data: null, error: new Error('not found') };
    },
    async upload(bucket, p, bytes, opts) {
      chamadas.upload++;
      assert.equal(opts.upsert, false);
      if (buckets[bucket].has(p)) return { data: null, error: new Error('already exists') };
      buckets[bucket].set(p, Buffer.from(bytes));
      return { data: { path: p }, error: null };
    },
    getPublicUrl: (bucket, p) => `https://${HOST}/storage/v1/object/public/${bucket}/${p}`,
  };
  const db = {
    usuarios: usuarios.map((u) => ({ ...u })),
    async listarUsuarios() { return this.usuarios.map((u) => ({ ...u })); },
    async atualizarFotoUrl({ id, fotoUrlAntiga, fotoUrlNova }) {
      chamadas.update++;
      const u = this.usuarios.find((x) => x.id === id && x.foto_url === fotoUrlAntiga);
      if (!u) return { data: [], error: null };
      u.foto_url = fotoUrlNova;
      return { data: [{ id }], error: null };
    },
  };
  return { storage, db, buckets, chamadas };
}
const urlLegada = (p) => `https://${HOST}/storage/v1/object/public/comprovantes/avatars/${p}`;

test('migração: publica sanitizado, origem intacta, contadores sem PII', async () => {
  const original = await imagemComExif('jpeg', 6);
  const esperado = await sanitizarAvatar(original, 'image/jpeg');
  const m = mockMigracao({
    origem: { 'avatars/u1/profile_1.jpg': original },
    usuarios: [{ id: 'u1', foto_url: urlLegada('u1/profile_1.jpg') }],
  });
  const r = await executarMigracao({ storage: m.storage, db: m.db, apply: true, hostEsperado: HOST });
  assert.equal(r.resultado, 'concluido');
  assert.equal(r.copiados, 1);
  assert.equal(r.metadados_removidos, 1);
  assert.equal(r.orientacao_aplicada, 1);
  assert.equal(r.bytes_origem_total, original.length);
  assert.equal(r.bytes_destino_total, esperado.buffer.length);
  const publicado = m.buckets.avatars.get('u1/profile_1.jpg');
  assert.equal(sha256(publicado), sha256(esperado.buffer), 'identidade = hash do transformado');
  assert.equal((await sharp(publicado).metadata()).exif, undefined);
  assert.ok(m.buckets.comprovantes.get('avatars/u1/profile_1.jpg').equals(original), 'origem intacta');
  assert.match(m.db.usuarios[0].foto_url, /\/avatars\/u1\/profile_1\.jpg$/);
});

test('migração: reexecução reconhece destino pelo hash do transformado (idempotente)', async () => {
  const original = await imagemComExif('png', 6);
  const m = mockMigracao({
    origem: { 'avatars/u1/a.png': original },
    usuarios: [{ id: 'u1', foto_url: urlLegada('u1/a.png') }],
  });
  const r1 = await executarMigracao({ storage: m.storage, db: m.db, apply: true, hostEsperado: HOST });
  assert.equal(r1.resultado, 'concluido');
  const uploads = m.chamadas.upload;
  // Usuário ainda apontando p/ legado (ex.: update anterior falhou):
  m.db.usuarios[0].foto_url = urlLegada('u1/a.png');
  const r2 = await executarMigracao({ storage: m.storage, db: m.db, apply: true, hostEsperado: HOST });
  assert.equal(r2.resultado, 'concluido');
  assert.equal(r2.ja_existentes_validados, 1);
  assert.equal(m.chamadas.upload, uploads, 'sem nova cópia nem sobrescrita');
});

test('migração: destino pré-existente byte a byte COM EXIF é conflito, sem sobrescrever', async () => {
  const original = await imagemComExif('jpeg', 6);
  const m = mockMigracao({
    origem: { 'avatars/u1/a.jpg': original },
    destino: { 'u1/a.jpg': original },
    usuarios: [{ id: 'u1', foto_url: urlLegada('u1/a.jpg') }],
  });
  const r = await executarMigracao({ storage: m.storage, db: m.db, apply: true, hostEsperado: HOST });
  assert.equal(r.conflitos, 1);
  assert.equal(r.resultado, 'bloqueado');
  assert.equal(m.chamadas.upload, 0);
  assert.equal(m.chamadas.update, 0);
  assert.ok(m.buckets.avatars.get('u1/a.jpg').equals(original), 'destino divergente intocado');
});

test('migração: origem não decodificável bloqueia sem publicar', async () => {
  const falso = Buffer.concat([Buffer.from([255, 216, 255, 224]), Buffer.from('nao-e-jpeg')]);
  const m = mockMigracao({
    origem: { 'avatars/u1/a.jpg': falso },
    usuarios: [{ id: 'u1', foto_url: urlLegada('u1/a.jpg') }],
  });
  const r = await executarMigracao({ storage: m.storage, db: m.db, apply: true, hostEsperado: HOST });
  assert.equal(r.resultado, 'bloqueado');
  assert.ok(r.excecoes.imagem_nao_sanitizavel);
  assert.equal(m.chamadas.upload, 0);
  assert.equal(m.chamadas.update, 0);
});

// --- Parâmetros operacionais Frente B: resize/concorrência/fila ---
const {
  LIMITE_DIMENSAO, MAX_SIMULTANEAS, MAX_FILA, metricasAvatar,
} = require('../services/avatarImagem');

test('resize: maior lado ≤1024, proporção mantida, sem ampliação', async () => {
  assert.equal(LIMITE_DIMENSAO, 1024);
  const grande = await imagemComExif('jpeg', 1, 2048, 1024);
  const r = await sanitizarAvatar(grande, 'image/jpeg');
  assert.equal(r.largura, 1024);
  assert.equal(r.altura, 512);
  assert.equal((await sharp(r.buffer).metadata()).exif, undefined);
  // Orientação 6 gira antes do resize: 2048x1024 -> 512x1024 publicados.
  const girada = await sanitizarAvatar(await imagemComExif('jpeg', 6, 2048, 1024), 'image/jpeg');
  assert.equal(girada.largura, 512);
  assert.equal(girada.altura, 1024);
  // Menor que o teto não amplia.
  const pequena = await sanitizarAvatar(await imagemComExif('png', 1, 100, 50), 'image/png');
  assert.equal(pequena.largura, 100);
  assert.equal(pequena.altura, 50);
});

test('fila: concorrência 1, teto de espera e timeout falham fechado', async () => {
  assert.equal(MAX_SIMULTANEAS, 1);
  const grande = await imagemComExif('jpeg', 1, 3000, 3000);
  // Mesmo tick: 1 executa, MAX_FILA aguardam, o excedente é recusado.
  const promessas = [];
  for (let i = 0; i < 1 + MAX_FILA + 1; i++) {
    promessas.push(sanitizarAvatar(grande, 'image/jpeg'));
  }
  assert.equal(metricasAvatar().emAndamento, 1);
  assert.equal(metricasAvatar().aguardando, MAX_FILA);
  await assert.rejects(promessas[promessas.length - 1],
    (e) => e.codigo === 'imagem_fila_cheia');
  const resultados = await Promise.all(promessas.slice(0, -1));
  assert.ok(resultados.every((r) => r.largura <= 1024 && r.altura <= 1024));
  assert.equal(metricasAvatar().emAndamento, 0);
  assert.equal(metricasAvatar().aguardando, 0);

  // Timeout de espera: atrás de uma imagem grande, 1 ms não basta.
  const primeira = sanitizarAvatar(grande, 'image/jpeg');
  await assert.rejects(
    sanitizarAvatar(grande, 'image/jpeg', { timeoutFilaMs: 1 }),
    (e) => e.codigo === 'imagem_fila_timeout');
  await primeira;
  assert.equal(metricasAvatar().aguardando, 0, 'timeout sai da fila');
});
