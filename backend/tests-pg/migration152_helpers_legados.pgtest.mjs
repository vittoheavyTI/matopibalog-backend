// Testes REAIS (PostgreSQL isolado) da migration 152 — helpers legados
// public.empresa_id() / public.is_super_admin() (NÃO aplicada em produção).
//
// Fonte viva: E2/E2b/E2c da leitura de 2026-12-27 (PostgreSQL 17.6).
//   * is_super_admin() viva: EXISTS(tipo='admin' AND empresa_id IS NULL)
//     — NÃO a coluna usuarios.is_super_admin (critério de
//     rls_is_super_admin()). Os dois divergem nos dois sentidos; este
//     teste prova a divergência em vez de equivalência.
//   * empresa_id() viva ≡ rls_empresa_id() em comportamento.
//   * configuracoes: 6 policies vivas (E2c) reproduzidas literalmente,
//     incluindo "Admin pode tudo em configuracoes" (tipo='admin', sem
//     helper) — qualquer admin, mesmo com empresa, alcança todas as
//     linhas por essa policy; é o comportamento vivo, registrado aqui,
//     não corrigido nesta frente.
//
// O que prova:
//  1. criação ausente com atributos campo a campo × E2 (retorno, linguagem,
//     STABLE, SECURITY DEFINER, search_path, strict/paralelismo, corpo
//     normalizado CRLF→LF, EXECUTE anon=false/authenticated+service=true);
//  2. critério vivo positivo/negativo (admin sem empresa=true mesmo com
//     coluna false; admin com empresa=false mesmo com coluna true;
//     não-admin sem empresa=false mesmo com coluna true; tipo NULL,
//     inexistente e uid NULL=false) e divergência × rls_is_super_admin();
//  3. compatibilidade com as 6 policies literais de configuracoes;
//  4. idempotência, aborto por retorno/corpo divergente (existente só é
//     preservada se conferir com o E2, CRLF normalizado; nunca substitui).
//
// Fixtures sintéticas; pula sem DATABASE_URL; recusa host Supabase.
// usuarios ganha policy de leitura da própria linha no fixture: a policy
// viva "Admin pode tudo" lê usuarios como authenticated (subquery), o
// que pressupõe leitura própria em produção; os helpers SECURITY
// DEFINER não dependem dela.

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
// [uid, empresa_id, tipo, coluna is_super_admin]
const USUARIOS = [
  ['11111111-0000-0000-0000-000000000001', EMP_A, 'admin', false],    // admin c/ empresa
  ['22222222-0000-0000-0000-000000000002', EMP_B, 'operador', false], // operador B
  ['33333333-0000-0000-0000-000000000003', null, 'admin', false],     // super vivo, coluna false
  ['44444444-0000-0000-0000-000000000004', null, 'operador', true],   // coluna true, não-admin
  ['55555555-0000-0000-0000-000000000005', EMP_A, 'admin', true],     // admin c/ empresa, coluna true
  ['66666666-0000-0000-0000-000000000006', null, null, false],        // tipo NULL sem empresa
  ['77777777-0000-0000-0000-000000000007', null, 'admin', true],      // super pelos dois critérios
];
const [U_ADMIN_A, U_USER_B, U_SUPER, U_SEM_EMPRESA, U_ADMIN_COL, U_TIPO_NULL, U_SUPER_COL] =
  USUARIOS.map((u) => u[0]);
