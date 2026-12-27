// Monitoramento agendado do resíduo supabase_admin (decisão A+C, PR #917 /
// migration 153) — PREPARADO, NÃO ATIVADO.
//
// O que é: guard somente leitura que detecta (a) objeto de supabase_admin
// nascendo em public, (b) extensão fora de extensions/pg_catalog e
// (c) drift dos default privileges (pg_default_acl) de postgres/
// supabase_admin em public/global. Desenho completo (frequência, onde
// roda, alerta, baseline, gates de ativação):
// docs/DB_DEFAULT_PRIVILEGES_153.md, seção "Monitoramento agendado".
//
// O que NÃO é: não remedia (REVOKE de não-dono é no-op), não cria
// role/secret/cron e não lê produção por conta própria. Host Supabase é
// RECUSADO salvo MONITOR_153_PRODUCAO_AUTORIZADO=gate-jordao-153 — a env
// sozinha não é autorização: ela só deve ser definida depois do gate de
// Jordão (onde roda, frequência, canal de alerta, role dedicada e
// baseline arquivada). Nunca usar service_role/postgres: catálogo é
// legível por qualquer role com CONNECT; a role do monitor não precisa
// de grant em tabela nenhuma.
//
// Uso (isolado/local):  DATABASE_URL=postgres://... node \
//   backend/scripts/reliability/monitor_supabase_admin_defaults.mjs
// Env opcional: MONITOR_153_BASELINE_SHA256=<hash arquivado do pré-voo>
// Exit: 0 sem crítico/drift · 2 crítico ou drift · 3 recusado/sem config.

import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const CONSULTAS = {
  // Default privileges que concedem nascimento a PUBLIC/anon/authenticated.
  defaults: `
    SELECT pg_get_userbyid(d.defaclrole) AS owner,
           coalesce(n.nspname, '(global)') AS escopo,
           d.defaclobjtype AS tipo,
           CASE WHEN a.grantee = 0 THEN 'PUBLIC'
                ELSE pg_get_userbyid(a.grantee) END AS grantee,
           a.privilege_type AS privilegio,
           a.is_grantable AS com_grant_option
    FROM pg_default_acl d
    LEFT JOIN pg_namespace n ON n.oid = d.defaclnamespace
    CROSS JOIN aclexplode(d.defaclacl) a
    -- public: qualquer owner (objeto futuro nasce amplo seja quem criar);
    -- global: só postgres/supabase_admin (regra global de role interna da
    -- plataforma não é, por si, exposição em public).
    WHERE (n.nspname = 'public'
           OR (d.defaclnamespace = 0
               AND pg_get_userbyid(d.defaclrole) IN ('postgres', 'supabase_admin')))
      AND (a.grantee = 0
           OR pg_get_userbyid(a.grantee) IN ('anon', 'authenticated'))
    ORDER BY 1, 2, 3, 4, 5`,
  objetosSupabaseAdminPublic: `
    SELECT 'relacao' AS tipo, c.relname AS objeto, c.relkind::text AS detalhe
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND pg_get_userbyid(c.relowner) = 'supabase_admin'
    UNION ALL
    SELECT 'funcao', p.proname, pg_get_function_identity_arguments(p.oid)
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND pg_get_userbyid(p.proowner) = 'supabase_admin'
    UNION ALL
    SELECT 'tipo', t.typname, t.typtype::text
    FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
    WHERE n.nspname = 'public'
      AND pg_get_userbyid(t.typowner) = 'supabase_admin'
      AND t.typtype IN ('e', 'd', 'r', 'm')
    ORDER BY 1, 2, 3`,
  extensoesFora: `
    SELECT e.extname AS extensao, n.nspname AS schema_extensao,
           pg_get_userbyid(e.extowner) AS owner
    FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace
    WHERE n.nspname NOT IN ('extensions', 'pg_catalog')
    ORDER BY 1`,
};

export function hostSupabase(url) {
  return /supabase\.co|pooler\.supabase/.test(url || '');
}

