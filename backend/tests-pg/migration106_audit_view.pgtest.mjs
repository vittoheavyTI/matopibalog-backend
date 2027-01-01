// Teste REAL (PostgreSQL isolado/descartável) da migration 106 — audit.view
// + drivers.view do Financeiro (auditoria PR #633, 2026-12-31/2027-01-01).
//
// ⚠️ NUNCA REAPLICAR A 106 EM PRODUÇÃO. Ela já foi aplicada em 2026-12-14
// (livro-razão, sequência 105→109) e a 116 redefiniu depois a RPC
// ensure_baseline_template_permissions_for_empresa com
// conversations.view/manage (administrador/gestor), que a 106 não tem:
// reaplicar a 106 hoje REGREDIRIA a RPC e tiraria essas chaves do baseline
// de empresas novas. O cabeçalho antigo da 106 ("reaplicar é seguro")
// valeu só até a 116. Este teste prova a história (ordem 105→106,
// idempotência, personalizações preservadas) em banco isolado de CI,
// dentro de transação com ROLLBACK — nunca contra Supabase/produção e
// sem alterar o arquivo aplicado da migration.
//
// Harness real: workflow pg-rpc-ci roda apply_schema.mjs (bootstrap +
// migrations, incl. 072 templates) e depois `npm run test:pg` (todos os
// tests-pg) contra Postgres efêmero matriz_test. A fixture usa as tabelas
// reais desse schema; o seed da 105/106 itera todas as empresas do banco
// compartilhado do CI, mas tudo dentro da transação revertida ao fim.
//
// Trava anti-produção (allowlist, não regex de host): só executa se TODAS
// valerem — (1) CI=true ou opt-in local explícito
// MATOPIBA_PGTEST_LOCAL_ISOLADO=1; (2) DATABASE_URL postgres(ql) com host
// localhost/127.0.0.1/::1/postgres e banco terminando em _test, sem
// sslmode; (3) conferência no servidor: current_database() = banco da URL
// (sufixo _test) e inet_server_addr() nulo/loopback/privado. Fora disso
// FALHA (não pula): verde falso escondendo destino errado é pior que
// vermelho. Sem DATABASE_URL fora do CI, pula (dev local sem banco).

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import pg from 'pg';

const CONN = process.env.DATABASE_URL;
const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'migrations');
const sql105 = readFileSync(join(dir, '105_gerentes_paridade_operacional.sql'), 'utf8');
const sql106 = readFileSync(join(dir, '106_audit_view_financeiro_drivers.sql'), 'utf8');

const EMP = '63300000-0000-4000-8000-000000000001';
const EMP2 = '63300000-0000-4000-8000-000000000002';
const STABLE_KEYS = [
  'administrador', 'gestor', 'operador', 'gerente_frota', 'gerente_filial',
  'gerente_regional', 'gerente_nacional', 'financeiro', 'embarcador',
  'comercial', 'motorista',
];

const HOSTS_ISOLADOS = new Set(['localhost', '127.0.0.1', '::1', 'postgres']);

