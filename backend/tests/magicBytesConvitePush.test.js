'use strict';

// Frente B item 5 — magic bytes de upload, código de convite só com
// company.settings.manage e push token sem reassociação.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { magicBytesConfere } = require('../utils/magicBytes');

const ler = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

test('magic bytes: formatos reais conferem', () => {
  assert.equal(magicBytesConfere(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]), 'image/jpeg'), true);
  assert.equal(magicBytesConfere(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]), 'image/png'), true);
  assert.equal(magicBytesConfere(Buffer.concat([Buffer.from('RIFF'), Buffer.from([0, 0, 0, 0]), Buffer.from('WEBP')]), 'image/webp'), true);
  assert.equal(magicBytesConfere(Buffer.from('%PDF-1.7\n'), 'application/pdf'), true);
  assert.equal(magicBytesConfere(Buffer.from('<?xml version="1.0"?><cte/>'), 'text/xml'), true);
  assert.equal(magicBytesConfere(Buffer.from('<nfeProc/>'), 'application/xml'), true);
});

test('magic bytes: conteúdo disfarçado não confere', () => {
  assert.equal(magicBytesConfere(Buffer.from('MZ\x90\x00 executavel'), 'image/jpeg'), false);
  assert.equal(magicBytesConfere(Buffer.from('<html><script>1</script>'), 'image/png'), false);
  assert.equal(magicBytesConfere(Buffer.from('<!DOCTYPE html><html>'), 'text/xml'), false);
  assert.equal(magicBytesConfere(Buffer.from('%PDF-1.7'), 'image/jpeg'), false);
  assert.equal(magicBytesConfere(Buffer.alloc(0), 'image/jpeg'), false);
  assert.equal(magicBytesConfere(Buffer.from([0xff, 0xd8]), 'image/jpeg'), false);
  assert.equal(magicBytesConfere(Buffer.from('RIFFxxxxAVI '), 'image/webp'), false);
  assert.equal(magicBytesConfere(Buffer.from('qualquer'), 'application/octet-stream'), false);
});

test('middlewares de upload conferem magic bytes', () => {
  assert.match(ler('middlewares/upload.js'), /magicBytesConfere\(req\.file\.buffer, req\.file\.mimetype\)/);
  assert.match(ler('middlewares/uploadDocumento.js'), /magicBytesConfere\(req\.file\.buffer, req\.file\.mimetype\)/);
});

test('código de convite: leitura exige company.settings.manage', () => {
  const src = ler('routes/config.js');
  assert.match(src, /router\.get\('\/codigo-convite'[^)]*requirePermission\('company\.settings\.manage'\)/);
  assert.doesNotMatch(src, /router\.get\('\/codigo-convite'[^)]*company\.settings\.view/);
});

test('push token: não reassocia token de outro usuário', () => {
  const src = ler('routes/push.js');
  assert.doesNotMatch(src, /\.upsert\(/);
  assert.match(src, /existente\.usuario_id !== req\.user\.uid/);
  assert.match(src, /status\(409\)/);
  assert.match(src, /\.eq\('usuario_id', req\.user\.uid\)/);
});
