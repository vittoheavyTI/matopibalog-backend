'use strict';

// Varredura adversarial #914/#915/#918 (2026-12-27): fila do Sharp com
// teto, metadados textuais fora, órfão em erro ambíguo de upload,
// HEAD sem redirect e migração legada sem perpetuar foto alheia.

const test = require('node:test');
const assert = require('node:assert/strict');
const sharp = require('sharp');
const { crc32 } = require('node:zlib');

const { sanitizarAvatar, MAX_SIMULTANEAS, MAX_FILA } = require('../services/avatarImagem');
const { publicarFotoPainel } = require('../services/fotoPainel');
const { executarMigracao, parseFotoUrl } = require('../services/avatarMigracaoLegado');

async function pngComTexto() {
  const base = await sharp({
    create: { width: 8, height: 8, channels: 3, background: { r: 255, g: 0, b: 0 } },
  }).png().toBuffer();
  const dados = Buffer.from('GPS\0-12.34,-56.78 segredo');
  const len = Buffer.alloc(4); len.writeUInt32BE(dados.length);
  const td = Buffer.concat([Buffer.from('tEXt'), dados]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td) >>> 0);
  const chunk = Buffer.concat([len, td, crc]);
  return Buffer.concat([base.subarray(0, base.length - 12), chunk, base.subarray(base.length - 12)]);
}

test('Sharp: PNG tEXt e JPEG COM não sobrevivem à sanitização', async () => {
  const png = await sanitizarAvatar(await pngComTexto(), 'image/png');
  assert.equal(png.buffer.includes(Buffer.from('segredo')), false);
  const jpgBase = await sharp({
    create: { width: 8, height: 8, channels: 3, background: { r: 0, g: 255, b: 0 } },
  }).jpeg().toBuffer();
  const com = Buffer.concat([
    jpgBase.subarray(0, 2), Buffer.from([0xff, 0xfe, 0, 10]),
    Buffer.from('segredo!'), jpgBase.subarray(2),
  ]);
  const jpg = await sanitizarAvatar(com, 'image/jpeg');
  assert.equal(jpg.buffer.includes(Buffer.from('segredo')), false);
});

test('Sharp: fila tem teto — excedente recusado, não acumula buffer', async () => {
  const img = await sharp({
    create: { width: 64, height: 64, channels: 3, background: { r: 1, g: 2, b: 3 } },
  }).jpeg().toBuffer();
  const total = MAX_SIMULTANEAS + MAX_FILA + 5;
  const resultados = await Promise.allSettled(
    Array.from({ length: total }, () => sanitizarAvatar(img, 'image/jpeg')));
  const recusadas = resultados.filter(
    (r) => r.status === 'rejected' && r.reason.codigo === 'imagem_fila_cheia');
  assert.ok(recusadas.length >= 1, `esperava recusa por fila cheia, veio ${recusadas.length}`);
  assert.ok(resultados.some((r) => r.status === 'fulfilled'));
});

function supabaseStorage({ erroUpload = null, erroRemove = null } = {}) {
  const estado = { removidos: [], uploads: 0 };
  return {
    _estado: estado,
    storage: {
      from: (bucket) => ({
        upload: async () => { estado.uploads += 1; return { error: erroUpload }; },
        remove: async (paths) => {
          if (erroRemove) return { data: null, error: erroRemove };
          estado.removidos.push({ bucket, paths });
          return { data: null, error: null };
        },
        getPublicUrl: (path) => ({ data: { publicUrl: `https://x.supabase.co/storage/v1/object/public/${bucket}/${path}` } }),
      }),
    },
  };
}

test('publicar: erro ambíguo de upload remove objeto e declara incompleta se remove falhar', async () => {
  const ok = supabaseStorage({ erroUpload: { message: 'timeout' } });
  await assert.rejects(
    publicarFotoPainel(ok, 'u1', { buffer: Buffer.from('x'), mime: 'image/jpeg' }),
    (e) => e.status === 500 && !e.compensacaoIncompleta);
  assert.equal(ok._estado.removidos.length, 1, 'tentou remover o possível órfão');

  const falho = supabaseStorage({
    erroUpload: { message: 'timeout' }, erroRemove: { message: 'remove recusado' },
  });
  await assert.rejects(
    publicarFotoPainel(falho, 'u1', { buffer: Buffer.from('x'), mime: 'image/jpeg' }),
    (e) => e.compensacaoIncompleta === true && e.objetoOrfao.bucket === 'avatars');
});

test('publicar: HEAD de leitura pública não segue redirect', async () => {
  const supabase = supabaseStorage();
  let optsVistas = null;
  const publicada = await publicarFotoPainel(
    supabase, 'u1', { buffer: Buffer.from('x'), mime: 'image/jpeg' },
    { fetchImpl: async (url, opts) => { optsVistas = opts; return { ok: true, status: 200 }; } });
  assert.equal(optsVistas.method, 'HEAD');
  assert.equal(optsVistas.redirect, 'error');
  assert.match(publicada.url, /\/avatars\/u1\//);
});

test('migração legada: referência de outro usuário bloqueia, não perpetua foto alheia', async () => {
  const HOST = 'proj.supabase.co';
  const url = `https://${HOST}/storage/v1/object/public/comprovantes/avatars/u2/a.jpg`;
  assert.equal(parseFotoUrl(url, HOST).uid, 'u2');
  const jpg = await sharp({
    create: { width: 8, height: 8, channels: 3, background: { r: 9, g: 9, b: 9 } },
  }).jpeg().toBuffer();
  let uploads = 0;
  const storage = {
    list: async (bucket, prefixo) => {
      if (bucket === 'comprovantes' && prefixo === 'avatars') {
        return { data: [{ name: 'u2', id: null }], error: null };
      }
      if (bucket === 'comprovantes') {
        return { data: [{ name: 'a.jpg', id: 'obj1', metadata: { mimetype: 'image/jpeg', size: jpg.length } }], error: null };
      }
      return { data: [], error: null };
    },
    download: async () => ({ data: jpg, error: null }),
    upload: async () => { uploads += 1; return { error: null }; },
    getPublicUrl: (bucket, path) => `https://${HOST}/storage/v1/object/public/${bucket}/${path}`,
  };
  const db = {
    listarUsuarios: async () => [{ id: 'u1', foto_url: url }],
    atualizarFotoUrl: async () => ({ data: [{ id: 'u1' }], error: null }),
  };
  const r = await executarMigracao({ storage, db, apply: true, hostEsperado: HOST });
  assert.equal(r.excecoes.referencia_uid_divergente, 1);
  assert.equal(r.resultado, 'bloqueado');
  assert.equal(uploads, 0, 'apply bloqueado não copia nada');
});
