// Testes REAIS (PostgreSQL isolado) da guarda de policies da migration 151
// (bucket público `avatars`, NÃO aplicada em produção por este teste).
//
// A guarda aborta a migration se existir policy PERMISSIVE de escrita
// (INSERT/UPDATE/DELETE/ALL) para anon/authenticated/PUBLIC em
// storage.objects sem prova de que ela nunca alcança 'avatars': a espinha
// AND da expressão decomposta (pg_policies.qual/with_check) precisa nomear
// outro bucket em igualdade exata (bucket_id = '<outro>'::text).
//
// Regressão 2026-12-27: a guarda anterior só aceitava a igualdade NUA e
// rejeitava policy legítima limitada a outro bucket com conjunção
// adicional (ex.: bucket 'documentos' AND auth.uid() IS NOT NULL, forma da
// policy real de upload) e UPDATE/ALL só com USING (with_check NULL).
//
// Fixtures 100% sintéticas; schema storage/auth de mentira criado só se
// ausente e removido ao fim. Pula sem DATABASE_URL; recusa host Supabase.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import pg from 'pg';

const CONN = process.env.DATABASE_URL;
const migration = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), '..', 'migrations',
    '151_bucket_avatars_publico.sql'), 'utf8');

if (!CONN) {
  test('migration 151 guarda PG (pulado: sem DATABASE_URL)', { skip: true }, () => {});
} else if (/supabase\.co|pooler\.supabase/.test(CONN)) {
  test('migration 151 guarda PG (recusado: DATABASE_URL de Supabase)', { skip: true }, () => {});
} else {
  registrar();
}

