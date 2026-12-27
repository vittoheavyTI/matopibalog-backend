// Testes REAIS (PostgreSQL isolado) da migration 156 — remoção da policy
// "Admin ve documentos da empresa" (storage.objects, bucket documentos;
// NÃO aplicada em produção).
//
// Fonte viva: E1b (leitura de 2026-12-27). As 4 policies do bucket são
// reproduzidas literalmente. Bucket documentos é privado e estava vazio
// na leitura — exposição latente/futura, não vazamento consumado.
//
// Prova: ANTES, interno comum da empresa A (tipo='admin' legado) lê os
// objetos de B; motorista A só a própria pasta; upload continua preso à
// própria pasta. DEPOIS da 156: cada um só a própria pasta, superadmin
// sem empresa não lê direto (backend é service_role), upload legítimo
// intacto. Guarda: divergente/inesperada/irrestrita/sem-restante abortam;
// policy restrita a outro bucket não bloqueia nem é tocada.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import pg from 'pg';

const CONN = process.env.DATABASE_URL;
const migration = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), '..', 'migrations',
    '156_storage_documentos_remover_admin_global.sql'), 'utf8');

const EMP_A = 'aaaaaaaa-0000-0000-0000-000000000001';
const EMP_B = 'bbbbbbbb-0000-0000-0000-000000000002';
const USUARIOS = [
  ['11111111-0000-0000-0000-000000000001', EMP_A, 'admin'],     // interno comum A
  ['33333333-0000-0000-0000-000000000003', EMP_A, 'motorista'], // motorista A
  ['44444444-0000-0000-0000-000000000004', EMP_B, 'admin'],     // admin B
  ['55555555-0000-0000-0000-000000000005', null, 'admin'],      // superadmin vivo
  ['88888888-0000-0000-0000-000000000008', EMP_A, 'operador'],  // tipo não-admin A
];
const [U_INTERNO_A, U_MOTORISTA_A, U_ADMIN_B, U_SUPER, U_OPERADOR_A] =
  USUARIOS.map((u) => u[0]);

const SUB_TIPO = "(( SELECT usuarios.tipo\n   FROM usuarios\n  WHERE (usuarios.id = auth.uid())) = 'admin'::text)";
const SUB_EMP = "( SELECT (usuarios.empresa_id)::text AS empresa_id\n   FROM usuarios\n  WHERE (usuarios.id = auth.uid()))";
const POLICIES_E1B = [
  ['Admin ve documentos da empresa', '{authenticated}', 'SELECT',
    `((bucket_id = 'documentos'::text) AND (${SUB_TIPO} OR ((storage.foldername(name))[1] = ${SUB_EMP})))`,
    null],
  ['Backend service upload', '{service_role}', 'INSERT',
    null, "(bucket_id = 'documentos'::text)"],
  ['Empresa faz upload', '{authenticated}', 'INSERT',
    null, `((bucket_id = 'documentos'::text) AND ((storage.foldername(name))[1] = ${SUB_EMP}))`],
  ['Empresa ve seus documentos', '{authenticated}', 'SELECT',
    `((bucket_id = 'documentos'::text) AND ((storage.foldername(name))[1] = ${SUB_EMP}))`,
    null],
];
const dropPolicies = POLICIES_E1B
  .map(([nome]) => `DROP POLICY IF EXISTS "${nome}" ON storage.objects;`).join('\n');

function ddlPolicy([nome, roles, cmd, qual, check]) {
  const role = roles.replace(/[{}]/g, '');
  const partes = [`CREATE POLICY "${nome}" ON storage.objects`,
    `FOR ${cmd} TO ${role}`];
  if (qual) partes.push(`USING ${qual}`);
  if (check) partes.push(`WITH CHECK ${check}`);
  return partes.join(' ');
}

if (!CONN) {
  test('migration 156 storage documentos PG (pulado: sem DATABASE_URL)', { skip: true }, () => {});
} else if (/supabase\.co|pooler\.supabase/.test(CONN)) {
  test('migration 156 storage documentos PG (recusado: DATABASE_URL de Supabase)', { skip: true }, () => {});
} else {
  registrar();
}

