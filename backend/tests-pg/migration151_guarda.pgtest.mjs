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
// Complementação Frente A (2026-12-27): a exportação viva E1/E1b traz a
// expressão LITERAL de `Empresa faz upload` e o conjunto completo das 4
// policies de storage.objects (todas limitadas a `documentos`). A fixture
// ao fim deste arquivo reproduz o conjunto E1b literalmente (nome, cmd,
// roles, qual/with_check byte a byte em pg_policies) e variantes da
// literal que alcançariam `avatars` (troca de bucket, OR, NOT, IN,
// remoção da conjunção) — todas abortam. Os casos de família estrutural
// abaixo permanecem como cobertura adicional do scanner.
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
  let criouUsuarios = false;

  before(async () => {
    const { rows } = await pool.query(
      `SELECT to_regclass('storage.objects') AS t`);
    criouStorage = !rows[0].t;
    await pool.query(`
      CREATE SCHEMA IF NOT EXISTS storage;
      CREATE SCHEMA IF NOT EXISTS auth;
      DO $$ BEGIN CREATE ROLE anon NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
      DO $$ BEGIN CREATE ROLE authenticated NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
      DO $$ BEGIN CREATE ROLE service_role NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
      CREATE TABLE IF NOT EXISTS storage.buckets (
        id text PRIMARY KEY, name text, public boolean,
        file_size_limit bigint, allowed_mime_types text[]);
      CREATE TABLE IF NOT EXISTS storage.objects (
        id uuid DEFAULT gen_random_uuid(), bucket_id text, name text, owner uuid);
      ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
    `);
    // usuarios mínima p/ a família estrutural da policy real (SELECT em
    // usuarios). No CI ela já existe (00_bootstrap_pre.sql, mesmas colunas);
    // só removemos no fim se fomos nós que criamos.
    const u = await pool.query(`SELECT to_regclass('public.usuarios') AS t`);
    criouUsuarios = !u.rows[0].t;
    await pool.query(`CREATE TABLE IF NOT EXISTS public.usuarios (
      id uuid PRIMARY KEY, empresa_id uuid, tipo text,
      is_super_admin boolean NOT NULL DEFAULT false)`);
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
    if (criouUsuarios) {
      await pool.query('DROP TABLE IF EXISTS public.usuarios').catch(() => {});
    }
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
      if (/sem prova de não alcançar o bucket avatars|RLS desligado/.test(e.message)) return 'aborta';
      throw e;
    } finally {
      client.release();
    }
  }

  const P = 'CREATE POLICY p151_guarda_test ON storage.objects';
  const aceita = [
    ['sem policy', null],
    ['INSERT documentos nu', `${P} FOR INSERT TO authenticated WITH CHECK (bucket_id='documentos')`],
    ['INSERT comprovantes nu (não alcança avatars; fora do escopo da guarda)',
      `${P} FOR INSERT TO authenticated WITH CHECK (bucket_id='comprovantes')`],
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
    // Família estrutural da policy real `Empresa faz upload` (Frente A):
    // bucket documentos + SELECT em usuarios pelo auth.uid().
    ['INSERT documentos AND EXISTS usuarios por uid (família policy real)',
      `${P} FOR INSERT TO authenticated WITH CHECK (bucket_id='documentos' AND EXISTS (SELECT 1 FROM public.usuarios u WHERE u.id=auth.uid()))`],
    ['INSERT documentos AND EXISTS usuarios empresa/tipo',
      `${P} FOR INSERT TO authenticated WITH CHECK (bucket_id='documentos' AND EXISTS (SELECT 1 FROM public.usuarios u WHERE u.id=auth.uid() AND u.empresa_id IS NOT NULL AND u.tipo='admin'))`],
    ['INSERT EXISTS usuarios AND documentos (ordem trocada)',
      `${P} FOR INSERT TO authenticated WITH CHECK (EXISTS (SELECT 1 FROM public.usuarios u WHERE u.id=auth.uid()) AND bucket_id='documentos')`],
    ['INSERT documentos AND foldername IN (SELECT empresa_id usuarios)',
      `${P} FOR INSERT TO authenticated WITH CHECK (bucket_id='documentos' AND (storage.foldername(name))[1] IN (SELECT u.empresa_id::text FROM public.usuarios u WHERE u.id=auth.uid()))`],
    ['INSERT documentos AND EXISTS usuarios foldername=empresa',
      `${P} FOR INSERT TO authenticated WITH CHECK (bucket_id='documentos' AND EXISTS (SELECT 1 FROM public.usuarios u WHERE u.id=auth.uid() AND u.empresa_id::text=(storage.foldername(name))[1]))`],
    ['INSERT documentos AND subquery escalar usuarios',
      `${P} FOR INSERT TO authenticated WITH CHECK (bucket_id='documentos' AND (SELECT u.empresa_id FROM public.usuarios u WHERE u.id=auth.uid()) IS NOT NULL)`],
    ['INSERT documentos AND uid AND EXISTS usuarios (três conjunções)',
      `${P} FOR INSERT TO authenticated WITH CHECK (bucket_id='documentos' AND auth.uid() IS NOT NULL AND EXISTS (SELECT 1 FROM public.usuarios u WHERE u.id=auth.uid() AND (u.tipo='admin' OR u.is_super_admin)))`],
    ['ALL documentos AND EXISTS usuarios só USING',
      `${P} FOR ALL TO authenticated USING (bucket_id='documentos' AND EXISTS (SELECT 1 FROM public.usuarios u WHERE u.id=auth.uid()))`],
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
    // Adversariais com usuarios: subquery não salva policy que alcança avatars.
    ['INSERT documentos OR EXISTS usuarios',
      `${P} FOR INSERT TO authenticated WITH CHECK (bucket_id='documentos' OR EXISTS (SELECT 1 FROM public.usuarios u WHERE u.id=auth.uid()))`],
    ['INSERT só EXISTS usuarios sem bucket',
      `${P} FOR INSERT TO authenticated WITH CHECK (EXISTS (SELECT 1 FROM public.usuarios u WHERE u.id=auth.uid()))`],
    ['INSERT avatars AND EXISTS usuarios',
      `${P} FOR INSERT TO authenticated WITH CHECK (bucket_id='avatars' AND EXISTS (SELECT 1 FROM public.usuarios u WHERE u.id=auth.uid()))`],
    ['INSERT (documentos AND EXISTS usuarios) OR true',
      `${P} FOR INSERT TO authenticated WITH CHECK ((bucket_id='documentos' AND EXISTS (SELECT 1 FROM public.usuarios u WHERE u.id=auth.uid())) OR true)`],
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

  // ── Fixture literal E1/E1b (leitura viva 2026-12-27) ──────────────────
  // Expressões exatamente como pg_policies as devolve em produção.
  const LITERAL_UPLOAD = "((bucket_id = 'documentos'::text) AND ((storage.foldername(name))[1] = ( SELECT (usuarios.empresa_id)::text AS empresa_id\n   FROM usuarios\n  WHERE (usuarios.id = auth.uid()))))";
  const CONJUNTO_E1B = [
    ['Admin ve documentos da empresa', 'SELECT', '{authenticated}',
      "((bucket_id = 'documentos'::text) AND ((( SELECT usuarios.tipo\n   FROM usuarios\n  WHERE (usuarios.id = auth.uid())) = 'admin'::text) OR ((storage.foldername(name))[1] = ( SELECT (usuarios.empresa_id)::text AS empresa_id\n   FROM usuarios\n  WHERE (usuarios.id = auth.uid())))))", null],
    ['Backend service upload', 'INSERT', '{service_role}',
      null, "(bucket_id = 'documentos'::text)"],
    ['Empresa faz upload', 'INSERT', '{authenticated}', null, LITERAL_UPLOAD],
    ['Empresa ve seus documentos', 'SELECT', '{authenticated}',
      "((bucket_id = 'documentos'::text) AND ((storage.foldername(name))[1] = ( SELECT (usuarios.empresa_id)::text AS empresa_id\n   FROM usuarios\n  WHERE (usuarios.id = auth.uid()))))", null],
  ];
  const dropConjunto = CONJUNTO_E1B
    .map(([nome]) => `DROP POLICY IF EXISTS "${nome}" ON storage.objects;`).join('\n');

  async function criarConjuntoE1B() {
    await pool.query('DROP POLICY IF EXISTS p151_guarda_test ON storage.objects');
    await pool.query(dropConjunto);
    await pool.query(`DELETE FROM storage.buckets WHERE id = 'avatars'`);
    for (const [nome, cmd, roles, qual, check] of CONJUNTO_E1B) {
      const role = roles.replace(/[{}]/g, '');
      const clausula = cmd === 'INSERT' ? `WITH CHECK ${check}` : `USING ${qual}`;
      await pool.query(
        `CREATE POLICY "${nome}" ON storage.objects FOR ${cmd} TO ${role} ${clausula}`);
    }
  }

  test('151 aceita: conjunto literal E1b (4 policies, todas documentos)', async () => {
    await criarConjuntoE1B();
    try {
      // O conjunto em pg_policies é byte a byte o da exportação viva.
      const { rows } = await pool.query(
        `SELECT policyname, permissive, roles, cmd, qual, with_check
           FROM pg_policies
          WHERE schemaname='storage' AND tablename='objects'
          ORDER BY policyname`);
      assert.equal(rows.length, 4);
      for (const [i, [nome, cmd, roles, qual, check]] of CONJUNTO_E1B.entries()) {
        assert.equal(rows[i].policyname, nome);
        assert.equal(rows[i].permissive, 'PERMISSIVE');
        assert.equal(String(rows[i].roles), roles);
        assert.equal(rows[i].cmd, cmd);
        assert.equal(rows[i].qual, qual, `${nome} qual literal`);
        assert.equal(rows[i].with_check, check, `${nome} with_check literal`);
      }
      const client = await pool.connect();
      try {
        await client.query(migration);
        await client.query(migration); // idempotente com o conjunto presente
        const { rows: b } = await client.query(
          `SELECT count(*)::int AS c FROM storage.buckets
            WHERE id = 'avatars' AND public AND file_size_limit = 10485760`);
        assert.equal(b[0].c, 1, 'bucket avatars criado com o conjunto E1b presente');
      } finally { client.release(); }
    } finally {
      await pool.query(dropConjunto).catch(() => {});
    }
  });

  // Variantes da literal que alcançariam avatars: a guarda aborta em todas,
  // mesmo com o restante do conjunto E1b intacto.
  const variantesAborta = [
    ['bucket trocado p/ avatars',
      LITERAL_UPLOAD.replace("'documentos'", "'avatars'")],
    ['OR true ao fim da literal', `(${LITERAL_UPLOAD} OR true)`],
    ['OR bucket avatars', `(${LITERAL_UPLOAD} OR (bucket_id = 'avatars'::text))`],
    ['OR bucket comprovantes sem conjunção documentos',
      "((bucket_id = 'comprovantes'::text) OR ((storage.foldername(name))[1] = ( SELECT (usuarios.empresa_id)::text AS empresa_id\n   FROM usuarios\n  WHERE (usuarios.id = auth.uid()))))"],
    ['NOT sobre a literal', `(NOT ${LITERAL_UPLOAD})`],
    ['IN (documentos, avatars) no lugar da igualdade',
      LITERAL_UPLOAD.replace("(bucket_id = 'documentos'::text)",
        "(bucket_id IN ('documentos'::text, 'avatars'::text))")],
    ['sem a conjunção de bucket (só foldername × empresa)',
      "((storage.foldername(name))[1] = ( SELECT (usuarios.empresa_id)::text AS empresa_id\n   FROM usuarios\n  WHERE (usuarios.id = auth.uid())))"],
    ['<> documentos no lugar da igualdade',
      LITERAL_UPLOAD.replace("(bucket_id = 'documentos'::text)",
        "(bucket_id <> 'documentos'::text)")],
    ['documentos AND avatars (fail-closed)',
      `(${LITERAL_UPLOAD} AND (bucket_id = 'avatars'::text))`],
  ];
  for (const [nome, expr] of variantesAborta) {
    test(`151 aborta: variante da literal E1 — ${nome}`, async () => {
      await criarConjuntoE1B();
      try {
        await pool.query('DROP POLICY "Empresa faz upload" ON storage.objects');
        await pool.query(
          `CREATE POLICY "Empresa faz upload" ON storage.objects
             FOR INSERT TO authenticated WITH CHECK ${expr}`);
        const client = await pool.connect();
        try {
          await assert.rejects(client.query(migration),
            /sem prova de não alcançar o bucket avatars/);
        } finally {
          await client.query('ROLLBACK').catch(() => {});
          client.release();
        }
      } finally {
        await pool.query(dropConjunto).catch(() => {});
      }
    });
  }

  test('151 aborta: 5ª policy de escrita alcançando avatars sobre o conjunto E1b', async () => {
    await criarConjuntoE1B();
    try {
      await pool.query(
        `CREATE POLICY p151_guarda_test ON storage.objects
           FOR INSERT TO authenticated WITH CHECK (bucket_id='avatars')`);
      const client = await pool.connect();
      try {
        await assert.rejects(client.query(migration),
          /sem prova de não alcançar o bucket avatars/);
      } finally {
        await client.query('ROLLBACK').catch(() => {});
        client.release();
      }
    } finally {
      await pool.query('DROP POLICY IF EXISTS p151_guarda_test ON storage.objects')
        .catch(() => {});
      await pool.query(dropConjunto).catch(() => {});
    }
  });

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

  test('151 aborta: policy p/ role custom herdada por authenticated', async () => {
    // GRANT papel TO authenticated: a policy não nomeia authenticated,
    // mas quem herda o papel escreve — a guarda tem de enxergar.
    await pool.query(`
      DO $$ BEGIN CREATE ROLE papel151_test NOLOGIN;
      EXCEPTION WHEN duplicate_object THEN NULL; END $$;
      GRANT papel151_test TO authenticated;`);
    try {
      assert.equal(await aplicar(
        `${P} FOR INSERT TO papel151_test WITH CHECK (true)`), 'aborta');
      assert.equal(await aplicar(
        `${P} FOR INSERT TO papel151_test WITH CHECK (bucket_id='documentos')`),
        'aceita');
    } finally {
      await pool.query('DROP POLICY IF EXISTS p151_guarda_test ON storage.objects')
        .catch(() => {});
      await pool.query('REVOKE papel151_test FROM authenticated').catch(() => {});
      await pool.query('DROP ROLE IF EXISTS papel151_test').catch(() => {});
    }
  });

  test('151 aborta: RLS desligado em storage.objects', async () => {
    await pool.query('ALTER TABLE storage.objects DISABLE ROW LEVEL SECURITY');
    try {
      assert.equal(await aplicar(null), 'aborta');
    } finally {
      await pool.query('ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY');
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
