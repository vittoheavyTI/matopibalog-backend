// Testes REAIS (PostgreSQL isolado) da migration 152 — helpers legados
// public.empresa_id() / public.is_super_admin() (NÃO aplicada em produção).
//
// O que prova:
//  1. migration cria as funções ausentes a partir da reconstrução versionada
//     (SECURITY DEFINER, search_path fixo, anon/PUBLIC sem EXECUTE,
//     authenticated/service_role com EXECUTE — contrato da 083);
//  2. equivalência com os canônicos rls_empresa_id()/rls_is_super_admin()
//     (migration 015) para admin A, usuário B, super, sem empresa, uid
//     inexistente e uid NULL;
//  3. regressão das 5 policies de configuracoes reconstruídas do uso vivo
//     confirmado (4 com empresa_id(): SELECT/INSERT/UPDATE/DELETE tenant;
//     1 com is_super_admin(): acesso total do super) — A não vê/edita B,
//     super vê tudo, anon sem EXECUTE nos helpers;
//  4. idempotência e PRESERVAÇÃO: corpo legado divergente pré-existente
//     não é substituído pela migration (só search_path/grants).
//
// Ressalva: as 5 policies e os corpos são reconstrução do uso confirmado
// (4× empresa_id + 1× is_super_admin em configuracoes), não leitura das
// expressões vivas — pré-voo da migration confere antes de aplicar.
// Fixtures sintéticas; pula sem DATABASE_URL; recusa host Supabase.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import pg from 'pg';

const CONN = process.env.DATABASE_URL;
const migration = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), '..', 'migrations',
    '152_helpers_legados_empresa_id_is_super_admin.sql'), 'utf8');

const EMP_A = 'aaaaaaaa-0000-0000-0000-000000000001';
const EMP_B = 'bbbbbbbb-0000-0000-0000-000000000002';
const U_ADMIN_A = '11111111-0000-0000-0000-000000000001';
const U_USER_B = '22222222-0000-0000-0000-000000000002';
const U_SUPER = '33333333-0000-0000-0000-000000000003';
const U_SEM_EMPRESA = '44444444-0000-0000-0000-000000000004';
const U_INEXISTENTE = '99999999-0000-0000-0000-000000000009';

if (!CONN) {
  test('migration 152 helpers PG (pulado: sem DATABASE_URL)', { skip: true }, () => {});
} else if (/supabase\.co|pooler\.supabase/.test(CONN)) {
  test('migration 152 helpers PG (recusado: DATABASE_URL de Supabase)', { skip: true }, () => {});
} else {
  registrar();
}

