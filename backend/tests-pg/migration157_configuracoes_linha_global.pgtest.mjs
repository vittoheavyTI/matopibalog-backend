// Testes REAIS (PostgreSQL isolado) da migration 157 — linha global de
// configuracoes sem empresa dona + remoção de usuario_empresa_*
// (NÃO aplicada em produção; exige a 154 antes).
//
// Estado inicial = pós-154 literal E2c (5 policies), linha id=1 com
// empresa_id da empresa A (dona legada) e blob com segredo sintético.
// Prova: ANTES, qualquer usuário de A — motorista incluso — lê/atualiza/
// apaga a linha global (papel não distingue); B não alcança. DEPOIS:
// empresa_id NULL, dados intactos, só superadmin alcança, idempotente.
// Guarda: global viva (pré-154), linha id<>1, inesperada, parcial ou sem
// super abortam sem tocar em nada.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import pg from 'pg';

const CONN = process.env.DATABASE_URL;
const migration = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), '..', 'migrations',
    '157_configuracoes_linha_global_sem_empresa.sql'), 'utf8');

const EMP_A = 'aaaaaaaa-0000-0000-0000-000000000001';
const EMP_B = 'bbbbbbbb-0000-0000-0000-000000000002';
const USUARIOS = [
  ['22222222-0000-0000-0000-000000000002', EMP_A, 'admin'],     // interno comum A
  ['33333333-0000-0000-0000-000000000003', EMP_A, 'motorista'], // motorista A (dona)
  ['44444444-0000-0000-0000-000000000004', EMP_B, 'admin'],     // admin B
  ['55555555-0000-0000-0000-000000000005', null, 'admin'],      // superadmin vivo
];
const [U_INTERNO_A, U_MOTORISTA_A, U_ADMIN_B, U_SUPER] = USUARIOS.map((u) => u[0]);

const QUAL_ADMIN = "(( SELECT usuarios.tipo\n   FROM usuarios\n  WHERE (usuarios.id = auth.uid())) = 'admin'::text)";
const POLICIES_POS154 = [
  ['super_admin_tudo_configuracoes', 'ALL', 'is_super_admin()', 'is_super_admin()'],
  ['usuario_empresa_delete_configuracoes', 'DELETE', '(empresa_id = empresa_id())', null],
  ['usuario_empresa_insert_configuracoes', 'INSERT', null, '(empresa_id = empresa_id())'],
  ['usuario_empresa_select_configuracoes', 'SELECT', '(empresa_id = empresa_id())', null],
  ['usuario_empresa_update_configuracoes', 'UPDATE',
    '(empresa_id = empresa_id())', '(empresa_id = empresa_id())'],
];
const dropPolicies = [...POLICIES_POS154.map((p) => p[0]),
  'Admin pode tudo em configuracoes', 'cfg157_inesperada']
  .map((nome) => `DROP POLICY IF EXISTS "${nome}" ON public.configuracoes;`).join('\n');

function ddlPolicy([nome, cmd, qual, check]) {
  const partes = [`CREATE POLICY "${nome}" ON public.configuracoes`,
    `FOR ${cmd} TO authenticated`];
  const expr = (e) => (e.startsWith('(') ? e : `(${e})`);
  if (qual) partes.push(`USING ${expr(qual)}`);
  if (check) partes.push(`WITH CHECK ${expr(check)}`);
  return partes.join(' ');
}

