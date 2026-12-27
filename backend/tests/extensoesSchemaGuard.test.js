'use strict';

// Guard A+C (decisão de Jordão, 2026-12-27; PR #917 / migration 153):
// extensão nova NUNCA nasce em `public` — convenção obrigatória
//   CREATE EXTENSION IF NOT EXISTS <nome> WITH SCHEMA extensions;
// Motivo: no Supabase a maioria das extensões é criada como
// `supabase_admin` mesmo rodando como `postgres`, e os default privileges
// desse owner em `public` concedem ALL/EXECUTE a anon/authenticated no
// nascimento (E3, leitura viva 2026-12-27). Em `extensions` o default dele
// concede só a `postgres`. A sessão de Jordão não tem membership em
// `supabase_admin` (reservada; revoke global = alternativa B, NÃO escolhida,
// só via Supabase Support), logo prevenção + detecção é o controle.
//
// Escopo do guard (estático, roda no backend-ci via `node --test tests/*.test.js`):
// varre backend/migrations/*.sql e backend/sql/*.sql. Bloqueia:
//   1. CREATE EXTENSION sem SCHEMA, ou com SCHEMA != extensions;
//   2. ALTER EXTENSION ... SET SCHEMA public (vetor de retorno);
//   3. ocorrência nova além do legado congelado abaixo.
// Legado: 26 migrations já existentes criam pgcrypto sem schema. Não são
// reescritas (histórico aplicado; em produção o IF NOT EXISTS é no-op se a
// extensão já existe em extensions — confirmar via pg_extension no pré-voo).
// A allowlist é por arquivo+contagem: arquivo legado que ganhar outra
// ocorrência, sumir ou for corrigido quebra o teste até a lista ser
// atualizada no mesmo PR (governança, não esquecimento silencioso).
// Exceção futura (extensão não-relocável / schema próprio da plataforma):
// exige decisão registrada de Jordão e entrada explícita aqui — nunca
// contornar apagando o guard.
// Limites declarados: não enxerga Dashboard/SQL Editor manual, DDL montado
// por concatenação de strings, nem instalação pela plataforma; isso é
// coberto pela consulta de monitoramento em docs/DB_DEFAULT_PRIVILEGES_153.md
// (detecção pós-fato, execução somente leitura fora do CI).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// Legado congelado em 2026-12-27 (base 81b13036): 1x pgcrypto sem schema
// por arquivo. As conformes 061/068/084/085 (WITH SCHEMA extensions)
// não entram aqui.
const LEGADO_CONGELADO = {
  '014_create_termos_aceites.sql': 1,
  '020_create_push_tokens.sql': 1,
  '024_add_asaas_webhook_events_and_suspension_metadata.sql': 1,
  '026_create_frete_documentos.sql': 1,
  '048_create_frete_epod.sql': 1,
  '049_create_frete_ocorrencias.sql': 1,
  '073_documents_foundation_security_web.sql': 1,
  '074_fleet_foundation.sql': 1,
  '075_fleet_operational_closure.sql': 1,
  '076_operation_campaign_foundation.sql': 1,
  '078_operation_campaign_materialization.sql': 1,
  '079_dispatch_v1_atomic_offers.sql': 1,
  '080_shipper_portal_foundation.sql': 1,
  '081_shipper_portal_b_revision_documents.sql': 1,
  '090_central_pendencias.sql': 1,
  '091_central_pendencias_sla_config.sql': 1,
  '092_operator_audit_global.sql': 1,
  '095_dashboard_layouts.sql': 1,
  '096_reforma_tributaria_preparo.sql': 1,
  '099_reparo_096_baselines.sql': 1,
  '102_observabilidade_incidentes.sql': 1,
  '112_auth_monitoramento.sql': 1,
  '113_ai_custos_quotas.sql': 1,
  '129_chamada_frete_uber.sql': 1,
  '135_mapa_vivo_estradas_agro.sql': 1,
  '136_offline_anti_fraude.sql': 1,
};

// Remove comentários SQL preservando linhas/colunas (troca por espaços),
// para menção em comentário não virar falso positivo. Strings são mantidas:
// DDL dinâmico literal (EXECUTE 'CREATE EXTENSION ...') continua detectado.
function semComentarios(sql) {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/--[^\n]*/g, (m) => ' '.repeat(m.length));
}

function linhaDe(texto, indice) {
  return texto.slice(0, indice).split('\n').length;
}

// Retorna ocorrências: { extensao, schema|null, linha, conforme }
function ocorrenciasCreateExtension(sql) {
  const limpo = semComentarios(sql);
  const re = /create\s+extension\s+(?:if\s+not\s+exists\s+)?(?:"([^"]+)"|([a-zA-Z_][\w$]*))\s*([^;]*)/gi;
  const achados = [];
  let m;
  while ((m = re.exec(limpo)) !== null) {
    const extensao = (m[1] || m[2]).toLowerCase();
    const cauda = m[3] || '';
    const sm = cauda.match(/(?:with\s+)?schema\s+(?:"([^"]+)"|([a-zA-Z_][\w$]*))/i);
    const schema = sm ? (sm[1] || sm[2]).toLowerCase() : null;
    achados.push({
      extensao,
      schema,
      linha: linhaDe(limpo, m.index),
      conforme: schema === 'extensions',
    });
  }
  return achados;
}

