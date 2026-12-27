'use strict';

// Bucket público `avatars` (migration 151, não aplicada por este PR):
// path novo fora de `comprovantes`, extensão pelo MIME validado, fallback
// legado só quando o bucket ainda não existe e tradução da URL legada.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  BUCKET_AVATARS, BUCKET_LEGADO, extensaoAvatar, pathAvatar,
  pathAvatarLegado, bucketInexistente, pathNovoDeUrlLegada,
} = require('../services/avatarStorage');

test('buckets: avatar fora de comprovantes', () => {
  assert.equal(BUCKET_AVATARS, 'avatars');
  assert.equal(BUCKET_LEGADO, 'comprovantes');
});

test('extensão vem do MIME da allowlist, nunca do nome original', () => {
  assert.equal(extensaoAvatar('image/jpeg'), '.jpg');
  assert.equal(extensaoAvatar('image/png'), '.png');
  assert.equal(extensaoAvatar('image/webp'), '.webp');
  assert.equal(extensaoAvatar('text/html'), null);
  assert.equal(extensaoAvatar('image/gif'), null);
  assert.equal(extensaoAvatar(undefined), null);
});

test('path novo <uid>/profile_<ts>.<ext>; legado mantém prefixo avatars/', () => {
  assert.equal(pathAvatar('u1', 'image/png', 123), 'u1/profile_123.png');
  assert.equal(pathAvatarLegado('u1', 'image/png', 123), 'avatars/u1/profile_123.png');
  assert.equal(pathAvatar('u1', 'text/html', 123), null);
  assert.equal(pathAvatar(null, 'image/png', 123), null);
});

test('fallback legado só para bucket inexistente', () => {
  assert.equal(bucketInexistente(new Error('Bucket not found')), true);
  assert.equal(bucketInexistente({ message: 'Object not found', statusCode: '404' }), false);
  assert.equal(bucketInexistente(new Error('permission denied')), false);
  assert.equal(bucketInexistente(null), false);
});

test('URL legada comprovantes/avatars vira path do bucket novo', () => {
  assert.equal(
    pathNovoDeUrlLegada('https://proj.supabase.co/storage/v1/object/public/comprovantes/avatars/u1/profile_1.jpg'),
    'u1/profile_1.jpg',
  );
  assert.equal(pathNovoDeUrlLegada('https://proj.supabase.co/storage/v1/object/public/avatars/u1/profile_1.jpg'), null);
  assert.equal(pathNovoDeUrlLegada('https://exemplo.com/foto.jpg'), null);
  assert.equal(pathNovoDeUrlLegada(null), null);
});

test('migration 151: bucket público avatars, limites do upload, sem tocar comprovantes', () => {
  const sql = fs.readFileSync(
    path.join(__dirname, '..', 'migrations', '151_bucket_avatars_publico.sql'), 'utf8');
  assert.match(sql, /INSERT INTO storage\.buckets[\s\S]*'avatars', 'avatars', true, 10485760/);
  assert.match(sql, /ARRAY\['image\/jpeg', 'image\/png', 'image\/webp'\]/);
  assert.match(sql, /NÃO aplicada por este PR/);
  assert.doesNotMatch(sql, /UPDATE storage\.buckets SET public = false/);
  assert.doesNotMatch(sql, /CREATE POLICY/i);
});

test('migration 151: guarda aborta escrita anon/authenticated/PUBLIC (INSERT/UPDATE/DELETE/ALL)', () => {
  const sql = fs.readFileSync(
    path.join(__dirname, '..', 'migrations', '151_bucket_avatars_publico.sql'), 'utf8');
  // Comando e papéis verificados diretamente — sem heurística de texto.
  assert.match(sql, /p\.permissive = 'PERMISSIVE'/);
  assert.match(sql, /p\.cmd IN \('INSERT','UPDATE','DELETE','ALL'\)/);
  assert.match(sql, /p\.roles && ARRAY\['anon','authenticated','public'\]::name\[\]/);
  assert.doesNotMatch(sql, /LIKE '%bucket_id%'/);
  assert.doesNotMatch(sql, /LIKE '%avatars%'/);
  // DDL de policy concorrente travado entre guarda e INSERT.
  assert.match(sql, /LOCK TABLE storage\.objects IN SHARE ROW EXCLUSIVE MODE/);
  // Única exceção: expressão exata a outro bucket, por comando.
  assert.match(sql, /WHEN 'INSERT' THEN[\s\S]*?p\.with_check/);
  assert.match(sql, /WHEN 'DELETE' THEN[\s\S]*?p\.qual/);
  assert.match(sql, /ELSE -- UPDATE \/ ALL/);
  const m = sql.match(/~ '(\^\\\(bucket_id[^']*(?:''[^']*)*)'/);
  assert.ok(m, 'regex de expressão exata presente');
  const re = new RegExp(m[1].replace(/''/g, "'"));
  assert.equal(re.test("(bucket_id = 'documentos'::text)"), true);
  assert.equal(re.test("(bucket_id = 'avatars'::text)"), true); // barrado pelo <> 'avatars'
  assert.match(sql, /<> 'avatars'/);
  // Escapes que a heurística antiga deixava passar:
  assert.equal(re.test("((bucket_id = 'documentos'::text) OR true)"), false);
  assert.equal(re.test("((bucket_id = 'avatars'::text) AND (auth.uid() IS NOT NULL))"), false);
  assert.equal(re.test('true'), false);
  assert.equal(re.test("(bucket_id <> 'comprovantes'::text)"), false);
  assert.equal(re.test(""), false);
});

test('authController grava avatar no bucket novo (único getPublicUrl restante)', () => {
  const src = fs.readFileSync(
    path.join(__dirname, '..', 'controllers', 'authController.js'), 'utf8');
  // Publicação reusada de fotoPainel (bucket novo + fallback legado +
  // HEAD + remoção de órfão num caminho só, painel e perfil).
  assert.match(src, /publicarFotoPainel\(supabase, req\.user\.uid/);
  assert.doesNotMatch(src, /from\('comprovantes'\)\.getPublicUrl/);
  assert.doesNotMatch(src, /path\.extname\(file\.originalname\)/);
  // Upload novo publica só bytes sanitizados (EXIF/GPS removido), nunca o
  // buffer original — inclusive no fallback legado.
  assert.match(src, /sanitizarAvatar\(file\.buffer, file\.mimetype\)/);
  assert.doesNotMatch(src, /\.upload\(fileName, file\.buffer/);
});