if (!CONN) {
  test('migration 157 configuracoes linha global PG (pulado: sem DATABASE_URL)', { skip: true }, () => {});
} else if (/supabase\.co|pooler\.supabase/.test(CONN)) {
  test('migration 157 configuracoes linha global PG (recusado: DATABASE_URL de Supabase)', { skip: true }, () => {});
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
      id bigint PRIMARY KEY, empresa_id uuid NOT NULL,
      dados jsonb NOT NULL DEFAULT '{}'::jsonb)`);
    await pool.query(dropPolicies);
    await pool.query('DROP POLICY IF EXISTS usuarios157_self_select ON public.usuarios');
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
      REVOKE EXECUTE ON FUNCTION public.empresa_id(), public.is_super_admin()
        FROM PUBLIC, anon;
      GRANT EXECUTE ON FUNCTION public.empresa_id(), public.is_super_admin()
        TO authenticated, service_role;
    `);
    await pool.query('DELETE FROM public.configuracoes WHERE id IN (1, 2)');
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
      CREATE POLICY usuarios157_self_select ON public.usuarios
        FOR SELECT TO authenticated USING (id = auth.uid());
      ALTER TABLE public.configuracoes ENABLE ROW LEVEL SECURITY;
      GRANT SELECT, INSERT, UPDATE, DELETE ON public.configuracoes TO authenticated;
    `);
    for (const p of POLICIES_POS154) await pool.query(ddlPolicy(p));
    await pool.query(`INSERT INTO public.configuracoes (id, empresa_id, dados) VALUES
      (1, '${EMP_A}', '{"dono":"global","integracao_asaas":{"api_key":"segredo-sintetico"}}'::jsonb)`);
  });

  after(async () => {
    await pool.query(dropPolicies).catch(() => {});
    await pool.query('DROP POLICY IF EXISTS usuarios157_self_select ON public.usuarios').catch(() => {});
    await pool.query(
      'REVOKE SELECT, INSERT, UPDATE, DELETE ON public.configuracoes FROM authenticated')
      .catch(() => {});
    await pool.query('DELETE FROM public.configuracoes WHERE id IN (1, 2)').catch(() => {});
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

  async function segredoVisivel(uid) {
    return comoUsuario(uid, async (client) => {
      const { rows } = await client.query(
        `SELECT dados->'integracao_asaas'->>'api_key' AS k
           FROM public.configuracoes WHERE id = 1`);
      return rows[0]?.k ?? null;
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

  test('157 antes: motorista da empresa dona lê e atualiza a linha global (papel não distingue)', async () => {
    assert.equal(await segredoVisivel(U_MOTORISTA_A), 'segredo-sintetico');
    assert.equal(await segredoVisivel(U_INTERNO_A), 'segredo-sintetico');
    assert.equal(await segredoVisivel(U_ADMIN_B), null, 'B não alcança (pós-154)');
    assert.equal(await segredoVisivel(U_SUPER), 'segredo-sintetico');
    const upd = await comoUsuario(U_MOTORISTA_A, (client) => client.query(
      `UPDATE public.configuracoes
          SET dados = dados || '{"adulterado":true}'::jsonb WHERE id = 1`));
    assert.equal(upd.rowCount, 1, 'motorista atualiza a config global');
    await pool.query(
      `UPDATE public.configuracoes SET dados = dados - 'adulterado' WHERE id = 1`);
  });

  test('157 aplica: empresa_id NULL, dados intactos, só super, idempotente', async () => {
    await aplicarMigration();
    await aplicarMigration();
    const { rows } = await pool.query(
      'SELECT empresa_id, dados FROM public.configuracoes WHERE id = 1');
    assert.equal(rows[0].empresa_id, null);
    assert.equal(rows[0].dados.integracao_asaas.api_key, 'segredo-sintetico',
      'blob intacto');
    const { rows: col } = await pool.query(`
      SELECT is_nullable FROM information_schema.columns
       WHERE table_schema='public' AND table_name='configuracoes'
         AND column_name='empresa_id'`);
    assert.equal(col[0].is_nullable, 'YES');
    const { rows: pol } = await pool.query(`
      SELECT policyname, cmd, qual, with_check FROM pg_policies
       WHERE schemaname='public' AND tablename='configuracoes'`);
    assert.deepEqual(pol.map((r) => r.policyname),
      ['super_admin_tudo_configuracoes']);
    assert.equal(pol[0].qual, 'is_super_admin()');
    assert.equal(pol[0].with_check, 'is_super_admin()');
  });

  test('157 depois: empresa dona não alcança mais; super alcança e grava sem dona', async () => {
    assert.equal(await segredoVisivel(U_MOTORISTA_A), null);
    assert.equal(await segredoVisivel(U_INTERNO_A), null);
    assert.equal(await segredoVisivel(U_ADMIN_B), null);
    assert.equal(await segredoVisivel(U_SUPER), 'segredo-sintetico');
    const mexidas = await comoUsuario(U_MOTORISTA_A, async (client) => {
      const u = await client.query(
        `UPDATE public.configuracoes SET dados = '{}'::jsonb WHERE id = 1`);
      const d = await client.query(
        'DELETE FROM public.configuracoes WHERE id = 1');
      return [u.rowCount, d.rowCount];
    });
    assert.deepEqual(mexidas, [0, 0]);
    await assert.rejects(
      comoUsuario(U_INTERNO_A, (client) => client.query(
        `INSERT INTO public.configuracoes (id, empresa_id, dados)
         VALUES (2, $1, '{}'::jsonb)`, [EMP_A])),
      /row-level security/);
    // Super grava a linha global sem empresa dona (caminho da API via RLS).
    const upd = await comoUsuario(U_SUPER, (client) => client.query(
      `UPDATE public.configuracoes
          SET dados = dados || '{"super_ok":true}'::jsonb WHERE id = 1`));
    assert.equal(upd.rowCount, 1);
    await pool.query(
      `UPDATE public.configuracoes SET dados = dados - 'super_ok' WHERE id = 1`);
  });

  test('157 guarda: pré-154, linha id<>1, inesperada, parcial e sem super abortam', async () => {
    // Restaura estado pré-157 p/ exercitar as guardas.
    for (const p of POLICIES_POS154.slice(1)) await pool.query(ddlPolicy(p));
    await pool.query('UPDATE public.configuracoes SET empresa_id = $1 WHERE id = 1',
      [EMP_A]);

    // Policy global viva (pré-154): aborta, nada muda.
    await pool.query(`CREATE POLICY "Admin pode tudo em configuracoes"
      ON public.configuracoes FOR ALL TO authenticated USING (${QUAL_ADMIN})`);
    await assert.rejects(aplicarMigration(), /157 abortada: policy global ainda presente/);
    await pool.query('DROP POLICY "Admin pode tudo em configuracoes" ON public.configuracoes');

    // Linha por empresa inesperada: aborta sem tocar dados.
    await pool.query(`INSERT INTO public.configuracoes (id, empresa_id, dados)
      VALUES (2, $1, '{"dono":"A"}'::jsonb)`, [EMP_A]);
    await assert.rejects(aplicarMigration(), /157 abortada: 1 linha\(s\) com id <> 1/);
    await pool.query('DELETE FROM public.configuracoes WHERE id = 2');

    // Inesperada: aborta.
    await pool.query(`CREATE POLICY cfg157_inesperada ON public.configuracoes
      FOR SELECT TO authenticated USING (true)`);
    await assert.rejects(aplicarMigration(), /157 abortada: policies inesperadas/);
    await pool.query('DROP POLICY cfg157_inesperada ON public.configuracoes');

    // Parcial usuario_empresa_*: aborta.
    await pool.query('DROP POLICY usuario_empresa_delete_configuracoes ON public.configuracoes');
    await assert.rejects(aplicarMigration(), /157 abortada: conjunto usuario_empresa_\* parcial/);
    await pool.query(ddlPolicy(POLICIES_POS154[1]));

    // Sem super: aborta sem remover usuario_empresa_*.
    await pool.query('DROP POLICY super_admin_tudo_configuracoes ON public.configuracoes');
    await assert.rejects(aplicarMigration(), /157 abortada: policies divergentes/);
    const { rows } = await pool.query(
      `SELECT count(*)::int AS c FROM pg_policies
        WHERE schemaname='public' AND tablename='configuracoes'
          AND policyname LIKE 'usuario_empresa_%'`);
    assert.equal(rows[0].c, 4, 'aborto não removeu usuario_empresa_*');
    await pool.query(ddlPolicy(POLICIES_POS154[0]));

    // Estado exato de volta: aplica e volta ao corrigido.
    await aplicarMigration();
    assert.equal(await segredoVisivel(U_MOTORISTA_A), null);
    assert.equal(await segredoVisivel(U_SUPER), 'segredo-sintetico');
  });

  test('157 ambiente sem a tabela legada: no-op sem criar nada', async () => {
    await pool.query('ALTER TABLE public.configuracoes RENAME TO configuracoes157_tmp');
    try {
      await aplicarMigration();
      const { rows } = await pool.query(
        `SELECT to_regclass('public.configuracoes') AS t`);
      assert.equal(rows[0].t, null);
    } finally {
      await pool.query('ALTER TABLE public.configuracoes157_tmp RENAME TO configuracoes');
    }
    assert.equal(await segredoVisivel(U_SUPER), 'segredo-sintetico');
  });
}
