// Testes REAIS (PostgreSQL isolado) da migration 154 — remoção da policy
// global "Admin pode tudo em configuracoes" (NÃO aplicada em produção).
//
// Fonte viva: E2c/E2 da leitura de 2026-12-27. As 6 policies são
// reproduzidas literalmente; os helpers usam os corpos vivos
// (empresa_id(), is_super_admin() = tipo='admin' AND empresa_id IS NULL,
// rls_is_super_admin() = coluna booleana — critérios distintos).
//
// O que prova, nesta ordem:
//  1. ANTES (demonstração cross-tenant): com grant DML para authenticated,
//     admin da empresa A — e usuário interno comum, que também nasce
//     tipo='admin' — lê/insere/atualiza/apaga linhas da empresa B e a
//     linha global; motorista (tipo<>'admin') fica na própria empresa.
//     Sem grant (estado pós-migration-150) o acesso direto é negado na
//     porta: a policy é latente, não inofensiva.
//  2. Migration 154 remove SÓ a policy global; as 5 restantes ficam
//     byte a byte como no E2c; reaplicação é idempotente.
//  3. DEPOIS: admin de empresa só alcança a própria empresa (SELECT/
//     INSERT/UPDATE/DELETE positivos e negativos), superadmin global
//     (admin sem empresa) alcança tudo, coluna is_super_admin=true sem
//     ser admin sem empresa não concede nada, tipo='admin' não concede
//     nada além da própria empresa.
//  4. Guarda fail-closed: policy global divergente, policy inesperada ou
//     ausência de super_admin_tudo abortam sem remover nada.
//
// Fixtures sintéticas; pula sem DATABASE_URL; recusa host Supabase.
// usuarios ganha policy de leitura da própria linha no fixture: a policy
// viva lê usuarios como authenticated (subquery).

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import pg from 'pg';

const CONN = process.env.DATABASE_URL;
const migration = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), '..', 'migrations',
    '154_configuracoes_remover_admin_global.sql'), 'utf8');

const EMP_A = 'aaaaaaaa-0000-0000-0000-000000000001';
const EMP_B = 'bbbbbbbb-0000-0000-0000-000000000002';
// [uid, empresa_id, tipo, coluna is_super_admin]
const USUARIOS = [
  ['11111111-0000-0000-0000-000000000001', EMP_A, 'admin', false],     // dono/admin A
  ['22222222-0000-0000-0000-000000000002', EMP_A, 'admin', false],     // interno comum A (Operador: tipo='admin' legado)
  ['33333333-0000-0000-0000-000000000003', EMP_A, 'motorista', false], // motorista A
  ['44444444-0000-0000-0000-000000000004', EMP_B, 'admin', false],     // admin B
  ['55555555-0000-0000-0000-000000000005', null, 'admin', false],      // superadmin vivo (coluna false)
  ['66666666-0000-0000-0000-000000000006', null, 'operador', true],    // coluna true, não é super vivo
  ['77777777-0000-0000-0000-000000000007', null, null, false],         // tipo NULL sem empresa
];
const [U_ADMIN_A, U_INTERNO_A, U_MOTORISTA_A, U_ADMIN_B, U_SUPER, U_COLUNA, U_TIPO_NULL] =
  USUARIOS.map((u) => u[0]);

const QUAL_ADMIN = "(( SELECT usuarios.tipo\n   FROM usuarios\n  WHERE (usuarios.id = auth.uid())) = 'admin'::text)";
const POLICIES_E2C = [
  // [nome, cmd, qual, with_check]
  ['Admin pode tudo em configuracoes', 'ALL', QUAL_ADMIN, null],
  ['super_admin_tudo_configuracoes', 'ALL', 'is_super_admin()', 'is_super_admin()'],
  ['usuario_empresa_delete_configuracoes', 'DELETE', '(empresa_id = empresa_id())', null],
  ['usuario_empresa_insert_configuracoes', 'INSERT', null, '(empresa_id = empresa_id())'],
  ['usuario_empresa_select_configuracoes', 'SELECT', '(empresa_id = empresa_id())', null],
  ['usuario_empresa_update_configuracoes', 'UPDATE',
    '(empresa_id = empresa_id())', '(empresa_id = empresa_id())'],
];
const dropPolicies = POLICIES_E2C
  .map(([nome]) => `DROP POLICY IF EXISTS "${nome}" ON public.configuracoes;`).join('\n');