const U_INEXISTENTE = '99999999-0000-0000-0000-000000000009';
const POLICIES_CFG = [
  'Admin pode tudo em configuracoes', 'super_admin_tudo_configuracoes',
  'usuario_empresa_delete_configuracoes', 'usuario_empresa_insert_configuracoes',
  'usuario_empresa_select_configuracoes', 'usuario_empresa_update_configuracoes',
];
const dropPolicies = POLICIES_CFG
  .map((p) => `DROP POLICY IF EXISTS "${p}" ON public.configuracoes;`).join('\n');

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
    await pool.query(`${dropPolicies}
      DROP POLICY IF EXISTS usuarios152_self_select ON public.usuarios;
      DROP FUNCTION IF EXISTS public.empresa_id();
      DROP FUNCTION IF EXISTS public.is_super_admin();`);
    await pool.query(
      `DELETE FROM public.configuracoes WHERE empresa_id IN ($1,$2)`,
      [EMP_A, EMP_B]);
    await pool.query(
      `DELETE FROM public.usuarios WHERE id = ANY($1::uuid[])`,
      [USUARIOS.map((x) => x[0])]);
    for (const [id, emp, tipo, col] of USUARIOS) {
      await pool.query(
        `INSERT INTO public.usuarios (id, empresa_id, tipo, is_super_admin)
         VALUES ($1,$2,$3,$4)`, [id, emp, tipo, col]);
    }
    // Canônicos rls_* com os corpos vivos do E2 (divergência/comparação).
    await pool.query(`
      CREATE OR REPLACE FUNCTION public.rls_empresa_id() RETURNS uuid
        LANGUAGE sql STABLE SECURITY DEFINER
        SET search_path TO 'public', 'pg_catalog'
        AS $$ SELECT empresa_id FROM usuarios WHERE id = auth.uid(); $$;
      CREATE OR REPLACE FUNCTION public.rls_is_super_admin() RETURNS boolean
        LANGUAGE sql STABLE SECURITY DEFINER
        SET search_path TO 'public', 'pg_catalog'
        AS $$ SELECT COALESCE(
          (SELECT is_super_admin FROM usuarios WHERE id = auth.uid()),
          false); $$;
      CREATE OR REPLACE FUNCTION public.rls_is_company_admin() RETURNS boolean
        LANGUAGE sql STABLE SECURITY DEFINER
        SET search_path TO 'public', 'pg_catalog'
        AS $$ SELECT COALESCE(
          (SELECT tipo = 'admin' FROM usuarios WHERE id = auth.uid()),
          false); $$;
    `);
    const rls = await pool.query(
      `SELECT relrowsecurity FROM pg_class WHERE oid='public.usuarios'::regclass`);
    usuariosRlsAntes = rls.rows[0].relrowsecurity;
    await pool.query(`
      ALTER TABLE public.usuarios ENABLE ROW LEVEL SECURITY;
      GRANT SELECT ON public.usuarios TO authenticated;
      CREATE POLICY usuarios152_self_select ON public.usuarios
        FOR SELECT TO authenticated USING (id = auth.uid());`);
  });

  after(async () => {
    await pool.query(`${dropPolicies}
      DROP POLICY IF EXISTS usuarios152_self_select ON public.usuarios;
      DROP FUNCTION IF EXISTS public.empresa_id();
      DROP FUNCTION IF EXISTS public.is_super_admin();`).catch(() => {});
    await pool.query(
      `REVOKE SELECT, INSERT, UPDATE, DELETE ON public.configuracoes
         FROM authenticated`).catch(() => {});
    await pool.query(
      `DELETE FROM public.configuracoes WHERE empresa_id IN ($1,$2)`,
      [EMP_A, EMP_B]).catch(() => {});
    await pool.query(
      `DELETE FROM public.usuarios WHERE id = ANY($1::uuid[])`,
      [USUARIOS.map((x) => x[0])]).catch(() => {});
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

  test('152 cria helpers ausentes: atributos campo a campo × E2 vivo', async () => {
    await pool.query(migration);
    const { rows } = await pool.query(`
      SELECT p.proname,
        pg_get_function_identity_arguments(p.oid) AS args,
        format_type(p.prorettype, NULL) AS retorno,
        p.proretset, l.lanname AS linguagem,
        pg_get_userbyid(p.proowner) AS owner, current_user AS runner,
        p.prosecdef, p.provolatile, p.proisstrict, p.proparallel,
        p.proconfig, p.prosrc,
        p.proacl IS NULL AS acl_implicita_public,
        has_function_privilege('anon', p.oid, 'execute') AS anon,
        has_function_privilege('authenticated', p.oid, 'execute') AS authenticated,
        has_function_privilege('service_role', p.oid, 'execute') AS service_role
      FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang
      WHERE p.pronamespace = 'public'::regnamespace
        AND p.proname IN ('empresa_id','is_super_admin') ORDER BY p.proname`);
    assert.equal(rows.length, 2);
    // Corpos vivos do E2, normalizados CRLF→LF (única diferença de bytes).
    const corpoEsperado = {
      empresa_id: '\n  SELECT empresa_id FROM public.usuarios WHERE id = auth.uid();\n',
      is_super_admin: "\n  SELECT EXISTS (\n    SELECT 1 FROM public.usuarios\n    WHERE id = auth.uid() AND tipo = 'admin' AND empresa_id IS NULL\n  );\n",
    };
    const retornoEsperado = { empresa_id: 'uuid', is_super_admin: 'boolean' };
    for (const r of rows) {
      assert.equal(r.args, '', `${r.proname} sem argumentos`);
      assert.equal(r.retorno, retornoEsperado[r.proname]);
      assert.equal(r.proretset, false);
      assert.equal(r.linguagem, 'sql');
      // Em produção o owner vivo é postgres; no isolado, quem roda a
      // migration (a 152 não força owner).
      assert.equal(r.owner, r.runner);
      assert.equal(r.prosecdef, true, `${r.proname} SECURITY DEFINER`);
      assert.equal(r.provolatile, 's', `${r.proname} STABLE`);
      assert.equal(r.proisstrict, false);
      assert.equal(r.proparallel, 'u');
      assert.deepEqual(r.proconfig, ['search_path=public, pg_catalog']);
      assert.equal(r.prosrc.replace(/\r\n/g, '\n'), corpoEsperado[r.proname],
        `${r.proname} corpo × E2 (normalizado)`);
      assert.equal(r.acl_implicita_public, false);
      assert.equal(r.anon, false, `${r.proname}: anon sem EXECUTE`);
      assert.equal(r.authenticated, true, `${r.proname}: authenticated com EXECUTE (não revogar)`);
      assert.equal(r.service_role, true, `${r.proname}: service_role com EXECUTE`);
    }
    await pool.query(migration); // idempotente
  });

  test('152 critério vivo × coluna: positivos, negativos e divergência rls_*', async () => {
    // [uid, empresa_id(), is_super_admin() vivo, rls_is_super_admin() coluna]
    const casos = [
      [U_ADMIN_A, EMP_A, false, false],   // admin com empresa
      [U_USER_B, EMP_B, false, false],    // operador com empresa
      [U_SUPER, null, true, false],       // admin sem empresa, coluna false → vivo TRUE
      [U_SEM_EMPRESA, null, false, true], // não-admin sem empresa, coluna true → vivo FALSE
      [U_ADMIN_COL, EMP_A, false, true],  // admin com empresa, coluna true → vivo FALSE
      [U_TIPO_NULL, null, false, false],  // tipo NULL sem empresa
      [U_SUPER_COL, null, true, true],    // os dois critérios concordam
      [U_INEXISTENTE, null, false, false],
      [null, null, false, false],
    ];
    for (const [uid, emp, supVivo, supColuna] of casos) {
      const r = await comoUsuario(uid, async (client) => {
        const { rows } = await client.query(`
          SELECT public.empresa_id() AS emp, public.rls_empresa_id() AS rls_emp,
                 public.is_super_admin() AS sup, public.rls_is_super_admin() AS rls_sup`);
        return rows[0];
      });
      assert.equal(r.emp, emp, `empresa_id uid=${uid}`);
      assert.equal(r.emp, r.rls_emp, `empresa_id ≡ rls_empresa_id uid=${uid}`);
      assert.equal(r.sup, supVivo, `is_super_admin vivo uid=${uid}`);
      assert.equal(r.rls_sup, supColuna, `rls_is_super_admin (coluna) uid=${uid}`);
    }
  });

  test('152 compatibilidade: 6 policies literais de configuracoes (E2c)', async () => {
    await pool.query(`
      ALTER TABLE public.configuracoes ENABLE ROW LEVEL SECURITY;
      GRANT SELECT, INSERT, UPDATE, DELETE ON public.configuracoes TO authenticated;
      CREATE POLICY "Admin pode tudo em configuracoes" ON public.configuracoes
        FOR ALL TO authenticated
        USING ((( SELECT usuarios.tipo
   FROM usuarios
  WHERE (usuarios.id = auth.uid())) = 'admin'::text));
      CREATE POLICY super_admin_tudo_configuracoes ON public.configuracoes
        FOR ALL TO authenticated
        USING (is_super_admin()) WITH CHECK (is_super_admin());
      CREATE POLICY usuario_empresa_delete_configuracoes ON public.configuracoes
        FOR DELETE TO authenticated USING ((empresa_id = empresa_id()));
      CREATE POLICY usuario_empresa_insert_configuracoes ON public.configuracoes
        FOR INSERT TO authenticated WITH CHECK ((empresa_id = empresa_id()));
      CREATE POLICY usuario_empresa_select_configuracoes ON public.configuracoes
        FOR SELECT TO authenticated USING ((empresa_id = empresa_id()));
      CREATE POLICY usuario_empresa_update_configuracoes ON public.configuracoes
        FOR UPDATE TO authenticated
        USING ((empresa_id = empresa_id()))
        WITH CHECK ((empresa_id = empresa_id()));
      INSERT INTO public.configuracoes (empresa_id, dados) VALUES
        ('${EMP_A}', '{"dono":"A"}'::jsonb), ('${EMP_B}', '{"dono":"B"}'::jsonb);
    `);
    // Conjunto vivo conferido em pg_policies (nome/cmd/roles/expressões).
    const { rows: pols } = await pool.query(`
      SELECT policyname, permissive, roles, cmd, qual, with_check
      FROM pg_policies WHERE schemaname='public' AND tablename='configuracoes'
      ORDER BY policyname`);
    assert.deepEqual(pols.map((p) => [p.policyname, p.cmd]), [
      ['Admin pode tudo em configuracoes', 'ALL'],
      ['super_admin_tudo_configuracoes', 'ALL'],
      ['usuario_empresa_delete_configuracoes', 'DELETE'],
      ['usuario_empresa_insert_configuracoes', 'INSERT'],
      ['usuario_empresa_select_configuracoes', 'SELECT'],
      ['usuario_empresa_update_configuracoes', 'UPDATE'],
    ]);
    for (const p of pols) {
      assert.equal(p.permissive, 'PERMISSIVE');
      assert.equal(String(p.roles), '{authenticated}');
    }
    const porNome = Object.fromEntries(pols.map((p) => [p.policyname, p]));
    assert.equal(porNome['super_admin_tudo_configuracoes'].qual, 'is_super_admin()');
    assert.equal(porNome['super_admin_tudo_configuracoes'].with_check, 'is_super_admin()');
    assert.equal(porNome['usuario_empresa_select_configuracoes'].qual, '(empresa_id = empresa_id())');
    assert.equal(porNome['Admin pode tudo em configuracoes'].with_check, null);

    // SELECT: operador B só B; sem-empresa (coluna true) nada — a coluna
    // não concede; admin A e super veem tudo (policy "Admin pode tudo"
    // viva + super_admin_tudo p/ o super sem empresa).
    for (const [uid, esperado] of [
      [U_USER_B, ['B']], [U_SEM_EMPRESA, []], [U_TIPO_NULL, []],
      [U_ADMIN_A, ['A', 'B']], [U_SUPER, ['A', 'B']],
    ]) {
      const donos = await comoUsuario(uid, async (client) => {
        const { rows } = await client.query(
          `SELECT dados->>'dono' AS dono FROM public.configuracoes
            WHERE empresa_id IN ($1,$2) ORDER BY 1`, [EMP_A, EMP_B]);
        return rows.map((r) => r.dono);
      });
      assert.deepEqual(donos, esperado, `SELECT uid=${uid}`);
    }
    // Operador B não insere p/ A nem atualiza/apaga A; insere p/ B.
    await assert.rejects(
      comoUsuario(U_USER_B, (client) => client.query(
        `INSERT INTO public.configuracoes (empresa_id, dados)
         VALUES ($1, '{"dono":"invasao"}'::jsonb)`, [EMP_A])),
      /row-level security/);
    const mexidas = await comoUsuario(U_USER_B, async (client) => {
      const u = await client.query(
        `UPDATE public.configuracoes SET dados = '{"dono":"hack"}'::jsonb
          WHERE empresa_id = $1`, [EMP_A]);
      const d = await client.query(
        `DELETE FROM public.configuracoes WHERE empresa_id = $1`, [EMP_A]);
      return [u.rowCount, d.rowCount];
    });
    assert.deepEqual(mexidas, [0, 0], 'operador B não atualiza/apaga configuração de A');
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

  test('152 aborta com retorno divergente pré-existente (não corrige em silêncio)', async () => {
    await pool.query(`${dropPolicies}
      DROP FUNCTION public.empresa_id();
      CREATE FUNCTION public.empresa_id() RETURNS text
        LANGUAGE sql STABLE SECURITY DEFINER AS $$ SELECT 'x'::text $$;`);
    // Cliente dedicado + ROLLBACK explícito (mesmo padrão da guarda 151):
    // a migration abre BEGIN e aborta dentro da transação; devolver o
    // cliente ao pool sem encerrar a transação abortada envenena a
    // próxima query (no socket PGlite, derruba a conexão — 4/5 local;
    // em PG real o pool descarta, mas o teste não pode depender disso).
    const client = await pool.connect();
    try {
      await assert.rejects(client.query(migration),
        /retorna text \(esperado uuid\)/);
    } finally {
      await client.query('ROLLBACK').catch(() => {});
      client.release();
    }
    // Aborto não corrigiu em silêncio nem tocou o outro helper.
    const { rows } = await pool.query(`
      SELECT format_type(p.prorettype, NULL) AS retorno
      FROM pg_proc p
      WHERE p.oid = to_regprocedure('public.empresa_id()')`);
    assert.equal(rows[0].retorno, 'text',
      'empresa_id() divergente preservada após o aborto');
    await pool.query(`DROP FUNCTION public.empresa_id();`);
    await pool.query(migration); // restaura p/ o próximo teste
  });

  test('152 existente: corpo E2 com CRLF passa; divergente aborta sem substituir', async () => {
    // Corpo vivo tem CRLF no banco: normalizado, confere e é preservado.
    await pool.query(`${dropPolicies}
      DROP FUNCTION public.empresa_id();
      DROP FUNCTION public.is_super_admin();`);
    await pool.query(
      `CREATE FUNCTION public.empresa_id() RETURNS uuid
        LANGUAGE sql STABLE SECURITY DEFINER
        SET search_path TO 'public', 'pg_catalog'
        AS $body$\r\n  SELECT empresa_id FROM public.usuarios WHERE id = auth.uid();\r\n$body$`);
    await pool.query(migration); // cria is_super_admin, preserva empresa_id CRLF
    const g = await pool.query(
      `SELECT has_function_privilege('authenticated',
                'public.empresa_id()', 'execute') AS authenticated,
              has_function_privilege('anon',
                'public.empresa_id()', 'execute') AS anon,
              has_function_privilege('authenticated',
                'public.is_super_admin()', 'execute') AS authenticated_super,
              has_function_privilege('anon',
                'public.is_super_admin()', 'execute') AS anon_super`);
    assert.deepEqual(
      [g.rows[0].authenticated, g.rows[0].anon,
       g.rows[0].authenticated_super, g.rows[0].anon_super],
      [true, false, true, false]);

    // Corpo sentinela divergente: aborta p/ revisão, nunca preserva em
    // silêncio nem substitui o existente.
    await pool.query(`${dropPolicies}
      DROP FUNCTION public.empresa_id();
      CREATE FUNCTION public.empresa_id() RETURNS uuid
        LANGUAGE sql STABLE SECURITY DEFINER
        AS $$ SELECT '${EMP_B}'::uuid $$;`);
    const client = await pool.connect();
    try {
      await assert.rejects(client.query(migration),
        /diverge da definição viva E2/);
    } finally {
      await client.query('ROLLBACK').catch(() => {});
      client.release();
    }
    const { rows } = await pool.query('SELECT public.empresa_id() AS emp');
    assert.equal(rows[0].emp, EMP_B,
      'corpo divergente não foi substituído pelo aborto');
  });
}
