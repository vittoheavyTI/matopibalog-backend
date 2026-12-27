'use strict';

// Transporte de usuarios.foto_url vindo do corpo (auditoria 2026-12-27,
// integração #914 × #915): sem foto, data URL JPEG/PNG/WebP do painel
// (transporte — quem grava é fotoPainel, sanitizado no Storage, nunca o
// data URL cru) e URL pública de avatar do Storage do próprio projeto
// passam; URL externa arbitrária, esquema perigoso, GIF e URL pública de
// comprovante financeiro são recusados.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  validarFotoUrl, extrairDataUrlFoto, analisarUrlAvatarStorage, MAX_BYTES_DATA_URL,
} = require('../services/fotoUrlValidacao');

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

test('data URL de imagem do painel passa (JPEG/PNG/WebP com magic bytes); GIF não', () => {
  assert.equal(ok(dataUrl('image/jpeg', jpeg)), true);
  assert.equal(ok(dataUrl('image/png', png)), true);
  assert.equal(ok(dataUrl('image/webp', webp)), true);
  // GIF saiu: o sanitizador Sharp bloqueia o loader GIF (mesma allowlist
  // do upload de foto de perfil). GIF antigo já gravado segue grandfather.
  assert.equal(ok(dataUrl('image/gif', gif)), false);
});

test('extrairDataUrlFoto devolve mime+bytes; analisarUrlAvatarStorage devolve uid+bucket+path', () => {
  const extraido = extrairDataUrlFoto(dataUrl('image/png', png));
  assert.equal(extraido.mime, 'image/png');
  assert.ok(extraido.buffer.equals(png));
  assert.ok(extrairDataUrlFoto(dataUrl('image/gif', gif)).erro);
  assert.deepEqual(
    analisarUrlAvatarStorage(`https://${HOST}/storage/v1/object/public/avatars/u1/a.jpg`, SUPABASE_URL),
    { uid: 'u1', bucket: 'avatars', path: 'u1/a.jpg' });
  assert.deepEqual(
    analisarUrlAvatarStorage(`https://${HOST}/storage/v1/object/public/comprovantes/avatars/u2/a.jpg`, SUPABASE_URL),
    { uid: 'u2', bucket: 'comprovantes', path: 'avatars/u2/a.jpg' });
  assert.equal(analisarUrlAvatarStorage('https://exemplo.com/a.jpg', SUPABASE_URL), null);
});

test('teto alinhado ao parser JSON de 2mb: foto no teto cabe, acima recebe erro próprio', () => {
  // 2.097.152 bytes de corpo; base64 do teto + prefixo deixa folga p/ os
  // demais campos — o teto antigo (1,5 MiB) era inalcançável no parser.
  const base64NoTeto = Math.ceil(MAX_BYTES_DATA_URL / 3) * 4;
  assert.ok(base64NoTeto + 'data:image/jpeg;base64,'.length < 2 * 1024 * 1024 - 100 * 1024);
  const noTeto = Buffer.alloc(MAX_BYTES_DATA_URL);
  jpeg.copy(noTeto);
  assert.equal(ok(dataUrl('image/jpeg', noTeto)), true);
  const acima = Buffer.alloc(MAX_BYTES_DATA_URL + 1);
  jpeg.copy(acima);
  const r = validarFotoUrl(dataUrl('image/jpeg', acima), { supabaseUrl: SUPABASE_URL });
  assert.equal(r.ok, false);
  assert.match(r.erro, /muito grande/);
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

test('adminController nunca grava o foto_url cru: sanitiza/publica nos três pontos', () => {
  const fonte = fs.readFileSync(
    path.join(__dirname, '..', 'controllers', 'adminController.js'), 'utf8');
  assert.match(fonte, /require\('\.\.\/services\/fotoPainel'\)/);
  // createMotorista + createUsuario preparam (sanitizam) antes de escrever
  assert.equal((fonte.match(/fotoPreparada = await prepararFotoPainel\(foto_url\);/g) || []).length, 2);
  // updateUsuario prepara com o uid alvo e grandfather pelo valor idêntico
  assert.match(fonte, /prepararFotoPainel\(foto_url, \{ uidAlvo: id, supabase \}\)/);
  assert.match(fonte, /atual\.foto_url !== foto_url/);
  // nenhum caminho grava o valor cru do corpo em foto_url
  assert.equal((fonte.match(/foto_url: foto_url/g) || []).length, 0);
  assert.equal((fonte.match(/updateData\.foto_url = foto_url/g) || []).length, 0);
  assert.match(fonte, /if \(fotoAlterada\) updateData\.foto_url = fotoUrlFinal;/);
});