function registrar() {
  const pool = new pg.Pool({ connectionString: CONN, max: 2 });
  let criouUsuarios = false;
  let criouConfiguracoes = false;
  let usuariosRlsAntes = false;

  before(async () => {
    await pool.query(`
      CREATE SCHEMA IF NOT EXISTS auth;
      DO $$ BEGIN CREATE ROLE anon NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
      DO $$ BEGIN CREATE ROLE authenticated NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
      DO $$ BEGIN CREATE ROLE service_role NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
      CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE
        AS $$ SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
      GRANT USAGE ON SCHEMA public, auth TO anon, authenticated, service_role;
      GRANT EXECUTE ON FUNCTION auth.uid() TO anon, authenticated, service_role;
    `);
    const u = await pool.query(`SELECT to_regclass('public.usuarios') AS t`);
    criouUsuarios = !u.rows[0].t;
    await pool.query(`CREATE TABLE IF NOT EXISTS public.usuarios (
      id uuid PRIMARY KEY, empresa_id uuid, tipo text,
      is_super_admin boolean NOT NULL DEFAULT false)`);
    const c = await pool.query(`SELECT to_regclass('public.configuracoes') AS t`);
    criouConfiguracoes = !c.rows[0].t;
    await pool.query(`CREATE TABLE IF NOT EXISTS public.configuracoes (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      empresa_id uuid, dados jsonb NOT NULL DEFAULT '{}'::jsonb)`);
    await pool.query(
      `ALTER TABLE public.configuracoes
         ADD COLUMN IF NOT EXISTS empresa_id uuid,
         ADD COLUMN IF NOT EXISTS dados jsonb NOT NULL DEFAULT '{}'::jsonb`);
    // Estado inicial limpo p/ este teste (funções/policies dos helpers).
    await pool.query(`
      DROP POLICY IF EXISTS cfg152_select_tenant ON public.configuracoes;
      DROP POLICY IF EXISTS cfg152_insert_tenant ON public.configuracoes;
      DROP POLICY IF EXISTS cfg152_update_tenant ON public.configuracoes;
      DROP POLICY IF EXISTS cfg152_delete_tenant ON public.configuracoes;
      DROP POLICY IF EXISTS cfg152_super_total ON public.configuracoes;
      DROP FUNCTION IF EXISTS public.empresa_id();
      DROP FUNCTION IF EXISTS public.is_super_admin();
    `);
    await pool.query(
      `DELETE FROM public.configuracoes WHERE empresa_id IN ($1,$2)`,
      [EMP_A, EMP_B]);
    await pool.query(
      `DELETE FROM public.usuarios WHERE id IN ($1,$2,$3,$4)`,
      [U_ADMIN_A, U_USER_B, U_SUPER, U_SEM_EMPRESA]);
    await pool.query(
      `INSERT INTO public.usuarios (id, empresa_id, tipo, is_super_admin) VALUES
         ($1,$5,'admin',false), ($2,$6,'operador',false),
         ($3,NULL,'admin',true), ($4,NULL,'operador',false)`,
      [U_ADMIN_A, U_USER_B, U_SUPER, U_SEM_EMPRESA, EMP_A, EMP_B]);
    // Canônicos rls_* verbatim da migration 015 (equivalência).
    await pool.query(`
      CREATE OR REPLACE FUNCTION public.rls_empresa_id() RETURNS uuid
        LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
        AS $$ SELECT empresa_id FROM usuarios WHERE id = auth.uid() $$;
      CREATE OR REPLACE FUNCTION public.rls_is_super_admin() RETURNS boolean
        LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
        AS $$ SELECT COALESCE((SELECT is_super_admin FROM usuarios WHERE id = auth.uid()), false) $$;
    `);
    const rls = await pool.query(
      `SELECT relrowsecurity FROM pg_class WHERE oid='public.usuarios'::regclass`);
    usuariosRlsAntes = rls.rows[0].relrowsecurity;
    await pool.query('ALTER TABLE public.usuarios ENABLE ROW LEVEL SECURITY');
  });

  after(async () => {
    await pool.query(`
      DROP POLICY IF EXISTS cfg152_select_tenant ON public.configuracoes;
      DROP POLICY IF EXISTS cfg152_insert_tenant ON public.configuracoes;
      DROP POLICY IF EXISTS cfg152_update_tenant ON public.configuracoes;
      DROP POLICY IF EXISTS cfg152_delete_tenant ON public.configuracoes;
      DROP POLICY IF EXISTS cfg152_super_total ON public.configuracoes;
      DROP FUNCTION IF EXISTS public.empresa_id();
      DROP FUNCTION IF EXISTS public.is_super_admin();
    `).catch(() => {});
    await pool.query(
      `REVOKE SELECT, INSERT, UPDATE, DELETE ON public.configuracoes
         FROM authenticated`).catch(() => {});
    await pool.query(
      `DELETE FROM public.configuracoes WHERE empresa_id IN ($1,$2)`,
      [EMP_A, EMP_B]).catch(() => {});
    await pool.query(
      `DELETE FROM public.usuarios WHERE id IN ($1,$2,$3,$4)`,
      [U_ADMIN_A, U_USER_B, U_SUPER, U_SEM_EMPRESA]).catch(() => {});
    if (!usuariosRlsAntes && !criouUsuarios) {
      await pool.query('ALTER TABLE public.usuarios DISABLE ROW LEVEL SECURITY')
        .catch(() => {});
    }
    if (criouConfiguracoes) {
      await pool.query('DROP TABLE IF EXISTS public.configuracoes').catch(() => {});
    }
    if (criouUsuarios) {
      await pool.query('DROP TABLE IF EXISTS public.usuarios').catch(() => {});
    }
    await pool.end();
  });

  async function comoUsuario(uid, fn) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('request.jwt.claim.sub', $1, true)`,
        [uid ?? '']);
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

  test('152 cria helpers ausentes com contrato 083 (definer/search_path/grants)', async () => {
    await pool.query(migration);
    const { rows } = await pool.query(`
      SELECT proname, prosecdef, proconfig,
        has_function_privilege('anon', oid, 'execute') AS anon,
        has_function_privilege('authenticated', oid, 'execute') AS authenticated,
        has_function_privilege('service_role', oid, 'execute') AS service_role
      FROM pg_proc
      WHERE pronamespace = 'public'::regnamespace
        AND proname IN ('empresa_id','is_super_admin') ORDER BY proname`);
    assert.equal(rows.length, 2);
    for (const r of rows) {
      assert.equal(r.prosecdef, true, `${r.proname} SECURITY DEFINER`);
      assert.match((r.proconfig ?? []).join(','), /search_path=public, pg_catalog/);
      assert.equal(r.anon, false, `${r.proname}: anon sem EXECUTE`);
      assert.equal(r.authenticated, true, `${r.proname}: authenticated com EXECUTE (não revogar)`);
      assert.equal(r.service_role, true, `${r.proname}: service_role com EXECUTE`);
    }
    await pool.query(migration); // idempotente
  });

  test('152 equivalência empresa_id/is_super_admin × rls_* (6 cenários)', async () => {
    const casos = [
      [U_ADMIN_A, EMP_A, false],
      [U_USER_B, EMP_B, false],
      [U_SUPER, null, true],
      [U_SEM_EMPRESA, null, false],
      [U_INEXISTENTE, null, false],
      [null, null, false],
    ];
    for (const [uid, emp, sup] of casos) {
      const r = await comoUsuario(uid, async (client) => {
        const { rows } = await client.query(`
          SELECT public.empresa_id() AS emp, public.rls_empresa_id() AS rls_emp,
                 public.is_super_admin() AS sup, public.rls_is_super_admin() AS rls_sup`);
        return rows[0];
      });
      assert.equal(r.emp, emp, `empresa_id uid=${uid}`);
      assert.equal(r.emp, r.rls_emp, `equivalência empresa uid=${uid}`);
      assert.equal(r.sup, sup, `is_super_admin uid=${uid}`);
      assert.equal(r.sup, r.rls_sup, `equivalência super uid=${uid}`);
    }
  });

  test('152 regressão: 5 policies de configuracoes (4 tenant + 1 super)', async () => {
    await pool.query(`
      ALTER TABLE public.configuracoes ENABLE ROW LEVEL SECURITY;
      GRANT SELECT, INSERT, UPDATE, DELETE ON public.configuracoes TO authenticated;
      CREATE POLICY cfg152_select_tenant ON public.configuracoes
        FOR SELECT TO authenticated USING (empresa_id = public.empresa_id());
      CREATE POLICY cfg152_insert_tenant ON public.configuracoes
        FOR INSERT TO authenticated WITH CHECK (empresa_id = public.empresa_id());
      CREATE POLICY cfg152_update_tenant ON public.configuracoes
        FOR UPDATE TO authenticated
        USING (empresa_id = public.empresa_id())
        WITH CHECK (empresa_id = public.empresa_id());
      CREATE POLICY cfg152_delete_tenant ON public.configuracoes
        FOR DELETE TO authenticated USING (empresa_id = public.empresa_id());
      CREATE POLICY cfg152_super_total ON public.configuracoes
        FOR ALL TO authenticated
        USING (public.is_super_admin()) WITH CHECK (public.is_super_admin());
      INSERT INTO public.configuracoes (empresa_id, dados) VALUES
        ('${EMP_A}', '{"dono":"A"}'::jsonb), ('${EMP_B}', '{"dono":"B"}'::jsonb);
    `);
    // A vê só A; B vê só B; super vê as duas; sem empresa não vê nada.
    for (const [uid, esperado] of [
      [U_ADMIN_A, ['A']], [U_USER_B, ['B']],
      [U_SUPER, ['A', 'B']], [U_SEM_EMPRESA, []],
    ]) {
      const donos = await comoUsuario(uid, async (client) => {
        const { rows } = await client.query(
          `SELECT dados->>'dono' AS dono FROM public.configuracoes
            WHERE empresa_id IN ($1,$2) ORDER BY 1`, [EMP_A, EMP_B]);
        return rows.map((r) => r.dono);
      });
      assert.deepEqual(donos, esperado, `SELECT uid=${uid}`);
    }
    // A não insere p/ B (WITH CHECK), insere p/ A; não atualiza/apaga B.
    await assert.rejects(
      comoUsuario(U_ADMIN_A, (client) => client.query(
        `INSERT INTO public.configuracoes (empresa_id, dados)
         VALUES ($1, '{"dono":"invasao"}'::jsonb)`, [EMP_B])),
      /row-level security/);
    const updB = await comoUsuario(U_ADMIN_A, async (client) => {
      const r = await client.query(
        `UPDATE public.configuracoes SET dados = '{"dono":"hack"}'::jsonb
          WHERE empresa_id = $1`, [EMP_B]);
      const d = await client.query(
        `DELETE FROM public.configuracoes WHERE empresa_id = $1`, [EMP_B]);
      return [r.rowCount, d.rowCount];
    });
    assert.deepEqual(updB, [0, 0], 'A não atualiza/apaga configuração de B');
    // anon não executa os helpers (sem oráculo público).
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL ROLE anon');
      await assert.rejects(client.query('SELECT public.empresa_id()'),
        /permission denied/);
      await client.query('ROLLBACK');
    } finally {
      client.release();
    }
  });

  test('152 preserva corpo legado divergente pré-existente (não substitui)', async () => {
    await pool.query(`
      DROP POLICY IF EXISTS cfg152_select_tenant ON public.configuracoes;
      DROP POLICY IF EXISTS cfg152_insert_tenant ON public.configuracoes;
      DROP POLICY IF EXISTS cfg152_update_tenant ON public.configuracoes;
      DROP POLICY IF EXISTS cfg152_delete_tenant ON public.configuracoes;
      DROP POLICY IF EXISTS cfg152_super_total ON public.configuracoes;
      DROP FUNCTION public.empresa_id();
      CREATE FUNCTION public.empresa_id() RETURNS uuid
        LANGUAGE sql STABLE SECURITY DEFINER
        AS $$ SELECT '${EMP_B}'::uuid $$;
    `);
    await pool.query(migration);
    const { rows } = await pool.query('SELECT public.empresa_id() AS emp');
    assert.equal(rows[0].emp, EMP_B,
      'corpo legado sentinela preservado (migration não sobrescreve)');
    const g = await pool.query(
      `SELECT has_function_privilege('authenticated',
                'public.empresa_id()', 'execute') AS authenticated,
              has_function_privilege('anon',
                'public.empresa_id()', 'execute') AS anon`);
    assert.deepEqual([g.rows[0].authenticated, g.rows[0].anon], [true, false]);
  });
}