// Hash canônico do retrato (defaults + objetos + extensões), p/ baseline
// arquivada e deduplicação de alerta: mesmo hash = mesmo estado = silêncio.
function canonizar(valor) {
  if (Array.isArray(valor)) return valor.map(canonizar);
  if (valor && typeof valor === 'object') {
    return Object.fromEntries(
      Object.keys(valor).sort().map((k) => [k, canonizar(valor[k])]));
  }
  return valor;
}

export function hashRetrato(retrato) {
  return createHash('sha256')
    .update(JSON.stringify(canonizar(retrato))).digest('hex');
}

// Avaliação pura (testável sem banco):
// - crítico: objeto de supabase_admin em public ou extensão fora de
//   extensions (resíduo materializado — escalar, nunca remediar daqui);
// - crítico: default de postgres concedendo a PUBLIC/anon/authenticated
//   em public (ou global de tabelas/sequências) — pós-153 isso é
//   regressão; pré-153 é o estado conhecido e entra na baseline;
// - aviso conhecido: defaults amplos de supabase_admin (resíduo A+C
//   declarado) — só vira alerta se o hash divergir da baseline arquivada.
export function avaliar(retrato, baselineSha256 = null) {
  const criticos = [];
  const avisos = [];
  for (const o of retrato.objetosSupabaseAdminPublic) {
    criticos.push(
      `objeto de supabase_admin em public: ${o.tipo} ${o.objeto} (${o.detalhe})`);
  }
  for (const e of retrato.extensoesFora) {
    criticos.push(
      `extensão fora de extensions: ${e.extensao} em ${e.schema_extensao} (owner ${e.owner})`);
  }
  const hash = hashRetrato(retrato);
  const drift = baselineSha256 !== null && baselineSha256 !== hash;
  // Retrato idêntico à baseline arquivada = estado conhecido (inclusive
  // defaults de postgres pré-153): sem alerta repetido. Objeto de
  // supabase_admin/extensão fora continuam críticos mesmo na baseline —
  // baseline não legitima resíduo materializado.
  const conhecido = baselineSha256 !== null && !drift;
  for (const d of retrato.defaults) {
    const linha = `default ${d.owner}/${d.escopo}/${d.tipo} -> ${d.grantee} ${d.privilegio}`;
    if (d.owner !== 'supabase_admin' && !conhecido) criticos.push(linha);
    else avisos.push(`${linha} (conhecido/declarado, A+C)`);
  }
  if (drift) {
    criticos.push(
      `drift vs baseline arquivada: hash atual ${hash} != baseline ${baselineSha256}`);
  }
  return { criticos, avisos, hash, drift, ok: criticos.length === 0 };
}

export async function coletar(client) {
  // Somente leitura de verdade: transação READ ONLY + timeouts curtos.
  await client.query('BEGIN TRANSACTION READ ONLY');
  try {
    await client.query("SET LOCAL statement_timeout = '5s'");
    await client.query("SET LOCAL lock_timeout = '1s'");
    const retrato = {};
    for (const [nome, sql] of Object.entries(CONSULTAS)) {
      retrato[nome] = (await client.query(sql)).rows;
    }
    await client.query('ROLLBACK');
    return retrato;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  }
}

const isMain = process.argv[1]
  && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isMain) {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error('sem DATABASE_URL — monitoramento não ativado (gate de Jordão)');
    process.exit(3);
  }
  if (hostSupabase(url)
      && process.env.MONITOR_153_PRODUCAO_AUTORIZADO !== 'gate-jordao-153') {
    console.error(
      'host Supabase recusado: leitura de produção exige gate de Jordão '
      + '(docs/DB_DEFAULT_PRIVILEGES_153.md, "Monitoramento agendado")');
    process.exit(3);
  }
  const { default: pg } = await import('pg');
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const retrato = await coletar(client);
    const r = avaliar(retrato, process.env.MONITOR_153_BASELINE_SHA256 || null);
    console.log(JSON.stringify({ hash: r.hash, ...r, retrato }, null, 2));
    process.exit(r.ok ? 0 : 2);
  } finally {
    await client.end().catch(() => {});
  }
}