function registrar() {
  const pool = new pg.Pool({ connectionString: CONN, max: 2 });
  let criouUsuarios = false;
  let criouObjects = false;
  let usuariosRlsAntes = false;

  before(async () => {
    await pool.query(`
      CREATE SCHEMA IF NOT EXISTS auth;
      CREATE SCHEMA IF NOT EXISTS storage;
      DO $$ BEGIN CREATE ROLE anon NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
      DO $$ BEGIN CREATE ROLE authenticated NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
      DO $$ BEGIN CREATE ROLE service_role NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
      CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE
        AS $$ SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
      CREATE OR REPLACE FUNCTION storage.foldername(name text) RETURNS text[]
        LANGUAGE sql IMMUTABLE
        AS $$ SELECT ARRAY[split_part(name, '/', 1)] $$;
      GRANT USAGE ON SCHEMA public, auth, storage TO anon, authenticated, service_role;
      GRANT EXECUTE ON FUNCTION auth.uid(), storage.foldername(text)
        TO anon, authenticated, service_role;
    `);
    const u = await pool.query(`SELECT to_regclass('public.usuarios') AS t`);
    criouUsuarios = !u.rows[0].t;
    await pool.query(`CREATE TABLE IF NOT EXISTS public.usuarios (
      id uuid PRIMARY KEY, empresa_id uuid, tipo text,
      is_super_admin boolean NOT NULL DEFAULT false)`);
    const o = await pool.query(`SELECT to_regclass('storage.objects') AS t`);
    criouObjects = !o.rows[0].t;
    await pool.query(`CREATE TABLE IF NOT EXISTS storage.objects (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      bucket_id text NOT NULL, name text NOT NULL)`);
    await pool.query(dropPolicies);
    await pool.query('DROP POLICY IF EXISTS usuarios156_self_select ON public.usuarios');
    await pool.query('DROP POLICY IF EXISTS objetos156_outro_bucket ON storage.objects');
    await pool.query(`DELETE FROM storage.objects
      WHERE bucket_id IN ('documentos', 'comprovantes156')`);
    await pool.query('DELETE FROM public.usuarios WHERE id = ANY($1::uuid[])',
      [USUARIOS.map((x) => x[0])]);
    for (const [id, emp, tipo] of USUARIOS) {
      await pool.query(
        'INSERT INTO public.usuarios (id, empresa_id, tipo) VALUES ($1,$2,$3)',
        [id, emp, tipo]);
    }
    const rls = await pool.query(
      `SELECT relrowsecurity FROM pg_class WHERE oid='public.usuarios'::regclass`);
    usuariosRlsAntes = rls.rows[0].relrowsecurity;
    await pool.query(`
      ALTER TABLE public.usuarios ENABLE ROW LEVEL SECURITY;
      GRANT SELECT ON public.usuarios TO authenticated;
      CREATE POLICY usuarios156_self_select ON public.usuarios
        FOR SELECT TO authenticated USING (id = auth.uid());
      ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
      GRANT SELECT, INSERT ON storage.objects TO authenticated;
    `);
    for (const p of POLICIES_E1B) await pool.query(ddlPolicy(p));
    await pool.query(`INSERT INTO storage.objects (bucket_id, name) VALUES
      ('documentos', '${EMP_A}/contrato-a.pdf'),
      ('documentos', '${EMP_B}/contrato-b.pdf'),
      ('comprovantes156', '${EMP_A}/foto.jpg')`);
  });

  after(async () => {
    await pool.query(dropPolicies).catch(() => {});
    await pool.query('DROP POLICY IF EXISTS objetos156_outro_bucket ON storage.objects').catch(() => {});
    await pool.query('DROP POLICY IF EXISTS usuarios156_self_select ON public.usuarios').catch(() => {});
    await pool.query(`DELETE FROM storage.objects
      WHERE bucket_id IN ('documentos', 'comprovantes156')`).catch(() => {});
    await pool.query('DELETE FROM public.usuarios WHERE id = ANY($1::uuid[])',
      [USUARIOS.map((x) => x[0])]).catch(() => {});
    if (!usuariosRlsAntes && !criouUsuarios) {
      await pool.query('ALTER TABLE public.usuarios DISABLE ROW LEVEL SECURITY').catch(() => {});
    }
    if (criouObjects) await pool.query('DROP TABLE IF EXISTS storage.objects').catch(() => {});
    if (criouUsuarios) await pool.query('DROP TABLE IF EXISTS public.usuarios').catch(() => {});
    await pool.end();
  });

  async function comoUsuario(uid, fn) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('request.jwt.claim.sub', $1, true)`, [uid ?? '']);
      await client.query('SET LOCAL ROLE authenticated');
      const r = await fn(client);
      await client.query('COMMIT');
      return r;
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  }

  async function documentosVisiveis(uid) {
    return comoUsuario(uid, async (client) => {
      const { rows } = await client.query(
        `SELECT name FROM storage.objects WHERE bucket_id='documentos' ORDER BY name`);
      return rows.map((r) => r.name);
    });
  }

  async function aplicarMigration() {
    const client = await pool.connect();
    try {
      await client.query(migration);
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  }

  test('156 antes: conjunto literal E1b (4 policies) em pg_policies', async () => {
    const { rows } = await pool.query(`
      SELECT policyname, permissive, roles, cmd, qual, with_check
        FROM pg_policies WHERE schemaname='storage' AND tablename='objects'
         AND policyname = ANY($1::text[]) ORDER BY policyname`,
      [POLICIES_E1B.map((p) => p[0])]);
    assert.equal(rows.length, 4);
    const esperado = [...POLICIES_E1B].sort((a, b) => a[0].localeCompare(b[0]));
    rows.forEach((r, i) => {
      const [nome, roles, cmd, qual, check] = esperado[i];
      assert.equal(r.policyname, nome);
      assert.equal(r.permissive, 'PERMISSIVE');
      assert.equal(String(r.roles), roles, nome);
      assert.equal(r.cmd, cmd, nome);
      assert.equal(r.qual, qual, `${nome} qual`);
      assert.equal(r.with_check, check, `${nome} with_check`);
    });
  });

  test('156 antes: interno de A lê documentos de B (cross-tenant); upload preso à pasta', async () => {
    assert.deepEqual(await documentosVisiveis(U_INTERNO_A),
      [`${EMP_A}/contrato-a.pdf`, `${EMP_B}/contrato-b.pdf`],
      'tipo=admin lê todas as empresas');
    assert.deepEqual(await documentosVisiveis(U_ADMIN_B),
      [`${EMP_A}/contrato-a.pdf`, `${EMP_B}/contrato-b.pdf`]);
    assert.deepEqual(await documentosVisiveis(U_SUPER),
      [`${EMP_A}/contrato-a.pdf`, `${EMP_B}/contrato-b.pdf`]);
    assert.deepEqual(await documentosVisiveis(U_MOTORISTA_A),
      [`${EMP_A}/contrato-a.pdf`], 'motorista só a própria pasta');
    assert.deepEqual(await documentosVisiveis(U_OPERADOR_A),
      [`${EMP_A}/contrato-a.pdf`], 'tipo não-admin só a própria pasta');

    // Upload: própria pasta passa, pasta de B é recusada até p/ interno A.
    await comoUsuario(U_MOTORISTA_A, (client) => client.query(
      `INSERT INTO storage.objects (bucket_id, name) VALUES ('documentos', $1)`,
      [`${EMP_A}/novo-a.pdf`]));
    await assert.rejects(
      comoUsuario(U_INTERNO_A, (client) => client.query(
        `INSERT INTO storage.objects (bucket_id, name) VALUES ('documentos', $1)`,
        [`${EMP_B}/invasao.pdf`])),
      /row-level security/);
    await pool.query(
      `DELETE FROM storage.objects WHERE name = $1`, [`${EMP_A}/novo-a.pdf`]);
  });

  test('156 aplica: remove só a alvo, 3 restantes literais, idempotente, outro bucket intacto', async () => {
    // Policy restrita a outro bucket não bloqueia nem é tocada.
    await pool.query(`CREATE POLICY objetos156_outro_bucket ON storage.objects
      FOR SELECT TO authenticated USING ((bucket_id = 'comprovantes156'::text))`);
    await aplicarMigration();
    await aplicarMigration();
    const { rows } = await pool.query(`
      SELECT policyname, roles, cmd, qual, with_check FROM pg_policies
       WHERE schemaname='storage' AND tablename='objects'
         AND policyname = ANY($1::text[]) ORDER BY policyname`,
      [[...POLICIES_E1B.map((p) => p[0]), 'objetos156_outro_bucket']]);
    assert.deepEqual(rows.map((r) => r.policyname), [
      'Backend service upload', 'Empresa faz upload',
      'Empresa ve seus documentos', 'objetos156_outro_bucket']);
    const esperado = POLICIES_E1B.slice(1).sort((a, b) => a[0].localeCompare(b[0]));
    rows.slice(0, 3).forEach((r, i) => {
      assert.equal(r.qual, esperado[i][3], `${r.policyname} qual inalterado`);
      assert.equal(r.with_check, esperado[i][4], `${r.policyname} with_check inalterado`);
    });
  });

  test('156 depois: cada empresa só a própria pasta; super não lê direto; upload legítimo ok', async () => {
    assert.deepEqual(await documentosVisiveis(U_INTERNO_A), [`${EMP_A}/contrato-a.pdf`]);
    assert.deepEqual(await documentosVisiveis(U_ADMIN_B), [`${EMP_B}/contrato-b.pdf`]);
    assert.deepEqual(await documentosVisiveis(U_MOTORISTA_A), [`${EMP_A}/contrato-a.pdf`]);
    assert.deepEqual(await documentosVisiveis(U_SUPER), [],
      'superadmin sem empresa não lê direto (backend usa service_role)');
    await comoUsuario(U_INTERNO_A, (client) => client.query(
      `INSERT INTO storage.objects (bucket_id, name) VALUES ('documentos', $1)`,
      [`${EMP_A}/depois-a.pdf`]));
    await pool.query(
      `DELETE FROM storage.objects WHERE name = $1`, [`${EMP_A}/depois-a.pdf`]);
    await pool.query('DROP POLICY objetos156_outro_bucket ON storage.objects');
  });

  test('156 guarda: divergente, inesperada, irrestrita ou sem restante abortam sem remover', async () => {
    // Alvo divergente (sem ramo de empresa): aborta e permanece.
    await pool.query(`CREATE POLICY "Admin ve documentos da empresa"
      ON storage.objects FOR SELECT TO authenticated
      USING ((bucket_id = 'documentos'::text))`);
    await assert.rejects(aplicarMigration(), /156 abortada: policies divergentes/);
    await pool.query('DROP POLICY "Admin ve documentos da empresa" ON storage.objects');

    // Inesperada do bucket: aborta.
    await pool.query(`CREATE POLICY documentos156_inesperada ON storage.objects
      FOR SELECT TO authenticated USING ((bucket_id = 'documentos'::text))`);
    await assert.rejects(aplicarMigration(), /156 abortada: policies inesperadas/);
    await pool.query('DROP POLICY documentos156_inesperada ON storage.objects');

    // Irrestrita (sem bucket_id) p/ authenticated: aborta.
    await pool.query(`CREATE POLICY objetos156_irrestrita ON storage.objects
      FOR SELECT TO authenticated USING (true)`);
    await assert.rejects(aplicarMigration(), /156 abortada: policies permissivas sem restrição/);
    await pool.query('DROP POLICY objetos156_irrestrita ON storage.objects');

    // Sem uma das restantes e com a alvo exata de volta: aborta sem remover.
    await pool.query(ddlPolicy(POLICIES_E1B[0]));
    await pool.query('DROP POLICY "Empresa ve seus documentos" ON storage.objects');
    await assert.rejects(aplicarMigration(), /156 abortada: policies divergentes/);
    const { rows } = await pool.query(
      `SELECT count(*)::int AS c FROM pg_policies
        WHERE schemaname='storage' AND tablename='objects'
          AND policyname='Admin ve documentos da empresa'`);
    assert.equal(rows[0].c, 1, 'sem restante, a alvo não é removida');
    await pool.query(ddlPolicy(POLICIES_E1B[3]));
    await aplicarMigration();
    assert.deepEqual(await documentosVisiveis(U_INTERNO_A), [`${EMP_A}/contrato-a.pdf`]);
  });

  test('156 ambiente sem storage.objects: no-op sem criar nada', async () => {
    await pool.query('ALTER TABLE storage.objects RENAME TO objects156_tmp');
    try {
      await aplicarMigration();
      const { rows } = await pool.query(`SELECT to_regclass('storage.objects') AS t`);
      assert.equal(rows[0].t, null);
    } finally {
      await pool.query('ALTER TABLE storage.objects156_tmp RENAME TO objects');
    }
    assert.deepEqual(await documentosVisiveis(U_INTERNO_A), [`${EMP_A}/contrato-a.pdf`]);
  });
}
