'use strict';

// Vazamento auditado (2026-12-17): super-admin/analista ancorados na mesma
// empresa apareciam para o cliente em Usuários/Perfis e podiam ser editados,
// excluídos ou ter o perfil trocado por não-super-admin. Este teste trava a
// classificação da plataforma e a presença das guardas nas superfícies de
// gestão. Não implementa hierarquia nova de suporte.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
  templateEhPlataforma,
  usuarioEhPlataforma,
  idsUsuariosPlataforma,
  idsTemplatesPlataforma,
} = require('../services/permissions/platformUsers');
const { PLATFORM_ONLY_KEYS } = require('../services/permissions/permissionRegistry');

const ler = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

test('usuários da plataforma invisíveis e intocáveis para cliente', async () => {
  assert.ok(PLATFORM_ONLY_KEYS.includes('tickets.view_all'));
  assert.ok(PLATFORM_ONLY_KEYS.includes('conversations.support'));
  assert.ok(PLATFORM_ONLY_KEYS.includes('support.team.manage'));

  // Classificação pura.
  assert.equal(usuarioEhPlataforma({ usuario: { id: 'a', is_super_admin: true } }), true, 'super-admin é plataforma');
  assert.equal(
    usuarioEhPlataforma({ usuario: { id: 'b' }, template: { stable_key: 'analista_suporte' } }),
    true,
    'analista por template é plataforma',
  );
  assert.equal(
    usuarioEhPlataforma({ usuario: { id: 'c' }, template: { stable_key: 'administrador' }, templatePermissionKeys: ['tickets.assign'] }),
    true,
    'template comum concedendo chave da plataforma é plataforma',
  );
  assert.equal(
    usuarioEhPlataforma({
      usuario: { id: 'd', empresa_id: 'emp-1' },
      overrides: [{ empresa_id: 'emp-1', permission_key: 'support.impersonate_audited', effect: 'allow' }],
    }),
    true,
    'override allow da plataforma é plataforma',
  );
  assert.equal(
    usuarioEhPlataforma({
      usuario: { id: 'e', empresa_id: 'emp-1' },
      overrides: [{ empresa_id: 'emp-2', permission_key: 'tickets.view_all', effect: 'allow' }],
    }),
    false,
    'override de outra empresa não classifica nesta empresa',
  );
  assert.equal(
    usuarioEhPlataforma({
      usuario: { id: 'f', empresa_id: 'emp-1', is_super_admin: false },
      template: { stable_key: 'administrador' },
      templatePermissionKeys: ['users.manage', 'permissions.manage'],
      overrides: [{ empresa_id: 'emp-1', permission_key: 'tickets.view_all', effect: 'deny' }],
    }),
    false,
    'administrador do cliente continua visível',
  );
  assert.equal(templateEhPlataforma({ stable_key: 'analista_suporte' }), true);
  assert.equal(templateEhPlataforma({ stable_key: 'analista_junior_suporte_ti' }), true);
  assert.equal(templateEhPlataforma({ stable_key: 'analista_pleno_suporte_ti' }), true);
  assert.equal(templateEhPlataforma({ stable_key: 'analista_senior_gerente_suporte_ti' }), true);
  assert.equal(templateEhPlataforma({ stable_key: 'gestor_frota' }, ['users.view']), false);
  assert.deepEqual(
    [...idsTemplatesPlataforma(
      [{ id: 't1', stable_key: 'analista_suporte' }, { id: 't2', stable_key: 'custom' }, { id: 't3', stable_key: 'operador' }],
      [{ template_id: 't2', permission_key: 'tickets.pause_sla', allowed: true }],
    )].sort(),
    ['t1', 't2'],
  );

  // Classificação em lote com Supabase fake (só leitura encadeável).
  const tabelas = {
    permission_templates: [
      { id: 'tpl-analista', stable_key: 'analista_suporte' },
      { id: 'tpl-admin', stable_key: 'administrador' },
      { id: 'tpl-custom', stable_key: 'custom' },
    ],
    permission_template_permissions: [
      { template_id: 'tpl-custom', permission_key: 'conversations.support', allowed: true },
    ],
    user_permission_overrides: [
      { usuario_id: 'u-override', empresa_id: 'emp-1', permission_key: 'tickets.view_all', effect: 'allow' },
    ],
  };
  const fakeSupabase = {
    from(tabela) {
      const filtros = [];
      const query = {
        select() { return query; },
        in(coluna, valores) { filtros.push((row) => valores.includes(row[coluna])); return query; },
        eq(coluna, valor) { filtros.push((row) => row[coluna] === valor); return query; },
        then(resolve, reject) {
          const data = (tabelas[tabela] || []).filter((row) => filtros.every((f) => f(row)));
          return Promise.resolve({ data, error: null }).then(resolve, reject);
        },
      };
      return query;
    },
  };
  const ids = await idsUsuariosPlataforma(fakeSupabase, [
    { id: 'u-super', empresa_id: 'emp-1', is_super_admin: true, permission_template_id: 'tpl-admin' },
    { id: 'u-analista', empresa_id: 'emp-1', is_super_admin: false, permission_template_id: 'tpl-analista' },
    { id: 'u-custom', empresa_id: 'emp-1', is_super_admin: false, permission_template_id: 'tpl-custom' },
    { id: 'u-override', empresa_id: 'emp-1', is_super_admin: false, permission_template_id: 'tpl-admin' },
    { id: 'u-cliente', empresa_id: 'emp-1', is_super_admin: false, permission_template_id: 'tpl-admin' },
  ]);
  assert.deepEqual([...ids].sort(), ['u-analista', 'u-custom', 'u-override', 'u-super']);

  // Guardas nas superfícies de gestão (regressão de remoção acidental).
  const admin = ler('controllers/adminController.js');
  const permissoes = ler('controllers/permissionsController.js');
  const operacional = ler('controllers/operacionalController.js');
  const termos = ler('controllers/adminTermosController.js');

  for (const trecho of [
    'idsUsuariosPlataforma(supabase, usuariosDb || [])',
    'alvoPlataformaParaCliente(req, pertence)',
    'alvoPlataformaParaCliente(req, alvo)',
    'alvoPlataformaParaCliente(req, jaExiste)',
    'filtrarMotoristasPlataforma(req, data || [])',
  ]) {
    assert.ok(admin.includes(trecho), `adminController sem guarda: ${trecho}`);
  }
  for (const trecho of [
    'templates_meta: ehSuper(req) ? TEMPLATE_META',
    'ui_enabled_templates: ehSuper(req) ? UI_ENABLED_TEMPLATE_KEYS',
    'idsTemplatesPlataforma(templates || [], permissoes || [])',
    'templateAlvoEhPlataforma(supabase, tpl)',
    'alvoPlataformaParaCliente(req, alvo)',
    'alvoPlataformaParaCliente(req, motorista)',
  ]) {
    assert.ok(permissoes.includes(trecho), `permissionsController sem guarda: ${trecho}`);
  }
  for (const trecho of [
    'idsPlataformaEntre(supabase, (data || []).map((m) => m.usuario_id))',
    'alvoPlataformaParaCliente(req, usuarioId)',
    'alvoPlataformaParaCliente(req, atual.usuario_id)',
    'ocultarResponsavelPlataforma(req,',
  ]) {
    assert.ok(operacional.includes(trecho), `operacionalController sem guarda: ${trecho}`);
  }
  assert.ok(
    termos.includes('idsPlataformaEntre(supabase, (data || []).map((a) => a.usuario_id))'),
    'adminTermosController sem filtro de aceites da plataforma',
  );


});
