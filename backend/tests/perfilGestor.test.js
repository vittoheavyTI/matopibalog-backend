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
test('gestor: todas as chaves do tenant, exceto a resposta do motorista', () => {
  const gestor = TEMPLATE_BASELINE_ALLOW[TEMPLATE_KEYS.GESTOR];
  assert.ok(gestor, 'baseline do gestor existe');
  const faltam = PERMISSION_KEYS.filter((k) => !gestor.includes(k));
  // Lote 7: chaves de suporte (fila de todas as empresas) são do analista/
  // super-admin — gestor da empresa não as recebe.
  assert.deepEqual(faltam, [
    'campaign.dispatch_respond',
    'tickets.view_all', 'tickets.view_new', 'tickets.view_team', 'tickets.assign',
    'support.ranking.view', 'support.feedback.validate', 'support.team.manage', 'tickets.pause_sla',
    'conversations.campaigns.manage', 'conversations.support', 'support.impersonate_audited',
  ]);
  // Mesmo conjunto do Administrador; a diferença é a autoridade de
  // plataforma, que nenhum dos dois templates concede.
  assert.deepEqual([...gestor].sort(), [...TEMPLATE_BASELINE_ALLOW[TEMPLATE_KEYS.ADMINISTRADOR]].sort());
  assert.ok(UI_ENABLED_TEMPLATE_KEYS.includes(TEMPLATE_KEYS.GESTOR));
  assert.match(TEMPLATE_META[TEMPLATE_KEYS.GESTOR].descricao, /sem acesso de super-administrador/);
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
  for (const chave of TEMPLATE_BASELINE_ALLOW[TEMPLATE_KEYS.GESTOR]) {
    const fonte = chave.startsWith('finance.tax.') ? sql096
      : chave.startsWith('shipper_portal.') ? sql097
      : chave === 'audit.view' ? sql106
      : chave.startsWith('conversations.') ? sql116 : sql;
    assert.ok(fonte.includes(`'${chave}'`), `migration sem ${chave}`);
  }
});
