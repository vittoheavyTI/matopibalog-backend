// Aplica, em ordem, no Postgres isolado (CI): pré-bootstrap + migrations reais
// usadas pelos testes PG. Usa node-postgres (sem depender de psql no runner).
// NUNCA rodar contra produção: exige DATABASE_URL apontando para o banco de teste.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import pg from 'pg';

const CONN = process.env.DATABASE_URL;
if (!CONN) { console.error('DATABASE_URL ausente'); process.exit(2); }

const here = dirname(fileURLToPath(import.meta.url));
const migrations = join(here, '..', 'migrations');
const arquivos = [
  join(here, '00_bootstrap_pre.sql'),
  join(migrations, '060_catalogo_funcionalidades.sql'),
  join(migrations, '061_matriz_publicacao_transacional.sql'),
  join(here, '99_grants_service_role_test.sql'),   // test-only: grants padrão do Supabase p/ service_role
  // 062 por ÚLTIMO: assim a matriz de privilégios da migration (INSERT/SELECT na
  // auditoria; REVOKE UPDATE/DELETE/TRUNCATE) é a autoridade final sobre as tabelas
  // de auth — o `GRANT ALL ON ALL TABLES` do 99_grants (test-only) roda ANTES e não
  // as alcança (fiel à produção, onde a 062 revoga logo após o create).
  join(migrations, '058_fluxo_comercial_v2.sql'), // Trial/decisão/commercial_flow v2
  join(migrations, '062_auth_sessions_revogaveis.sql'),   // SEC-1: sessões revogáveis
  join(migrations, '064_frete_tracking_credenciais.sql'), // SEC-1: credencial de rastreamento
  join(migrations, '065_fretes_financeiro_auditoria.sql'), // Fretes: correcao financeira atomica
  join(migrations, '066_billing_outbox.sql'),      // 3A-2: outbox de billing
  join(migrations, '067_grupos_filiais_escopos_operacionais.sql'), // P1: grupos/unidades/escopos
  join(migrations, '068_aquisicao_comercial_v2_rpc.sql'), // #421: aquisicao explicita v2 atomica
  join(migrations, '069_portal_cliente_governanca_entitlements.sql'), // Portal cliente: catálogo estrutura/ERP/SSO
  join(migrations, '070_lancamentos_audit_safe_realtime.sql'), // Onda 1: lançamentos audit-safe + RPC transição CAS
  join(migrations, '071_lancamento_status_cancelado_check.sql'), // hotfix: relaxa CHECK status p/ incluir 'cancelado'
  join(migrations, '072_permissions_templates_overrides.sql'), // P2: permissões templates+overrides
  join(migrations, '084_erp_integration_hub_operational_core.sql'), // E3.7B: ERP persistent outbox + external identity
  join(migrations, '087_auth_sessions_per_client_idle.sql'), // R1B-B: server-authoritative per-client session idle
  join(migrations, '154_restaurar_template_anterior_guardando_ultimo_admin.sql'), // M1/#918: restauração sob advisory lock (não aplicada em produção)
];

const client = new pg.Client({ connectionString: CONN });
await client.connect();
try {
  for (const f of arquivos) {
    const sql = readFileSync(f, 'utf8');
    process.stdout.write(`→ aplicando ${f.split(/[\\/]/).pop()} ... `);
    await client.query(sql);
    console.log('ok');
  }
  console.log('Schema de teste aplicado (pré-bootstrap + 058 + 060 + 061 + 062 + 064 + 065 + 066 + 067 + 068 + 069 + 070 + 071 + 072 + 084 + 087 + 154).');
} finally {
  await client.end();
}