function registrar() {
  const pool = new pg.Pool({ connectionString: CONN, max: 2 });
  let criouStorage = false;

  before(async () => {
    const { rows } = await pool.query(
      `SELECT to_regclass('storage.objects') AS t`);
    criouStorage = !rows[0].t;
    await pool.query(`
      CREATE SCHEMA IF NOT EXISTS storage;
      CREATE SCHEMA IF NOT EXISTS auth;
      DO $$ BEGIN CREATE ROLE anon NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
      DO $$ BEGIN CREATE ROLE authenticated NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
      CREATE TABLE IF NOT EXISTS storage.buckets (
        id text PRIMARY KEY, name text, public boolean,
        file_size_limit bigint, allowed_mime_types text[]);
      CREATE TABLE IF NOT EXISTS storage.objects (
        id uuid DEFAULT gen_random_uuid(), bucket_id text, name text, owner uuid);
      ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
    `);
    const fn = await pool.query(
      `SELECT to_regprocedure('auth.uid()') AS uid,
              to_regprocedure('auth.role()') AS role,
              to_regprocedure('storage.foldername(text)') AS folder`);
    if (!fn.rows[0].uid) {
      await pool.query(`CREATE FUNCTION auth.uid() RETURNS uuid
        LANGUAGE sql STABLE AS $$ SELECT NULL::uuid $$`);
    }
    if (!fn.rows[0].role) {
      await pool.query(`CREATE FUNCTION auth.role() RETURNS text
        LANGUAGE sql STABLE AS $$ SELECT 'authenticated'::text $$`);
    }
    if (!fn.rows[0].folder) {
      await pool.query(`CREATE FUNCTION storage.foldername(name text) RETURNS text[]
        LANGUAGE sql IMMUTABLE AS $$ SELECT string_to_array(name, '/') $$`);
    }
  });

  after(async () => {
    await pool.query('DROP POLICY IF EXISTS p151_guarda_test ON storage.objects').catch(() => {});
    await pool.query(`DELETE FROM storage.buckets WHERE id = 'avatars'`).catch(() => {});
    if (criouStorage) {
      await pool.query('DROP SCHEMA storage CASCADE').catch(() => {});
    }
    await pool.end();
  });

  async function aplicar(ddl) {
    await pool.query('DROP POLICY IF EXISTS p151_guarda_test ON storage.objects');
    await pool.query(`DELETE FROM storage.buckets WHERE id = 'avatars'`);
    if (ddl) await pool.query(ddl);
    const client = await pool.connect();
    try {
      await client.query(migration);
      const { rows } = await client.query(
        `SELECT count(*)::int AS c FROM storage.buckets
          WHERE id = 'avatars' AND public AND file_size_limit = 10485760`);
      assert.equal(rows[0].c, 1, 'bucket avatars criado com a configuração da 151');
      await client.query(migration); // idempotente
      return 'aceita';
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      if (/sem prova de não alcançar o bucket avatars/.test(e.message)) return 'aborta';
      throw e;
    } finally {
      client.release();
    }
  }

  const P = 'CREATE POLICY p151_guarda_test ON storage.objects';
  const aceita = [
    ['sem policy', null],
    ['INSERT documentos nu', `${P} FOR INSERT TO authenticated WITH CHECK (bucket_id='documentos')`],
    ['INSERT documentos AND uid (forma da policy real de upload)',
      `${P} FOR INSERT TO authenticated WITH CHECK (bucket_id='documentos' AND auth.uid() IS NOT NULL)`],
    ['INSERT documentos AND role AND foldername',
      `${P} FOR INSERT TO authenticated WITH CHECK (bucket_id='documentos' AND auth.role()='authenticated' AND (storage.foldername(name))[1]=auth.uid()::text)`],
    ['INSERT uid AND documentos (ordem trocada)',
      `${P} FOR INSERT TO authenticated WITH CHECK (auth.uid() IS NOT NULL AND bucket_id='documentos')`],
    ['INSERT documentos AND OR interno (só estreita)',
      `${P} FOR INSERT TO authenticated WITH CHECK (bucket_id='documentos' AND (owner=auth.uid() OR owner IS NULL))`],
    ['INSERT documentos AND EXISTS (subquery só estreita)',
      `${P} FOR INSERT TO authenticated WITH CHECK (bucket_id='documentos' AND EXISTS (SELECT 1 FROM storage.objects o WHERE o.bucket_id='avatars' OR true))`],
    ['INSERT literal com AND/parênteses/aspas',
      `${P} FOR INSERT TO authenticated WITH CHECK (bucket_id='documentos' AND name='it''s (a AND b)')`],
    ['UPDATE documentos só USING (with_check NULL)',
      `${P} FOR UPDATE TO authenticated USING (bucket_id='documentos' AND auth.uid() IS NOT NULL)`],
    ['ALL documentos só USING', `${P} FOR ALL TO authenticated USING (bucket_id='documentos')`],
    ['DELETE documentos AND owner',
      `${P} FOR DELETE TO authenticated USING (bucket_id='documentos' AND owner=auth.uid())`],
    ['SELECT avatars (leitura fora da guarda)',
      `${P} FOR SELECT TO anon USING (bucket_id='avatars')`],
    ['RESTRICTIVE INSERT true (não concede acesso)',
      `${P} AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (true)`],
    ['INSERT documentos AND CASE (AND com newline no deparse)',
      `${P} FOR INSERT TO authenticated WITH CHECK (bucket_id='documentos' AND (CASE WHEN owner IS NULL THEN true ELSE true END))`],
  ];
  const aborta = [
    ['INSERT documentos OR true', `${P} FOR INSERT TO authenticated WITH CHECK (bucket_id='documentos' OR true)`],
    ['INSERT avatars AND uid', `${P} FOR INSERT TO authenticated WITH CHECK (bucket_id='avatars' AND auth.uid() IS NOT NULL)`],
    ['INSERT bucket_id <> comprovantes', `${P} FOR INSERT TO authenticated WITH CHECK (bucket_id<>'comprovantes')`],
    ['INSERT IN (documentos, avatars)', `${P} FOR INSERT TO authenticated WITH CHECK (bucket_id IN ('documentos','avatars'))`],
    ['INSERT IN (documentos, comprovantes)', `${P} FOR INSERT TO authenticated WITH CHECK (bucket_id IN ('documentos','comprovantes'))`],
    ['INSERT sem bucket_id', `${P} FOR INSERT TO authenticated WITH CHECK (auth.uid() IS NOT NULL)`],
    ['INSERT NOT documentos', `${P} FOR INSERT TO authenticated WITH CHECK (NOT (bucket_id='documentos'))`],
    ['INSERT documentos OR avatars', `${P} FOR INSERT TO authenticated WITH CHECK (bucket_id='documentos' OR bucket_id='avatars')`],
    ['INSERT (documentos OR true) AND uid', `${P} FOR INSERT TO authenticated WITH CHECK ((bucket_id='documentos' OR true) AND auth.uid() IS NOT NULL)`],
    ['INSERT documentos AND avatars (fail-closed)', `${P} FOR INSERT TO authenticated WITH CHECK (bucket_id='documentos' AND bucket_id='avatars')`],
    ['INSERT = ANY (ARRAY[documentos])', `${P} FOR INSERT TO authenticated WITH CHECK (bucket_id = ANY (ARRAY['documentos']))`],
    ['INSERT COALESCE(documentos, true)', `${P} FOR INSERT TO authenticated WITH CHECK (coalesce(bucket_id='documentos', true))`],
    ['INSERT CASE documentos', `${P} FOR INSERT TO authenticated WITH CHECK (CASE WHEN bucket_id='documentos' THEN true ELSE true END)`],
    ['INSERT LIKE doc%', `${P} FOR INSERT TO authenticated WITH CHECK (bucket_id LIKE 'doc%')`],
    ['INSERT literal forjando conjunção + OR true',
      `${P} FOR INSERT TO authenticated WITH CHECK (bucket_id='documentos' AND name=') AND (bucket_id = ''documentos''::text) AND (' OR true)`],
    ['INSERT $$ forjando conjunção + OR true',
      `${P} FOR INSERT TO authenticated WITH CHECK (name = $$) AND (bucket_id = 'documentos'::text) AND ($$ OR true)`],
    ['INSERT true PUBLIC', `${P} FOR INSERT TO PUBLIC WITH CHECK (true)`],
    ['INSERT true anon', `${P} FOR INSERT TO anon WITH CHECK (true)`],
    ['UPDATE qual documentos / check avatars',
      `${P} FOR UPDATE TO authenticated USING (bucket_id='documentos') WITH CHECK (bucket_id='avatars')`],
    ['UPDATE qual documentos / check comprovantes',
      `${P} FOR UPDATE TO authenticated USING (bucket_id='documentos') WITH CHECK (bucket_id='comprovantes')`],
    ['ALL true', `${P} FOR ALL TO authenticated USING (true)`],
    ['DELETE true', `${P} FOR DELETE TO authenticated USING (true)`],
    ['INSERT igualdade reversa (fail-closed)',
      `${P} FOR INSERT TO authenticated WITH CHECK ('documentos'=bucket_id AND auth.uid() IS NOT NULL)`],
    ['INSERT cast varchar (fail-closed)',
      `${P} FOR INSERT TO authenticated WITH CHECK (bucket_id='documentos'::character varying AND auth.uid() IS NOT NULL)`],
    ['INSERT documentos AND CASE ... OR true',
      `${P} FOR INSERT TO authenticated WITH CHECK (bucket_id='documentos' AND (CASE WHEN owner IS NULL THEN true ELSE true END) OR true)`],
  ];

  for (const [nome, ddl] of aceita) {
    test(`151 aceita: ${nome}`, async () => {
      assert.equal(await aplicar(ddl), 'aceita');
    });
  }
  for (const [nome, ddl] of aborta) {
    test(`151 aborta: ${nome}`, async () => {
      assert.equal(await aplicar(ddl), 'aborta');
    });
  }

  test('151 aborta: bucket avatars pré-existente divergente', async () => {
    await pool.query('DROP POLICY IF EXISTS p151_guarda_test ON storage.objects');
    await pool.query(`DELETE FROM storage.buckets WHERE id = 'avatars'`);
    await pool.query(
      `INSERT INTO storage.buckets VALUES ('avatars','avatars',false,NULL,NULL)`);
    const client = await pool.connect();
    try {
      await assert.rejects(client.query(migration), /configuração divergente/);
    } finally {
      await client.query('ROLLBACK').catch(() => {});
      client.release();
    }
  });

  test('151 não deixa função temporária para trás', async () => {
    await aplicar(null);
    const { rows } = await pool.query(
      `SELECT count(*)::int AS c FROM pg_proc
        WHERE proname = 'matopiba_151_buckets_espinha'`);
    assert.equal(rows[0].c, 0);
  });
}
