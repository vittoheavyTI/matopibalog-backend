// Testes REAIS (PostgreSQL isolado) da migration 153 — default privileges
// seletivos do schema public (NÃO aplicada em produção).
//
// Simula o nascimento vigente confirmado em produção (postgres: SELECT
// automático em tabelas futuras p/ anon/authenticated; supabase_admin:
// privilégios amplos em tabelas/sequências/funções; service_role amplo nos
// dois) e prova, após a migration:
//  1. tabela/sequência/função novas de postgres em public nascem SEM grant
//     p/ anon/authenticated/PUBLIC e COM service_role preservado;
//  2. tabela/sequência novas de supabase_admin idem; função de
//     supabase_admin perde os grants explícitos anon/authenticated mas
//     mantém o resíduo declarado EXECUTE a PUBLIC (fechar exigiria revoke
//     global do owner da plataforma — decisão de Jordão, ver migration);
//  3. schema interno não é tocado (default dele continua concedendo);
//  4. objeto existente não muda (sem retroatividade);
//  5. rollback (re-grant do pré-voo) restaura o nascimento anterior e
//     reaplicar a migration fecha de novo (idempotência).
// Fixtures sintéticas; pula sem DATABASE_URL; recusa host Supabase.
// Limpeza restaura defaults p/ não contaminar os demais pgtests do CI.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import pg from 'pg';

const CONN = process.env.DATABASE_URL;
const migration = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), '..', 'migrations',
    '153_default_privileges_public_seletivo.sql'), 'utf8');

if (!CONN) {
  test('migration 153 default privileges PG (pulado: sem DATABASE_URL)', { skip: true }, () => {});
} else if (/supabase\.co|pooler\.supabase/.test(CONN)) {
  test('migration 153 default privileges PG (recusado: DATABASE_URL de Supabase)', { skip: true }, () => {});
} else {
  registrar();
}

