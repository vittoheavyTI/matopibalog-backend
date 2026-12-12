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
    assert.ok(TEMPLATE_BASELINE_ALLOW[k]?.length, `${k} tem baseline`);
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

test('embarcador interno: fronteira sem criação direta nem financeiro', () => {
  const e = TEMPLATE_BASELINE_ALLOW[TEMPLATE_KEYS.EMBARCADOR];
  assert.ok(e.includes('freight.view'));
  for (const k of ['freight.create', 'freight.manage', 'finance.operational.view', 'users.view']) {
    assert.ok(!e.includes(k), `sem ${k}`);
  }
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