// Validação pura do destino (testável sem conectar). Retorna o nome do
// banco ou lança com o motivo da recusa.
function validarDestino(conn, env = process.env) {
  if (env.CI !== 'true' && env.MATOPIBA_PGTEST_LOCAL_ISOLADO !== '1') {
    throw new Error('recusado: exige CI=true ou MATOPIBA_PGTEST_LOCAL_ISOLADO=1');
  }
  let url;
  try {
    url = new URL(conn);
  } catch {
    throw new Error('recusado: DATABASE_URL não é URL válida');
  }
  if (!['postgres:', 'postgresql:'].includes(url.protocol)) {
    throw new Error(`recusado: protocolo ${url.protocol}`);
  }
  const host = decodeURIComponent(url.hostname).toLowerCase();
  if (!HOSTS_ISOLADOS.has(host)) {
    throw new Error(`recusado: host fora da allowlist isolada (${host})`);
  }
  const banco = decodeURIComponent(url.pathname.replace(/^\//, ''));
  if (!/_test$/.test(banco)) {
    throw new Error(`recusado: banco sem sufixo _test (${banco})`);
  }
  if (url.searchParams.has('sslmode') || url.searchParams.has('ssl')) {
    throw new Error('recusado: parâmetro ssl/sslmode não é de banco local de CI');
  }
  return banco;
}

function enderecoIsolado(addr) {
  if (!addr) return true; // socket unix local
  if (addr === '::1' || addr.startsWith('127.')) return true;
  if (addr.startsWith('10.') || addr.startsWith('192.168.')) return true;
  const m = /^172\.(\d{1,3})\./.exec(addr);
  if (m && Number(m[1]) >= 16 && Number(m[1]) <= 31) return true;
  const lower = addr.toLowerCase();
  return lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe80');
}

test('trava anti-produção: destino fora da allowlist é recusado', () => {
  const ci = { CI: 'true' };
  assert.equal(
    validarDestino('postgres://postgres:x@localhost:5432/matriz_test', ci),
    'matriz_test');
  assert.equal(
    validarDestino('postgresql://postgres:x@127.0.0.1:5432/erp_hub_084_test', ci),
    'erp_hub_084_test');
  for (const recusada of [
    'postgres://postgres:x@db.exemplo.supabase.co:5432/postgres',
    'postgres://postgres:x@aws-0-sa-east-1.pooler.supabase.com:6543/postgres',
    'postgres://postgres:x@servidor.exemplo.com:5432/matriz_test',
    'postgres://postgres:x@localhost:5432/postgres',
    'postgres://postgres:x@localhost:5432/matopiba',
    'postgres://postgres:x@localhost:5432/matriz_test?sslmode=require',
    'mysql://postgres:x@localhost:5432/matriz_test',
    'não-é-url',
  ]) {
    assert.throws(() => validarDestino(recusada, ci), /recusado/, recusada);
  }
  assert.throws(
    () => validarDestino('postgres://postgres:x@localhost:5432/matriz_test', {}),
    /recusado: exige CI/);
  assert.equal(enderecoIsolado(null), true);
  assert.equal(enderecoIsolado('127.0.0.1'), true);
  assert.equal(enderecoIsolado('172.17.0.2'), true);
  assert.equal(enderecoIsolado('203.0.113.10'), false);
  assert.equal(enderecoIsolado('172.32.0.1'), false);
});

if (!CONN && process.env.CI !== 'true') {
  test('migration 106 PG (pulado: sem DATABASE_URL fora do CI)', { skip: true }, () => {});
} else {
  registrar();
}

function registrar() {
  const pool = new pg.Pool({ connectionString: CONN, max: 1 });
  let client;

  async function permissoes(empresaId) {
    const { rows } = await client.query(
      `SELECT t.stable_key, p.permission_key, p.allowed
         FROM public.permission_templates t
         JOIN public.permission_template_permissions p ON p.template_id = t.id
        WHERE t.empresa_id = $1
        ORDER BY t.stable_key, p.permission_key`, [empresaId]);
    return rows;
  }

  async function semearTemplates(empresaId) {
    await client.query(
      `INSERT INTO public.empresas (id, nome) VALUES ($1, $2)
       ON CONFLICT (id) DO NOTHING`,
      [empresaId, 'FIXTURE-106-' + empresaId.slice(-1)]);
    for (const key of STABLE_KEYS) {
      await client.query(
        `INSERT INTO public.permission_templates
           (empresa_id, stable_key, display_name, is_system_baseline)
         VALUES ($1, $2, $2, true)
         ON CONFLICT (empresa_id, stable_key) DO NOTHING`, [empresaId, key]);
    }
  }

  before(async () => {
    // Trava ANTES de qualquer DDL/DML: URL na allowlist e, já conectado,
    // banco/endereço do servidor conferindo com o destino isolado.
    const bancoEsperado = validarDestino(CONN);
    client = await pool.connect();
    const { rows } = await client.query(
      `SELECT current_database() AS banco,
              host(inet_server_addr()) AS addr`);
    assert.equal(rows[0].banco, bancoEsperado);
    assert.match(rows[0].banco, /_test$/);
    assert.ok(enderecoIsolado(rows[0].addr),
      `endereço do servidor fora do isolado: ${rows[0].addr}`);

    await client.query('BEGIN');
    // Schema real vem do apply_schema (CI). CREATE IF NOT EXISTS só cobre
    // execução local isolada sem harness, com as mesmas colunas da 072.
    await client.query(`
      DO $$ BEGIN CREATE ROLE anon NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
      DO $$ BEGIN CREATE ROLE authenticated NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
      DO $$ BEGIN CREATE ROLE service_role NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
      CREATE TABLE IF NOT EXISTS public.empresas (
        id uuid PRIMARY KEY, nome varchar NULL);
      CREATE TABLE IF NOT EXISTS public.permission_templates (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        empresa_id uuid NOT NULL,
        stable_key text NOT NULL,
        display_name text NOT NULL DEFAULT '',
        descricao text NULL,
        is_system_baseline boolean NOT NULL DEFAULT true,
        editable boolean NOT NULL DEFAULT true,
        driver_financial_visibility_mode text NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (empresa_id, stable_key));
      CREATE TABLE IF NOT EXISTS public.permission_template_permissions (
        template_id uuid NOT NULL REFERENCES public.permission_templates(id) ON DELETE CASCADE,
        permission_key text NOT NULL,
        allowed boolean NOT NULL DEFAULT true,
        PRIMARY KEY (template_id, permission_key));
    `);
    await semearTemplates(EMP);
    // Personalizações da empresa ANTES da 106: deny explícito e chave custom.
    await client.query(
      `INSERT INTO public.permission_template_permissions (template_id, permission_key, allowed)
       SELECT id, 'audit.view', false FROM public.permission_templates
        WHERE empresa_id = $1 AND stable_key = 'administrador'`, [EMP]);
    await client.query(
      `INSERT INTO public.permission_template_permissions (template_id, permission_key, allowed)
       SELECT id, 'drivers.view', false FROM public.permission_templates
        WHERE empresa_id = $1 AND stable_key = 'financeiro'`, [EMP]);
    await client.query(
      `INSERT INTO public.permission_template_permissions (template_id, permission_key, allowed)
       SELECT id, 'custom.auditoria', false FROM public.permission_templates
        WHERE empresa_id = $1 AND stable_key = 'gestor'`, [EMP]);
  });

  after(async () => {
    if (client) {
      await client.query('ROLLBACK').catch(() => {});
      client.release();
    }
    await pool.end();
  });

  test('105→106: audit.view p/ gestor/gerentes, custom preservado', async () => {
    await client.query(sql105);
    await client.query(sql106);
    // A RPC é chamada pelo seed da migration só p/ empresas de public.empresas;
    // a empresa-fixture recebe o baseline pela própria RPC (mesmo caminho).
    await client.query(
      'SELECT public.ensure_baseline_template_permissions_for_empresa($1)', [EMP]);
    const rows = await permissoes(EMP);
    const tem = (stable, key) => rows.find(
      (r) => r.stable_key === stable && r.permission_key === key);
    for (const stable of ['gestor', 'gerente_frota', 'gerente_filial', 'gerente_regional', 'gerente_nacional']) {
      assert.equal(tem(stable, 'audit.view')?.allowed, true, `${stable} audit.view`);
    }
    assert.equal(tem('financeiro', 'drivers.view')?.allowed, false,
      'deny personalizado do financeiro preservado');
    assert.equal(tem('administrador', 'audit.view')?.allowed, false,
      'deny personalizado do administrador preservado');
    assert.equal(tem('gestor', 'custom.auditoria')?.allowed, false,
      'chave personalizada preservada');
    for (const stable of ['comercial', 'motorista', 'embarcador', 'financeiro', 'operador']) {
      assert.equal(tem(stable, 'audit.view'), undefined, `${stable} sem audit.view`);
    }
  });

  test('106 reaplicada no banco isolado é idempotente (custom intacto)', async () => {
    const antes = await permissoes(EMP);
    await client.query(sql106);
    await client.query(
      'SELECT public.ensure_baseline_template_permissions_for_empresa($1)', [EMP]);
    const depois = await permissoes(EMP);
    assert.deepEqual(depois, antes);
  });

  test('dependência de ordem: 105 depois da 106 exige reaplicar a 106', async () => {
    await semearTemplates(EMP2);
    await client.query(sql105);
    await client.query(
      'SELECT public.ensure_baseline_template_permissions_for_empresa($1)', [EMP2]);
    let rows = await permissoes(EMP2);
    assert.equal(rows.some((r) => r.permission_key === 'audit.view'), false,
      'RPC da 105 não conhece audit.view');
    await client.query(sql106);
    await client.query(
      'SELECT public.ensure_baseline_template_permissions_for_empresa($1)', [EMP2]);
    rows = await permissoes(EMP2);
    assert.equal(
      rows.find((r) => r.stable_key === 'gestor' && r.permission_key === 'audit.view')?.allowed,
      true, 'reaplicar a 106 (só no isolado) restaura audit.view');
    assert.equal(
      rows.find((r) => r.stable_key === 'financeiro' && r.permission_key === 'drivers.view')?.allowed,
      true, 'financeiro sem personalização ganha drivers.view');
    // E a empresa original segue com as personalizações.
    const emp1 = await permissoes(EMP);
    assert.equal(
      emp1.find((r) => r.stable_key === 'administrador' && r.permission_key === 'audit.view')?.allowed,
      false);
  });
}
