'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  PERMISSION_KEYS, TEMPLATE_KEYS, TEMPLATE_META, TEMPLATE_BASELINE_ALLOW,
  UI_ENABLED_TEMPLATE_KEYS,
} = require('../services/permissions/permissionRegistry');

// Gestor da Empresa (2026-12-11): todas as permissões da empresa, menos a
// parte de super-admin. Super-admin é flag de plataforma (is_super_admin),
// fora do catálogo — nenhum template a concede.
test('gestor: aprova/comanda operação, sem administração nem governança', () => {
  const gestor = TEMPLATE_BASELINE_ALLOW[TEMPLATE_KEYS.GESTOR];
  assert.ok(gestor, 'baseline do gestor existe');
  for (const chave of ['launch.approve', 'freight.manage', 'fleet.manage', 'drivers.manage']) {
    assert.ok(gestor.includes(chave), `gestor precisa de ${chave}`);
  }
  for (const chave of [
    'company.settings.manage', 'users.manage', 'permissions.manage',
    'fleet.delete', 'finance.operational.manage', 'finance.tax.view',
    'finance.tax.manage', 'finance.saas.view', 'shipper_portal.manage',
    'estrutura_operacional.gerenciar', 'integracoes_erp.gerenciar',
    'acesso_corporativo_sso.gerenciar', 'campaign.dispatch_respond',
  ]) {
    assert.ok(!gestor.includes(chave), `gestor não pode ter ${chave}`);
  }
  assert.notDeepEqual([...gestor].sort(), [...TEMPLATE_BASELINE_ALLOW[TEMPLATE_KEYS.ADMINISTRADOR]].sort());
  assert.ok(UI_ENABLED_TEMPLATE_KEYS.includes(TEMPLATE_KEYS.GESTOR));
  assert.match(TEMPLATE_META[TEMPLATE_KEYS.GESTOR].descricao, /Sem administração de usuários/);
  const comercial = TEMPLATE_BASELINE_ALLOW[TEMPLATE_KEYS.COMERCIAL];
  for (const chave of ['users.view', 'users.manage', 'permissions.manage',
    'finance.operational.view', 'finance.tax.view', 'finance.saas.view', 'launch.approve']) {
    assert.ok(!comercial.includes(chave), `comercial não pode ter ${chave}`);
  }
});

test('gestor: migration 093 provisiona sem tocar is_super_admin', () => {
  const sql = fs.readFileSync(
    path.join(__dirname, '..', 'migrations', '093_perfil_gestor_empresa.sql'), 'utf8');
  assert.match(sql, /ensure_gestor_template_for_empresa/);
  assert.match(sql, /'gestor', 'Gestor da Empresa'/);
  assert.doesNotMatch(sql, /UPDATE[^;]*is_super_admin\s*=\s*true/i);
  assert.doesNotMatch(sql, /campaign\.dispatch_respond'/);
  // Todas as chaves do baseline aparecem na migration (paridade registro/SQL).
  // Chaves finance.tax.* nasceram depois, seedadas pela migration 096.
  const sql096 = fs.readFileSync(
    path.join(__dirname, '..', 'migrations', '096_reforma_tributaria_preparo.sql'), 'utf8');
  // Chaves shipper_portal.* seedadas pela migration 097.
  const sql097 = fs.readFileSync(
    path.join(__dirname, '..', 'migrations', '097_portal_embarcador_permissoes_provisionamento.sql'), 'utf8');
  // audit.view nasceu depois, seedada pela migration 106.
  const sql106 = fs.readFileSync(
    path.join(__dirname, '..', 'migrations', '106_audit_view_financeiro_drivers.sql'), 'utf8');
  // conversations.* nasceu depois, seedada pela migration 116.
  const sql116 = fs.readFileSync(
    path.join(__dirname, '..', 'migrations', '116_conversas_whatsapp_fundacao.sql'), 'utf8');
  const sql147 = fs.readFileSync(
    path.join(__dirname, '..', 'migrations', '147_integridade_operacional_casos.sql'), 'utf8');
  for (const chave of TEMPLATE_BASELINE_ALLOW[TEMPLATE_KEYS.GESTOR]) {
    const fonte = chave.startsWith('finance.tax.') ? sql096
      : chave.startsWith('shipper_portal.') ? sql097
      : chave === 'audit.view' ? sql106
      : chave.startsWith('conversations.') ? sql116
      : chave.startsWith('compliance.') ? sql147 : sql;
    assert.ok(fonte.includes(`'${chave}'`), `migration sem ${chave}`);
  }
});