function registrar() {
  const pool = new pg.Pool({ connectionString: CONN, max: 2 });
  let criouSupabaseAdmin = false;

  async function privilegiosTabela(tabela) {
    const { rows } = await pool.query(`
      SELECT has_table_privilege('anon', $1, 'select') AS anon_select,
             has_table_privilege('authenticated', $1, 'select') AS auth_select,
             has_table_privilege('authenticated', $1, 'insert') AS auth_insert,
             has_table_privilege('service_role', $1, 'select') AS sr_select,
             has_table_privilege('service_role', $1, 'insert') AS sr_insert`,
      [tabela]);
    return rows[0];
  }

  before(async () => {
    const r = await pool.query(
      `SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='supabase_admin') AS existe`);
    criouSupabaseAdmin = !r.rows[0].existe;
    await pool.query(`
      DO $$ BEGIN CREATE ROLE anon NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
      DO $$ BEGIN CREATE ROLE authenticated NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
      DO $$ BEGIN CREATE ROLE service_role NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
      DO $$ BEGIN CREATE ROLE supabase_admin NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
      GRANT supabase_admin TO CURRENT_USER;
      GRANT USAGE, CREATE ON SCHEMA public TO supabase_admin;
      DROP TABLE IF EXISTS public.probe153_existente;
      -- Nascimento vigente simulado (fatos vivos 2026-12-27):
      ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
        GRANT SELECT ON TABLES TO anon, authenticated;
      ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
        GRANT ALL ON TABLES TO service_role;
      ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
        GRANT ALL ON SEQUENCES TO service_role;
      ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
        GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;
      ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public
        GRANT ALL ON TABLES TO anon, authenticated, service_role;
      ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public
        GRANT ALL ON SEQUENCES TO anon, authenticated, service_role;
      ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public
        GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;
      -- Schema interno com default próprio (não pode ser tocado):
      CREATE SCHEMA IF NOT EXISTS interno153;
      ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA interno153
        GRANT SELECT ON TABLES TO anon;
      CREATE TABLE public.probe153_existente (id int);
    `);
  });

  after(async () => {
    await pool.query(`
      DROP TABLE IF EXISTS public.probe153_existente;
      DROP TABLE IF EXISTS public.probe153_pg_tabela;
      DROP TABLE IF EXISTS public.probe153_sa_tabela;
      DROP TABLE IF EXISTS public.probe153_rollback;
      DROP TABLE IF EXISTS public.probe153_refechada;
      DROP SEQUENCE IF EXISTS public.probe153_pg_seq;
      DROP SEQUENCE IF EXISTS public.probe153_sa_seq;
      DROP FUNCTION IF EXISTS public.probe153_pg_fn();
      DROP FUNCTION IF EXISTS public.probe153_sa_fn();
      DROP FUNCTION IF EXISTS public.probe153_rollback_fn();
      DROP FUNCTION IF EXISTS public.probe153_refechada_fn();
      DROP SCHEMA IF EXISTS interno153 CASCADE;
      -- Restaurar defaults p/ os demais pgtests (estado neutro do CI):
      ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
        REVOKE ALL ON TABLES FROM PUBLIC, anon, authenticated, service_role;
      ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
        REVOKE ALL ON SEQUENCES FROM PUBLIC, anon, authenticated, service_role;
      ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
        REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC, anon, authenticated, service_role;
      ALTER DEFAULT PRIVILEGES FOR ROLE postgres
        GRANT EXECUTE ON FUNCTIONS TO PUBLIC;
      ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public
        REVOKE ALL ON TABLES FROM PUBLIC, anon, authenticated, service_role;
      ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public
        REVOKE ALL ON SEQUENCES FROM PUBLIC, anon, authenticated, service_role;
      ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public
        REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC, anon, authenticated, service_role;
      REVOKE USAGE, CREATE ON SCHEMA public FROM supabase_admin;
    `).catch(() => {});
    if (criouSupabaseAdmin) {
      await pool.query('DROP OWNED BY supabase_admin').catch(() => {});
      await pool.query('DROP ROLE IF EXISTS supabase_admin').catch(() => {});
    }
    await pool.end();
  });

  test('153 nascimento postgres: tabela/sequência/função fechadas, service_role preservado', async () => {
    // Antes: nascimento aberto (fato vivo simulado).
    const antes = await privilegiosTabela('public.probe153_existente');
    assert.deepEqual([antes.anon_select, antes.auth_select], [true, true]);

    await pool.query(migration);
    await pool.query(migration); // idempotente

    await pool.query(`
      CREATE TABLE public.probe153_pg_tabela (id int GENERATED ALWAYS AS IDENTITY);
      CREATE SEQUENCE public.probe153_pg_seq;
      CREATE FUNCTION public.probe153_pg_fn() RETURNS int
        LANGUAGE sql AS 'SELECT 1';
      CREATE TABLE interno153.probe_interno (id int);
    `);
    const t = await privilegiosTabela('public.probe153_pg_tabela');
    assert.deepEqual(
      [t.anon_select, t.auth_select, t.auth_insert], [false, false, false],
      'tabela nova sem grant anon/authenticated');
    assert.deepEqual([t.sr_select, t.sr_insert], [true, true],
      'service_role preservado na tabela nova');
    const { rows } = await pool.query(`
      SELECT has_sequence_privilege('anon','public.probe153_pg_seq','usage') AS seq_anon,
             has_sequence_privilege('authenticated','public.probe153_pg_seq','usage') AS seq_auth,
             has_sequence_privilege('service_role','public.probe153_pg_seq','usage') AS seq_sr,
             has_function_privilege('anon','public.probe153_pg_fn()','execute') AS fn_anon,
             has_function_privilege('authenticated','public.probe153_pg_fn()','execute') AS fn_auth,
             has_function_privilege('service_role','public.probe153_pg_fn()','execute') AS fn_sr,
             has_table_privilege('anon','interno153.probe_interno','select') AS interno_anon`);
    assert.deepEqual(
      [rows[0].seq_anon, rows[0].seq_auth, rows[0].fn_anon, rows[0].fn_auth],
      [false, false, false, false],
      'sequência/função novas sem grant anon/authenticated (incl. PUBLIC implícito)');
    assert.deepEqual([rows[0].seq_sr, rows[0].fn_sr], [true, true],
      'service_role preservado em sequência/função');
    assert.equal(rows[0].interno_anon, true,
      'schema interno não tocado (default dele continua)');
    const existente = await privilegiosTabela('public.probe153_existente');
    assert.equal(existente.anon_select, true,
      'objeto existente inalterado (sem retroatividade)');
  });

  test('153 nascimento supabase_admin: tabela/sequência fechadas; função com resíduo PUBLIC declarado', async () => {
    const client = await pool.connect();
    try {
      await client.query('SET ROLE supabase_admin');
      await client.query(`
        CREATE TABLE public.probe153_sa_tabela (id int);
        CREATE SEQUENCE public.probe153_sa_seq;
        CREATE FUNCTION public.probe153_sa_fn() RETURNS int
          LANGUAGE sql AS 'SELECT 1'`);
      await client.query('RESET ROLE');
    } finally {
      client.release();
    }
    const t = await privilegiosTabela('public.probe153_sa_tabela');
    assert.deepEqual([t.anon_select, t.auth_select, t.sr_select],
      [false, false, true], 'tabela supabase_admin fechada, service_role preservado');
    const { rows } = await pool.query(`
      SELECT has_sequence_privilege('anon','public.probe153_sa_seq','usage') AS seq_anon,
             has_sequence_privilege('service_role','public.probe153_sa_seq','usage') AS seq_sr,
             has_function_privilege('anon','public.probe153_sa_fn()','execute') AS fn_anon,
             (SELECT proacl::text FROM pg_proc
               WHERE oid='public.probe153_sa_fn()'::regprocedure) AS fn_acl`);
    assert.deepEqual([rows[0].seq_anon, rows[0].seq_sr], [false, true]);
    // Resíduo declarado: grants explícitos anon/authenticated removidos,
    // mas EXECUTE a PUBLIC (implícito) permanece p/ owner supabase_admin.
    assert.doesNotMatch(rows[0].fn_acl, /anon=|authenticated=/,
      'grants explícitos anon/authenticated removidos da função');
    assert.equal(rows[0].fn_anon, true,
      'RESÍDUO DECLARADO: função supabase_admin ainda executável via PUBLIC');
  });

  test('153 rollback restaura nascimento anterior; reaplicar fecha de novo', async () => {
    await pool.query(`
      ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
        GRANT SELECT ON TABLES TO anon, authenticated;
      ALTER DEFAULT PRIVILEGES FOR ROLE postgres
        GRANT EXECUTE ON FUNCTIONS TO PUBLIC;
      CREATE TABLE public.probe153_rollback (id int);
      CREATE FUNCTION public.probe153_rollback_fn() RETURNS int
        LANGUAGE sql AS 'SELECT 1';
    `);
    const t = await privilegiosTabela('public.probe153_rollback');
    assert.deepEqual([t.anon_select, t.auth_select], [true, true],
      'rollback: tabela volta a nascer com SELECT p/ anon/authenticated');
    const { rows } = await pool.query(
      `SELECT has_function_privilege('anon','public.probe153_rollback_fn()','execute') AS fn_anon`);
    assert.equal(rows[0].fn_anon, true, 'rollback: função volta a PUBLIC');

    await pool.query(migration);
    await pool.query(`
      CREATE TABLE public.probe153_refechada (id int);
      CREATE FUNCTION public.probe153_refechada_fn() RETURNS int
        LANGUAGE sql AS 'SELECT 1';
    `);
    const t2 = await privilegiosTabela('public.probe153_refechada');
    assert.deepEqual([t2.anon_select, t2.auth_select, t2.sr_select],
      [false, false, true], 'reaplicada: fechada de novo, service_role preservado');
  });
}
