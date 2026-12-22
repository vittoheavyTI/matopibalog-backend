'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  TEMPLATE_KEYS, TEMPLATE_META, TEMPLATE_BASELINE_ALLOW, UI_ENABLED_TEMPLATE_KEYS,
} = require('../services/permissions/permissionRegistry');

test('etapa 1: perfis existentes habilitados na UI', () => {
  for (const k of ['gerente_filial', 'gerente_regional', 'gerente_nacional', 'embarcador', 'comercial']) {
    assert.ok(UI_ENABLED_TEMPLATE_KEYS.includes(k), `${k} habilitado`);
    assert.ok(TEMPLATE_META[k], `${k} tem metadados`);
    assert.ok(Array.isArray(TEMPLATE_BASELINE_ALLOW[k]), `${k} tem baseline`);
  }
});

test('comercial: fecha frete sem administração/financeiro/usuários', () => {
  const c = TEMPLATE_BASELINE_ALLOW[TEMPLATE_KEYS.COMERCIAL];
  for (const k of ['freight.view', 'freight.create', 'freight.manage', 'documents.view']) {
    assert.ok(c.includes(k), k);
  }
  for (const k of ['permissions.manage', 'users.manage', 'company.settings.manage',
    'finance.operational.manage', 'fleet.delete', 'campaign.dispatch_respond']) {
    assert.ok(!c.includes(k), `sem ${k}`);
  }
});

test('embarcador: identidade externa, baseline interno vazio (sem vazar fretes da empresa)', () => {
  const e = TEMPLATE_BASELINE_ALLOW[TEMPLATE_KEYS.EMBARCADOR];
  // freight.view aqui fazia um vínculo legado/de teste em `usuarios`
  // listar todos os fretes da empresa no Gerenciamento de Fretes.
  assert.deepEqual([...e], []);
});

test('migration 094 paridade com baseline comercial', () => {
  const sql = fs.readFileSync(
    path.join(__dirname, '..', 'migrations', '094_perfil_comercial_mesa_frete.sql'), 'utf8');
  assert.match(sql, /ensure_comercial_template_for_empresa/);
  // Chaves finance.tax.* nasceram depois, seedadas pela migration 096.
  const sql096 = fs.readFileSync(
    path.join(__dirname, '..', 'migrations', '096_reforma_tributaria_preparo.sql'), 'utf8');
  // Chaves shipper_portal.* seedadas pela migration 097.
  const sql097 = fs.readFileSync(
    path.join(__dirname, '..', 'migrations', '097_portal_embarcador_permissoes_provisionamento.sql'), 'utf8');
  for (const chave of TEMPLATE_BASELINE_ALLOW[TEMPLATE_KEYS.COMERCIAL]) {
    const fonte = chave.startsWith('finance.tax.') ? sql096 : chave.startsWith('shipper_portal.') ? sql097 : sql;
    assert.ok(fonte.includes(`'${chave}'`), `migration sem ${chave}`);
  }
});

test('gerentes filial/regional/nacional: paridade operacional com gerente de frota', () => {
  const frota = TEMPLATE_BASELINE_ALLOW[TEMPLATE_KEYS.GERENTE_FROTA];
  for (const k of [TEMPLATE_KEYS.GERENTE_FILIAL, TEMPLATE_KEYS.GERENTE_REGIONAL, TEMPLATE_KEYS.GERENTE_NACIONAL]) {
    const b = TEMPLATE_BASELINE_ALLOW[k];
    for (const chave of frota) assert.ok(b.includes(chave), `${k} sem ${chave}`);
    for (const chave of ['users.view', 'users.manage', 'permissions.manage', 'finance.operational.manage', 'reports.financial.view']) {
      assert.ok(!b.includes(chave), `${k} nao deve ter ${chave}`);
    }
  }
});