function ddlPolicy([nome, cmd, qual, check]) {
  const partes = [`CREATE POLICY "${nome}" ON public.configuracoes`,
    `FOR ${cmd} TO authenticated`];
  const expr = (e) => (e.startsWith('(') ? e : `(${e})`);
  if (qual) partes.push(`USING ${expr(qual)}`);
  if (check) partes.push(`WITH CHECK ${expr(check)}`);
  return partes.join(' ');
}

if (!CONN) {
  test('migration 154 configuracoes PG (pulado: sem DATABASE_URL)', { skip: true }, () => {});
} else if (/supabase\.co|pooler\.supabase/.test(CONN)) {
  test('migration 154 configuracoes PG (recusado: DATABASE_URL de Supabase)', { skip: true }, () => {});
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
      id bigint PRIMARY KEY, empresa_id uuid,
      dados jsonb NOT NULL DEFAULT '{}'::jsonb)`);
    await pool.query(dropPolicies);
    await pool.query(`DROP POLICY IF EXISTS usuarios154_self_select ON public.usuarios`);
    // Helpers com os corpos vivos do E2.
    await pool.query(`
      CREATE OR REPLACE FUNCTION public.empresa_id() RETURNS uuid
        LANGUAGE sql STABLE SECURITY DEFINER
        SET search_path TO 'public', 'pg_catalog'
        AS $$ SELECT empresa_id FROM public.usuarios WHERE id = auth.uid(); $$;
      CREATE OR REPLACE FUNCTION public.is_super_admin() RETURNS boolean
        LANGUAGE sql STABLE SECURITY DEFINER
        SET search_path TO 'public', 'pg_catalog'
        AS $$ SELECT EXISTS (SELECT 1 FROM public.usuarios
          WHERE id = auth.uid() AND tipo = 'admin' AND empresa_id IS NULL); $$;
      CREATE OR REPLACE FUNCTION public.rls_is_super_admin() RETURNS boolean
        LANGUAGE sql STABLE SECURITY DEFINER
        SET search_path TO 'public', 'pg_catalog'
        AS $$ SELECT COALESCE(
          (SELECT is_super_admin FROM usuarios WHERE id = auth.uid()), false); $$;
      REVOKE EXECUTE ON FUNCTION public.empresa_id(), public.is_super_admin(),
        public.rls_is_super_admin() FROM PUBLIC, anon;
      GRANT EXECUTE ON FUNCTION public.empresa_id(), public.is_super_admin(),
        public.rls_is_super_admin() TO authenticated, service_role;
    `);
    await pool.query(`DELETE FROM public.configuracoes WHERE id IN (1, 101, 102, 103, 104, 105, 106)`);
    await pool.query(`DELETE FROM public.usuarios WHERE id = ANY($1::uuid[])`,
      [USUARIOS.map((x) => x[0])]);
    for (const [id, emp, tipo, col] of USUARIOS) {
      await pool.query(
        `INSERT INTO public.usuarios (id, empresa_id, tipo, is_super_admin)
         VALUES ($1,$2,$3,$4)`, [id, emp, tipo, col]);
    }
    const rls = await pool.query(
      `SELECT relrowsecurity FROM pg_class WHERE oid='public.usuarios'::regclass`);
    usuariosRlsAntes = rls.rows[0].relrowsecurity;
    await pool.query(`
      ALTER TABLE public.usuarios ENABLE ROW LEVEL SECURITY;
      GRANT SELECT ON public.usuarios TO authenticated;
      CREATE POLICY usuarios154_self_select ON public.usuarios
        FOR SELECT TO authenticated USING (id = auth.uid());
      ALTER TABLE public.configuracoes ENABLE ROW LEVEL SECURITY;
      GRANT SELECT, INSERT, UPDATE, DELETE ON public.configuracoes TO authenticated;
    `);
    for (const p of POLICIES_E2C) await pool.query(ddlPolicy(p));
    // Linha global id=1 (empresa_id de A, como no produto) + uma por empresa.
    await pool.query(`INSERT INTO public.configuracoes (id, empresa_id, dados) VALUES
      (1, '${EMP_A}', '{"dono":"global","integracao_asaas":{"api_key":"segredo-sintetico"}}'::jsonb),
      (101, '${EMP_A}', '{"dono":"A"}'::jsonb),
      (102, '${EMP_B}', '{"dono":"B"}'::jsonb)`);
  });

  after(async () => {
    await pool.query(dropPolicies).catch(() => {});
    await pool.query('DROP POLICY IF EXISTS usuarios154_self_select ON public.usuarios').catch(() => {});
    await pool.query(
      'REVOKE SELECT, INSERT, UPDATE, DELETE ON public.configuracoes FROM authenticated')
      .catch(() => {});
    await pool.query('DELETE FROM public.configuracoes WHERE id IN (1,101,102,103,104,105,106)')
      .catch(() => {});
    await pool.query('DELETE FROM public.usuarios WHERE id = ANY($1::uuid[])',
      [USUARIOS.map((x) => x[0])]).catch(() => {});
    if (!usuariosRlsAntes && !criouUsuarios) {
      await pool.query('ALTER TABLE public.usuarios DISABLE ROW LEVEL SECURITY').catch(() => {});
    }
    if (criouConfiguracoes) await pool.query('DROP TABLE IF EXISTS public.configuracoes').catch(() => {});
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

  async function donosVisiveis(uid) {
    return comoUsuario(uid, async (client) => {
      const { rows } = await client.query(
        `SELECT dados->>'dono' AS dono FROM public.configuracoes
          WHERE id IN (1,101,102) ORDER BY id`);
      return rows.map((r) => r.dono);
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

  test('154 antes: conjunto literal E2c (6 policies) em pg_policies', async () => {
    const { rows } = await pool.query(`
      SELECT policyname, permissive, roles, cmd, qual, with_check
        FROM pg_policies WHERE schemaname='public' AND tablename='configuracoes'
       ORDER BY policyname`);
    assert.equal(rows.length, 6);
    const esperado = [...POLICIES_E2C].sort((a, b) => a[0].localeCompare(b[0]));
    rows.forEach((r, i) => {
      const [nome, cmd, qual, check] = esperado[i];
      assert.equal(r.policyname, nome);
      assert.equal(r.permissive, 'PERMISSIVE');
      assert.equal(String(r.roles), '{authenticated}');
      assert.equal(r.cmd, cmd, nome);
      assert.equal(r.qual, qual, `${nome} qual`);
      assert.equal(r.with_check, check, `${nome} with_check`);
    });
  });

  test('154 antes: admin/interno de A alcança B e a linha global (cross-tenant)', async () => {
    // SELECT: admin A e interno comum A (tipo='admin') veem tudo, inclusive
    // o segredo sintético da linha global; motorista A só a própria empresa
    // (inclui a global, cujo empresa_id é A — ver ressalva no doc da PR);
    // coluna is_super_admin=true e tipo NULL não veem nada.
    assert.deepEqual(await donosVisiveis(U_ADMIN_A), ['global', 'A', 'B']);
    assert.deepEqual(await donosVisiveis(U_INTERNO_A), ['global', 'A', 'B']);
    assert.deepEqual(await donosVisiveis(U_MOTORISTA_A), ['global', 'A']);
    assert.deepEqual(await donosVisiveis(U_COLUNA), []);
    assert.deepEqual(await donosVisiveis(U_TIPO_NULL), []);
    const segredo = await comoUsuario(U_INTERNO_A, async (client) => {
      const { rows } = await client.query(
        `SELECT dados->'integracao_asaas'->>'api_key' AS k
           FROM public.configuracoes WHERE id = 1`);
      return rows[0]?.k;
    });
    assert.equal(segredo, 'segredo-sintetico', 'interno comum lê a config global');

    // INSERT para a empresa B, UPDATE e DELETE na linha de B: todos passam
    // para o interno de A; para o motorista de A, nenhum passa.
    await comoUsuario(U_INTERNO_A, (client) => client.query(
      `INSERT INTO public.configuracoes (id, empresa_id, dados)
       VALUES (103, $1, '{"dono":"invasao"}'::jsonb)`, [EMP_B]));
    const upd = await comoUsuario(U_INTERNO_A, (client) => client.query(
      `UPDATE public.configuracoes SET dados = '{"dono":"B-adulterado"}'::jsonb
        WHERE id = 102`));
    assert.equal(upd.rowCount, 1, 'interno A atualiza linha de B');
    const del = await comoUsuario(U_INTERNO_A, (client) => client.query(
      `DELETE FROM public.configuracoes WHERE id = 103`));
    assert.equal(del.rowCount, 1, 'interno A apaga linha de B');
    await pool.query(
      `UPDATE public.configuracoes SET dados = '{"dono":"B"}'::jsonb WHERE id = 102`);

    await assert.rejects(
      comoUsuario(U_MOTORISTA_A, (client) => client.query(
        `INSERT INTO public.configuracoes (id, empresa_id, dados)
         VALUES (103, $1, '{"dono":"invasao"}'::jsonb)`, [EMP_B])),
      /row-level security/);
    const mexidas = await comoUsuario(U_MOTORISTA_A, async (client) => {
      const u = await client.query(
        `UPDATE public.configuracoes SET dados = '{"dono":"hack"}'::jsonb WHERE id = 102`);
      const d = await client.query(`DELETE FROM public.configuracoes WHERE id = 102`);
      return [u.rowCount, d.rowCount];
    });
    assert.deepEqual(mexidas, [0, 0], 'motorista A não atualiza/apaga B');
  });

  test('154 antes: sem grant DML (pós-150) o acesso direto é negado — policy latente', async () => {
    await pool.query(
      'REVOKE SELECT, INSERT, UPDATE, DELETE ON public.configuracoes FROM authenticated');
    try {
      await assert.rejects(donosVisiveis(U_ADMIN_A), /permission denied/);
    } finally {
      await pool.query(
        'GRANT SELECT, INSERT, UPDATE, DELETE ON public.configuracoes TO authenticated');
    }
  });

  test('154 aplica: remove só a global, 5 restantes literais, idempotente', async () => {
    await aplicarMigration();
    await aplicarMigration(); // reaplicação não falha nem recria nada
    const { rows } = await pool.query(`
      SELECT policyname, permissive, roles, cmd, qual, with_check
        FROM pg_policies WHERE schemaname='public' AND tablename='configuracoes'
       ORDER BY policyname`);
    const esperado = POLICIES_E2C.filter(([n]) => n !== 'Admin pode tudo em configuracoes')
      .sort((a, b) => a[0].localeCompare(b[0]));
    assert.equal(rows.length, 5);
    rows.forEach((r, i) => {
      const [nome, cmd, qual, check] = esperado[i];
      assert.equal(r.policyname, nome);
      assert.equal(r.cmd, cmd, nome);
      assert.equal(r.qual, qual, `${nome} qual inalterado`);
      assert.equal(r.with_check, check, `${nome} with_check inalterado`);
    });
    const { rows: rls } = await pool.query(
      `SELECT relrowsecurity FROM pg_class WHERE oid='public.configuracoes'::regclass`);
    assert.equal(rls[0].relrowsecurity, true, 'RLS habilitada');
  });

  test('154 depois: admin de empresa só a própria; super global tudo; tipo não concede', async () => {
    // SELECT
    assert.deepEqual(await donosVisiveis(U_ADMIN_A), ['global', 'A'],
      'admin A não vê B (global tem empresa_id=A no fixture)');
    assert.deepEqual(await donosVisiveis(U_INTERNO_A), ['global', 'A']);
    assert.deepEqual(await donosVisiveis(U_ADMIN_B), ['B']);
    assert.deepEqual(await donosVisiveis(U_SUPER), ['global', 'A', 'B'],
      'superadmin vivo (admin sem empresa, coluna false) vê tudo');
    assert.deepEqual(await donosVisiveis(U_COLUNA), [],
      'coluna is_super_admin=true sem admin sem empresa não concede');
    assert.deepEqual(await donosVisiveis(U_TIPO_NULL), []);

    // INSERT: própria empresa passa; outra empresa é recusada (admin e interno).
    await comoUsuario(U_ADMIN_A, (client) => client.query(
      `INSERT INTO public.configuracoes (id, empresa_id, dados)
       VALUES (104, $1, '{"dono":"A2"}'::jsonb)`, [EMP_A]));
    for (const uid of [U_ADMIN_A, U_INTERNO_A]) {
      await assert.rejects(
        comoUsuario(uid, (client) => client.query(
          `INSERT INTO public.configuracoes (id, empresa_id, dados)
           VALUES (105, $1, '{"dono":"invasao"}'::jsonb)`, [EMP_B])),
        /row-level security/, `INSERT cross-tenant uid=${uid}`);
    }
    // Super insere para qualquer empresa.
    await comoUsuario(U_SUPER, (client) => client.query(
      `INSERT INTO public.configuracoes (id, empresa_id, dados)
       VALUES (105, $1, '{"dono":"B2"}'::jsonb)`, [EMP_B]));

    // UPDATE/DELETE cross-tenant: 0 linhas; mover a própria linha para
    // outra empresa: recusado pelo WITH CHECK.
    const mexidas = await comoUsuario(U_ADMIN_A, async (client) => {
      const u = await client.query(
        `UPDATE public.configuracoes SET dados = '{"dono":"hack"}'::jsonb WHERE id = 102`);
      const d = await client.query(`DELETE FROM public.configuracoes WHERE id = 102`);
      return [u.rowCount, d.rowCount];
    });
    assert.deepEqual(mexidas, [0, 0], 'admin A não atualiza/apaga B depois da 154');
    await assert.rejects(
      comoUsuario(U_ADMIN_A, (client) => client.query(
        `UPDATE public.configuracoes SET empresa_id = $1 WHERE id = 104`, [EMP_B])),
      /row-level security/);
    // Positivos: admin A mexe na própria; super mexe em qualquer uma.
    const propria = await comoUsuario(U_ADMIN_A, (client) => client.query(
      `DELETE FROM public.configuracoes WHERE id = 104`));
    assert.equal(propria.rowCount, 1);
    const doSuper = await comoUsuario(U_SUPER, async (client) => {
      const u = await client.query(
        `UPDATE public.configuracoes SET dados = '{"dono":"B2-super"}'::jsonb WHERE id = 105`);
      const d = await client.query(`DELETE FROM public.configuracoes WHERE id = 105`);
      return [u.rowCount, d.rowCount];
    });
    assert.deepEqual(doSuper, [1, 1], 'super atualiza/apaga qualquer empresa');
  });

  test('154 guarda: global divergente, inesperada ou sem super abortam sem remover', async () => {
    // Global divergente (USING true): aborta e a policy permanece.
    await pool.query(`CREATE POLICY "Admin pode tudo em configuracoes"
      ON public.configuracoes FOR ALL TO authenticated USING (true)`);
    await assert.rejects(aplicarMigration(), /154 abortada: policies divergentes/);
    let { rows } = await pool.query(
      `SELECT count(*)::int AS c FROM pg_policies
        WHERE schemaname='public' AND tablename='configuracoes'
          AND policyname='Admin pode tudo em configuracoes'`);
    assert.equal(rows[0].c, 1, 'aborto não removeu a policy divergente');
    await pool.query('DROP POLICY "Admin pode tudo em configuracoes" ON public.configuracoes');

    // Policy inesperada qualquer: aborta.
    await pool.query(`CREATE POLICY cfg154_inesperada ON public.configuracoes
      FOR SELECT TO authenticated USING (true)`);
    await assert.rejects(aplicarMigration(), /154 abortada: policies inesperadas/);
    await pool.query('DROP POLICY cfg154_inesperada ON public.configuracoes');

    // Sem super_admin_tudo e com a global exata de volta: aborta sem
    // remover (não tranca o superadmin em silêncio).
    await pool.query(ddlPolicy(POLICIES_E2C[0]));
    await pool.query('DROP POLICY super_admin_tudo_configuracoes ON public.configuracoes');
    await assert.rejects(aplicarMigration(), /154 abortada: policies divergentes/);
    ({ rows } = await pool.query(
      `SELECT count(*)::int AS c FROM pg_policies
        WHERE schemaname='public' AND tablename='configuracoes'
          AND policyname='Admin pode tudo em configuracoes'`));
    assert.equal(rows[0].c, 1, 'sem super, a global não é removida');
    // Restaurado o conjunto exato, aplica e volta ao estado corrigido.
    await pool.query(ddlPolicy(POLICIES_E2C[1]));
    await aplicarMigration();
    assert.deepEqual(await donosVisiveis(U_ADMIN_A), ['global', 'A']);
    assert.deepEqual(await donosVisiveis(U_SUPER), ['global', 'A', 'B']);
  });

  test('154 ambiente sem a tabela legada: no-op sem criar nada', async () => {
    await pool.query('ALTER TABLE public.configuracoes RENAME TO configuracoes154_tmp');
    try {
      await aplicarMigration(); // não falha, não cria tabela/policy
      const { rows } = await pool.query(
        `SELECT to_regclass('public.configuracoes') AS t`);
      assert.equal(rows[0].t, null);
    } finally {
      await pool.query('ALTER TABLE public.configuracoes154_tmp RENAME TO configuracoes');
    }
    assert.deepEqual(await donosVisiveis(U_ADMIN_A), ['global', 'A'],
      'conjunto corrigido intacto após o no-op');
  });
}
