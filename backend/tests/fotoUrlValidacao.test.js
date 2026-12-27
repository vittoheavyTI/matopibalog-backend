'use strict';

// Allowlist de usuarios.foto_url vindo do corpo (auditoria 2026-12-27):
// sem foto, data URL de imagem do painel e URL pública de avatar do
// Storage do próprio projeto passam; URL externa arbitrária, esquema
// perigoso e URL pública de comprovante financeiro são recusados.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { validarFotoUrl, MAX_BYTES_DATA_URL } = require('../services/fotoUrlValidacao');

const SUPABASE_URL = 'https://projeto-exemplo.supabase.co';
const HOST = 'projeto-exemplo.supabase.co';
const ok = (v) => validarFotoUrl(v, { supabaseUrl: SUPABASE_URL }).ok;

const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2]);
const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.from([4, 0, 0, 0]), Buffer.from('WEBP')]);
const gif = Buffer.from('GIF89a\x01\x00\x01\x00', 'binary');
const dataUrl = (mime, buf) => `data:${mime};base64,${buf.toString('base64')}`;

test('sem foto passa: undefined, null e string vazia (remover foto)', () => {
  assert.equal(ok(undefined), true);
  assert.equal(ok(null), true);
  assert.equal(ok(''), true);
});

test('data URL de imagem do painel passa (JPEG/PNG/WebP/GIF com magic bytes)', () => {
  assert.equal(ok(dataUrl('image/jpeg', jpeg)), true);
  assert.equal(ok(dataUrl('image/png', png)), true);
  assert.equal(ok(dataUrl('image/webp', webp)), true);
  assert.equal(ok(dataUrl('image/gif', gif)), true);
});

test('data URL recusado: SVG, HTML, magic divergente, base64 inválido, gigante', () => {
  assert.equal(ok(dataUrl('image/svg+xml', Buffer.from('<svg onload=alert(1)>'))), false);
  assert.equal(ok(dataUrl('text/html', Buffer.from('<script>1</script>'))), false);
  assert.equal(ok(dataUrl('image/png', jpeg)), false); // MIME declarado ≠ bytes
  assert.equal(ok('data:image/png;base64,!!!nao-base64!!!'), false);
  assert.equal(ok('data:image/png;base64,'), false);
  const gigante = Buffer.alloc(MAX_BYTES_DATA_URL + 1);
  jpeg.copy(gigante);
  assert.equal(ok(dataUrl('image/jpeg', gigante)), false);
});

test('URL pública de avatar do próprio Storage passa (bucket novo e legado)', () => {
  assert.equal(ok(`https://${HOST}/storage/v1/object/public/avatars/u1/profile_1.jpg`), true);
  assert.equal(ok(`https://${HOST}/storage/v1/object/public/comprovantes/avatars/u1/profile_1.jpg`), true);
});

test('URL externa arbitrária é recusada (host, esquema e disfarces)', () => {
  assert.equal(ok('https://exemplo.com/foto.jpg'), false);
  assert.equal(ok('http://exemplo.com/foto.jpg'), false);
  assert.equal(ok(`http://${HOST}/storage/v1/object/public/avatars/u1/a.jpg`), false); // http
  assert.equal(ok(`https://outro-projeto.supabase.co/storage/v1/object/public/avatars/u1/a.jpg`), false);
  assert.equal(ok(`https://${HOST}@exemplo.com/storage/v1/object/public/avatars/u1/a.jpg`), false);
  assert.equal(ok(`https://exemplo.com@${HOST}/storage/v1/object/public/avatars/u1/a.jpg`), false);
  assert.equal(ok('javascript:alert(1)'), false);
  assert.equal(ok('//exemplo.com/foto.jpg'), false);
  assert.equal(ok('foto.jpg'), false);
});

test('Storage fora do avatar é recusado: comprovante financeiro e signed URL', () => {
  assert.equal(ok(`https://${HOST}/storage/v1/object/public/comprovantes/m1/despesas/a.jpg`), false);
  assert.equal(ok(`https://${HOST}/storage/v1/object/sign/avatars/u1/a.jpg?token=x`), false);
  assert.equal(ok(`https://${HOST}/storage/v1/object/public/avatars/u1/sub/a.jpg`), false);
  assert.equal(ok(`https://${HOST}/storage/v1/object/public/avatars/../a.jpg`), false);
  assert.equal(ok(`https://${HOST}/storage/v1/object/public/avatars/u1/a.jpg#frag`), false);
});

test('tipo não-string e espaços são recusados; sem SUPABASE_URL, https falha fechado', () => {
  assert.equal(ok(123), false);
  assert.equal(ok({ url: 'x' }), false);
  assert.equal(ok(['x']), false);
  assert.equal(ok(true), false);
  assert.equal(ok(` https://${HOST}/storage/v1/object/public/avatars/u1/a.jpg `), false);
  assert.equal(validarFotoUrl(`https://${HOST}/storage/v1/object/public/avatars/u1/a.jpg`, { supabaseUrl: '' }).ok, false);
  assert.equal(validarFotoUrl(dataUrl('image/jpeg', jpeg), { supabaseUrl: '' }).ok, true);
});

test('adminController valida nos três pontos de escrita, com grandfather no update', () => {
  const fonte = fs.readFileSync(
    path.join(__dirname, '..', 'controllers', 'adminController.js'), 'utf8');
  assert.match(fonte, /require\('\.\.\/services\/fotoUrlValidacao'\)/);
  // createMotorista + createUsuario validam antes de escrever
  assert.equal((fonte.match(/const validacaoFoto = validarFotoUrl\(foto_url\);/g) || []).length, 2);
  // updateUsuario: recusa valor novo fora da allowlist, aceita o atual idêntico
  assert.match(fonte, /foto_url !== undefined && !validarFotoUrl\(foto_url\)\.ok/);
  assert.match(fonte, /atual\.foto_url !== foto_url/);
  // nenhum caminho grava foto_url sem passar pela validação acima
  assert.equal((fonte.match(/foto_url: foto_url \|\| null/g) || []).length, 2);
  assert.match(fonte, /if \(foto_url !== undefined\) updateData\.foto_url = foto_url;/);
});
