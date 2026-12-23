// PG real: SOMENTE Postgres local, em banco explicitamente nomeado como
// teste, e com opt-in fora da CI. O setup recria o schema public; por isso
// host remoto é recusado SEM EXCEÇÃO, inclusive com SHIPPER_PG_TEST_ISOLATED.
// Não use túnel/port-forward local para banco compartilhado ou de produção.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

const CONN = process.env.DATABASE_URL;
function descartavel(url) {
  try {
    const u = new URL(url);
    // Allowlist estrita: host local + nome do banco dedicado a testes.
    // A variável de opt-in NUNCA transforma host remoto em banco descartável.
    const hostLocal = ['localhost', '127.0.0.1', '::1'].includes(u.hostname);
    const database = decodeURIComponent(u.pathname.replace(/^\//, ''));
    const nomeDeTeste = /(?:^|[_-])test(?:$|[_-])/i.test(database);
    if (!hostLocal || !nomeDeTeste) return false;
    return Boolean(process.env.CI) || process.env.SHIPPER_PG_TEST_ISOLATED === '1';
  } catch { return false; }
}

if (!CONN || !descartavel(CONN)) {
  test('149 PG descartável (pulado: sem DATABASE_URL de teste isolado)', { skip: true }, () => {});
} else {
  const pg = (await import('pg')).default;
  const pool = new pg.Pool({ connectionString: CONN, max: 8 });
  const here = dirname(fileURLToPath(import.meta.url));
  const mig = (n) => readFileSync(join(here, '..', 'migrations', n), 'utf8');
  const harness = (n) => readFileSync(join(here, n), 'utf8');
  after(async () => { await pool.end(); });

  const PLAN = randomUUID(), EMP = randomUUID(), EMP2 = randomUUID();
  const ORG = randomUUID(), REL = randomUUID(), USR = randomUUID();
  const hashA = 'a'.repeat(64), hashB = 'b'.repeat(64);
  const novaSolicitacao = async (status = 'SUBMITTED') => {
    const id = randomUUID();
    await pool.query(
      `INSERT INTO public.shipper_transport_requests
         (id,empresa_id,shipper_org_id,relationship_id,reference_code,cargo_name,destination_name,created_by,status,submitted_snapshot,accepted_snapshot)
       VALUES($1,$2,$3,$4,$5,'Carga','Destino',$6,$7,'{}',CASE WHEN $7='ACCEPTED' THEN '{}'::jsonb END)`,
      [id, EMP, ORG, REL, 'SOL-149-' + id.slice(0, 8), USR, status]);
    return id;
  };
  const call = (req, key, over = {}) => pool.query(
    `SELECT public.shipper_register_request_document($1,$2,$3,$4,'d.pdf',$5,$6,'application/pdf',4,$7,$8,$9) r`,
    [randomUUID(), req, over.emp || EMP, over.org || ORG,
     over.descricao === undefined ? null : over.descricao,
     `p/${randomUUID()}.pdf`, over.hash || hashA, over.usr || USR, key])
    .then((r) => r.rows[0].r);
  const contar = async (req, extra = '') => (await pool.query(
    `SELECT count(*)::int c FROM public.shipper_request_documents WHERE request_id=$1 ${extra}`, [req])).rows[0].c;

  before(async () => {
    await pool.query('DROP SCHEMA IF EXISTS public CASCADE');
    await pool.query('CREATE SCHEMA public');
    await pool.query('GRANT ALL ON SCHEMA public TO postgres').catch(() => {});
    await pool.query('GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role').catch(() => {});
    for (const sql of [
      harness('00_bootstrap_pre.sql'),
      mig('060_catalogo_funcionalidades.sql'), mig('061_matriz_publicacao_transacional.sql'),
      harness('99_grants_service_role_test.sql'),
      mig('058_fluxo_comercial_v2.sql'), mig('062_auth_sessions_revogaveis.sql'),
      mig('064_frete_tracking_credenciais.sql'), mig('065_fretes_financeiro_auditoria.sql'),
      mig('066_billing_outbox.sql'), mig('067_grupos_filiais_escopos_operacionais.sql'),
    ]) await pool.query(sql);
    // Helpers auth/RLS ANTES da cadeia (mesma ordem do pgtest 081): as
    // migrations 080/081 referenciam auth.uid()/rls_* em policies/funcoes.
    await pool.query('CREATE SCHEMA IF NOT EXISTS auth');
    await pool.query(`CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE
      AS $$ SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid $$`);
    await pool.query(`CREATE OR REPLACE FUNCTION public.rls_is_super_admin() RETURNS boolean
      LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
      AS $$ SELECT COALESCE((SELECT is_super_admin FROM usuarios WHERE id = auth.uid()), false) $$`);
    await pool.query(`CREATE OR REPLACE FUNCTION public.rls_is_company_admin() RETURNS boolean
      LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
      AS $$ SELECT COALESCE((SELECT tipo = 'admin' FROM usuarios WHERE id = auth.uid()), false) $$`);
    await pool.query(`CREATE OR REPLACE FUNCTION public.rls_empresa_id() RETURNS uuid
      LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
      AS $$ SELECT empresa_id FROM usuarios WHERE id = auth.uid() $$`);
    for (const sql of [
      mig('068_aquisicao_comercial_v2_rpc.sql'), mig('069_portal_cliente_governanca_entitlements.sql'),
      mig('070_lancamentos_audit_safe_realtime.sql'), mig('071_lancamento_status_cancelado_check.sql'),
      mig('072_permissions_templates_overrides.sql'), mig('026_create_frete_documentos.sql'),
      mig('048_create_frete_epod.sql'), mig('049_create_frete_ocorrencias.sql'),
      mig('050_epod_evidencia_status.sql'), mig('073_documents_foundation_security_web.sql'),
      mig('074_fleet_foundation.sql'), mig('075_fleet_operational_closure.sql'),
      mig('076_operation_campaign_foundation.sql'), mig('077_operation_campaign_076_payload_reconciliation.sql'),
      mig('078_operation_campaign_materialization.sql'), mig('079_dispatch_v1_atomic_offers.sql'),
      mig('080_shipper_portal_foundation.sql'), mig('081_shipper_portal_b_revision_documents.sql'),
    ]) await pool.query(sql);

    await pool.query(`INSERT INTO public.planos(id,nome,categoria,capacidade_inclusa,limite_motoristas,requer_negociacao)
      VALUES($1,'P','empresa',20,20,false)`, [PLAN]);
    await pool.query(`INSERT INTO public.empresas(id,nome,status,plano_id,operational_scope_mode)
      VALUES($1,'A','ativo',$3,'enforced'),($2,'B','ativo',$3,'enforced')`, [EMP, EMP2, PLAN]);
    await pool.query(`INSERT INTO public.shipper_organizations(id,nome) VALUES($1,'X')`, [ORG]);
    await pool.query(`INSERT INTO public.shipper_carrier_relationships(id,shipper_org_id,empresa_id) VALUES($1,$2,$3)`, [REL, ORG, EMP]);
    await pool.query(`INSERT INTO public.shipper_portal_users(id,shipper_org_id,email,nome) VALUES($1,$2,$3,'X')`,
      [USR, ORG, `x-${USR}@e.test`]);
  });

  test('149 idempotente: coluna preexistente sem CHECK + indice removido sao garantidos', async () => {
    // Cenário que quebrava o ADD COLUMN ... CHECK inline: coluna já existe
    // (sem constraint) e o índice único da 081 não está lá.
    await pool.query(`ALTER TABLE public.shipper_request_documents ADD COLUMN conteudo_sha256 TEXT NULL`);
    await pool.query(`DROP INDEX IF EXISTS public.shipper_request_documents_client_request_key`);
    const req = await novaSolicitacao();
    await pool.query(`INSERT INTO public.shipper_request_documents
        (id,request_id,empresa_id,shipper_org_id,nome_documento,descricao,storage_path,mime_type,tamanho_bytes,enviado_por,client_request_id)
      VALUES(gen_random_uuid(),$1,$2,$3,'legado.pdf','',$4,'application/pdf',4,$5,'legado')`,
      [req, EMP, ORG, `p/${randomUUID()}.pdf`, USR]);
    await pool.query(mig('149_portal_documento_hash_limite_transacional.sql'));
    await pool.query(mig('149_portal_documento_hash_limite_transacional.sql')); // reaplicar não quebra
    const { rows: cons } = await pool.query(
      `SELECT 1 FROM pg_constraint WHERE conrelid='public.shipper_request_documents'::regclass
        AND conname='shipper_request_documents_conteudo_sha256_check'`);
    assert.equal(cons.length, 1);
    const { rows: idx } = await pool.query(
      `SELECT 1 FROM pg_indexes WHERE schemaname='public' AND indexname='shipper_request_documents_client_request_key'`);
    assert.equal(idx.length, 1);
    const { rows: legado } = await pool.query(
      `SELECT descricao FROM public.shipper_request_documents WHERE request_id=$1 AND client_request_id='legado'`, [req]);
    assert.equal(legado[0].descricao, null); // '' legado normalizado
    await assert.rejects(
      pool.query(`UPDATE public.shipper_request_documents SET conteudo_sha256='xyz' WHERE request_id=$1`, [req]),
      /conteudo_sha256_check/);
  });

  test('149 estados aceitos/rejeitados e insercao verificada', async () => {
    for (const status of ['DRAFT', 'SUBMITTED', 'CHANGES_REQUESTED', 'ACCEPTED']) {
      const req = await novaSolicitacao(status);
      const r = await call(req, `k-${status}`);
      assert.equal(r.outcome, 'inserted', status);
      assert.equal(await contar(req), 1, status);
    }
    for (const status of ['REJECTED', 'CANCELLED']) {
      const req = await novaSolicitacao(status);
      await assert.rejects(call(req, `k-${status}`), /shipper_document_boundary_invalid/, status);
      assert.equal(await contar(req), 0, status);
    }
  });

  test('149 replay NULL vs descricao vazia; conflito com conteudo diferente', async () => {
    const req = await novaSolicitacao();
    assert.equal((await call(req, 'same', { descricao: '' })).outcome, 'inserted');
    assert.equal((await call(req, 'same', { descricao: null })).outcome, 'replay');
    assert.equal((await call(req, 'same', { descricao: '   ' })).outcome, 'replay');
    assert.equal((await call(req, 'same', { hash: hashB })).outcome, 'conflict');
    assert.equal(await contar(req), 1);
  });

  test('149 mesma chave + conteudos diferentes CONCORRENTE: inserted + conflict, 1 linha', async () => {
    const req = await novaSolicitacao();
    const [a, b] = await Promise.all([call(req, 'race', { hash: hashA }), call(req, 'race', { hash: hashB })]);
    assert.deepEqual([a.outcome, b.outcome].sort(), ['conflict', 'inserted']);
    assert.equal(await contar(req, `AND client_request_id='race'`), 1);
  });

  test('149 limite 10 sob concorrencia na ultima vaga', async () => {
    const req = await novaSolicitacao();
    for (let i = 0; i < 9; i++) assert.equal((await call(req, `seed-${i}`)).outcome, 'inserted');
    const [a, b] = await Promise.all([call(req, 'race-a'), call(req, 'race-b')]);
    assert.deepEqual([a.outcome, b.outcome].sort(), ['inserted', 'limit']);
    assert.equal(await contar(req, `AND status='ativo'`), 10);
  });

  test('149 fronteira: usuario/org/relacionamento inativos, empresa divergente, hash invalido', async () => {
    const req = await novaSolicitacao();
    await assert.rejects(call(req, 'emp', { emp: EMP2 }), /shipper_document_boundary_invalid/);
    await assert.rejects(call(req, 'hash', { hash: 'XYZ' }), /shipper_document_invalid_params/);
    await assert.rejects(call(req, 'hash2', { hash: 'A'.repeat(64) }), /shipper_document_invalid_params/);
    assert.equal(await contar(req), 0);

    await pool.query(`UPDATE public.shipper_portal_users SET status='disabled' WHERE id=$1`, [USR]);
    await assert.rejects(call(req, 'usr-off'), /shipper_document_boundary_invalid/);
    await pool.query(`UPDATE public.shipper_portal_users SET status='active' WHERE id=$1`, [USR]);

    await pool.query(`UPDATE public.shipper_organizations SET status='inactive' WHERE id=$1`, [ORG]);
    await assert.rejects(call(req, 'org-off'), /shipper_document_boundary_invalid/);
    await pool.query(`UPDATE public.shipper_organizations SET status='active' WHERE id=$1`, [ORG]);

    await pool.query(`UPDATE public.shipper_carrier_relationships SET status='REVOKED', revoked_at=now() WHERE id=$1`, [REL]);
    await assert.rejects(call(req, 'rel-off'), /shipper_document_boundary_invalid/);
    await pool.query(`UPDATE public.shipper_carrier_relationships SET status='ACTIVE', revoked_at=NULL WHERE id=$1`, [REL]);

    assert.equal(await contar(req), 0); // nenhuma inserção vazou
    assert.equal((await call(req, 'ok-depois')).outcome, 'inserted');
    assert.equal(await contar(req), 1);
  });
}