function ocorrenciasAlterParaPublic(sql) {
  const limpo = semComentarios(sql);
  const re = /alter\s+extension\s+(?:"([^"]+)"|([a-zA-Z_][\w$]*))[^;]*?\bset\s+schema\s+(?:"public"|public)\b/gi;
  const achados = [];
  let m;
  while ((m = re.exec(limpo)) !== null) {
    achados.push({ extensao: (m[1] || m[2]).toLowerCase(), linha: linhaDe(limpo, m.index) });
  }
  return achados;
}

// Varre um diretório de .sql; devolve lista de violações (strings).
function varrerDiretorio(dir, rotulo, legado) {
  const violacoes = [];
  if (!fs.existsSync(dir)) return violacoes;
  const arquivos = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
  for (const arquivo of arquivos) {
    const sql = fs.readFileSync(path.join(dir, arquivo), 'utf8');
    const naoConformes = ocorrenciasCreateExtension(sql).filter((o) => !o.conforme);
    const permitido = legado[arquivo] || 0;
    naoConformes.forEach((o, i) => {
      if (i < permitido) return; // legado congelado, contagem exata
      violacoes.push(
        `${rotulo}/${arquivo}:${o.linha} CREATE EXTENSION ${o.extensao} ` +
        (o.schema ? `com SCHEMA ${o.schema}` : 'sem SCHEMA') +
        ' — use WITH SCHEMA extensions (guard A+C, docs/DB_DEFAULT_PRIVILEGES_153.md)');
    });
    for (const o of ocorrenciasAlterParaPublic(sql)) {
      violacoes.push(
        `${rotulo}/${arquivo}:${o.linha} ALTER EXTENSION ${o.extensao} SET SCHEMA public` +
        ' — proibido pelo guard A+C');
    }
  }
  return violacoes;
}

test('guard extensões: conforme passa (quoted, multilinha, CASCADE, sem WITH)', () => {
  for (const sql of [
    'CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;',
    'create extension if not exists "pg_trgm"\n  with schema "extensions" cascade;',
    'CREATE EXTENSION pgcrypto SCHEMA extensions VERSION \'1.3\';',
    '-- CREATE EXTENSION pgcrypto; (só comentário)\nSELECT 1;',
    '/* CREATE EXTENSION x; */ SELECT 1;',
  ]) {
    assert.deepEqual(
      ocorrenciasCreateExtension(sql).filter((o) => !o.conforme), [], sql);
  }
});

test('guard extensões: sem schema / public / outro schema bloqueia', () => {
  for (const [sql, schema] of [
    ['CREATE EXTENSION IF NOT EXISTS pgcrypto;', null],
    ['CREATE EXTENSION IF NOT EXISTS "pgcrypto";', null],
    ['CREATE EXTENSION postgis WITH SCHEMA public;', 'public'],
    ['CREATE EXTENSION pg_cron WITH SCHEMA cron;', 'cron'],
    ["DO $$ BEGIN EXECUTE 'CREATE EXTENSION hstore'; END $$;", null],
  ]) {
    const achados = ocorrenciasCreateExtension(sql);
    assert.equal(achados.length, 1, sql);
    assert.equal(achados[0].schema, schema, sql);
    assert.equal(achados[0].conforme, false, sql);
  }
});

test('guard extensões: ALTER EXTENSION SET SCHEMA public bloqueia', () => {
  assert.equal(
    ocorrenciasAlterParaPublic('ALTER EXTENSION pgcrypto SET SCHEMA public;').length, 1);
  assert.equal(
    ocorrenciasAlterParaPublic('ALTER EXTENSION pgcrypto SET SCHEMA extensions;').length, 0);
});

test('guard extensões: repo real sem violação nova e legado congelado íntegro', () => {
  const backend = path.join(__dirname, '..');
  const migrations = path.join(backend, 'migrations');

  // Allowlist não pode apodrecer: todo arquivo legado existe e mantém
  // exatamente a contagem congelada de ocorrências não conformes.
  for (const [arquivo, esperado] of Object.entries(LEGADO_CONGELADO)) {
    const caminho = path.join(migrations, arquivo);
    assert.ok(fs.existsSync(caminho),
      `legado congelado sumiu/renomeou: ${arquivo} — atualize LEGADO_CONGELADO no mesmo PR`);
    const naoConformes = ocorrenciasCreateExtension(
      fs.readFileSync(caminho, 'utf8')).filter((o) => !o.conforme).length;
    assert.equal(naoConformes, esperado,
      `${arquivo}: ${naoConformes} ocorrência(s) não conforme(s), congelado=${esperado} ` +
      '— se corrigiu p/ WITH SCHEMA extensions, remova a entrada no mesmo PR');
  }

  const violacoes = [
    ...varrerDiretorio(migrations, 'backend/migrations', LEGADO_CONGELADO),
    ...varrerDiretorio(path.join(backend, 'sql'), 'backend/sql', {}),
  ];
  assert.deepEqual(violacoes, [],
    'extensão fora de `extensions` reabre o nascimento amplo de supabase_admin em public:\n' +
    violacoes.join('\n'));
});

module.exports = { ocorrenciasCreateExtension, ocorrenciasAlterParaPublic, varrerDiretorio, LEGADO_CONGELADO };