test('migration 105 paridade com baseline dos gerentes', () => {
  const sql = fs.readFileSync(
    path.join(__dirname, '..', 'migrations', '105_gerentes_paridade_operacional.sql'), 'utf8');
  assert.match(sql, /ON CONFLICT \(template_id, permission_key\) DO NOTHING/);
  // audit.view nasceu depois, seedada pela migration 106.
  const sql106 = fs.readFileSync(
    path.join(__dirname, '..', 'migrations', '106_audit_view_financeiro_drivers.sql'), 'utf8');
  for (const k of [TEMPLATE_KEYS.GERENTE_FILIAL, TEMPLATE_KEYS.GERENTE_REGIONAL, TEMPLATE_KEYS.GERENTE_NACIONAL]) {
    for (const chave of TEMPLATE_BASELINE_ALLOW[k]) {
      const fonte = chave === 'audit.view' ? sql106 : sql;
      assert.ok(fonte.includes(`('${k}', '${chave}')`), `migration sem ${k}/${chave}`);
    }
  }
});

test('migration 106: audit.view p/ admin/gestor/gerentes e drivers.view do financeiro', () => {
  const sql = fs.readFileSync(
    path.join(__dirname, '..', 'migrations', '106_audit_view_financeiro_drivers.sql'), 'utf8');
  assert.match(sql, /ON CONFLICT \(template_id, permission_key\) DO NOTHING/);
  for (const k of ['administrador', 'gestor', 'gerente_frota', 'gerente_filial', 'gerente_regional', 'gerente_nacional']) {
    assert.ok(sql.includes(`('${k}', 'audit.view')`), `106 sem audit.view/${k}`);
    assert.ok(TEMPLATE_BASELINE_ALLOW[k].includes('audit.view'), `baseline sem audit.view/${k}`);
  }
  for (const k of ['operador', 'financeiro', 'comercial', 'embarcador', 'motorista']) {
    assert.ok(!sql.includes(`('${k}', 'audit.view')`), `106 nao deve dar audit.view/${k}`);
    assert.ok(!TEMPLATE_BASELINE_ALLOW[k].includes('audit.view'), `baseline nao deve ter audit.view/${k}`);
  }
  assert.ok(sql.includes("('financeiro', 'drivers.view')"));
  assert.ok(TEMPLATE_BASELINE_ALLOW[TEMPLATE_KEYS.FINANCEIRO].includes('drivers.view'));
  // Paridade total: toda chave baseline vigente está na RPC da 106 —
  // exceto o analista_suporte (Lote 7), seedado pela migration 109.
  const sql109 = fs.readFileSync(
    path.join(__dirname, '..', 'migrations', '109_tickets_sla.sql'), 'utf8');
  // conversations.* seedada pela migration 116 (baseline + analista).
  const sql116 = fs.readFileSync(
    path.join(__dirname, '..', 'migrations', '116_conversas_whatsapp_fundacao.sql'), 'utf8');
  const sql120 = fs.readFileSync(
    path.join(__dirname, '..', 'migrations', '120_hierarquia_suporte_ti.sql'), 'utf8');
  // compliance.* (Integridade Operacional) seedada pela migration 147.
  const sql147 = fs.readFileSync(
    path.join(__dirname, '..', 'migrations', '147_integridade_operacional_casos.sql'), 'utf8');
  const hierarquia = ['analista_junior_suporte_ti', 'analista_pleno_suporte_ti', 'analista_senior_gerente_suporte_ti'];
  for (const [k, chaves] of Object.entries(TEMPLATE_BASELINE_ALLOW)) {
    for (const chave of chaves) {
      const legadoNovo = k === 'analista_suporte' && ['tickets.view_new', 'support.ranking.view'].includes(chave);
      const fonte = hierarquia.includes(k) ? sql120
        : legadoNovo ? sql120.replaceAll('analista_pleno_suporte_ti', 'analista_suporte')
          : chave.startsWith('compliance.') ? sql147
            : chave.startsWith('conversations.') ? sql116 : k === 'analista_suporte' ? sql109 : sql;
      assert.ok(fonte.includes(`('${k}', '${chave}')`) || (k === 'analista_suporte' && chave === 'conversations.support' && fonte.includes("'conversations.support'")), `seed sem ${k}/${chave}`);
    }
  }
});
