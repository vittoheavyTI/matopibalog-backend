'use strict';

// Frente B item 4 — resolver: template/overrides conferem empresa e interno
// sem template não cai em Administrador.

const test = require('node:test');
const assert = require('node:assert/strict');
const { loadEffectivePermissions } = require('../services/permissions/permissionResolver');
const { TEMPLATE_BASELINE_ALLOW } = require('../services/permissions/permissionRegistry');

function stub({ usuario, templates = [], overrides = [] }) {
  return {
    from(tabela) {
      const filtros = [];
      const b = {
        select: () => b,
        eq(col, val) { filtros.push([col, val]); return b; },
        maybeSingle() {
          if (tabela === 'usuarios') return Promise.resolve({ data: usuario, error: null });
          if (tabela === 'permission_templates') {
            const row = templates.find((t) => filtros.every(([c, v]) => t[c] === v)) || null;
            return Promise.resolve({ data: row, error: null });
          }
          return Promise.resolve({ data: null, error: null });
        },
        then(resolve) {
          if (tabela === 'permission_template_permissions') {
            const tplId = filtros.find(([c]) => c === 'template_id')?.[1];
            const tpl = templates.find((t) => t.id === tplId);
            const chaves = tpl ? (TEMPLATE_BASELINE_ALLOW[tpl.stable_key] || []) : [];
            return resolve({ data: chaves.map((k) => ({ permission_key: k, allowed: true })), error: null });
          }
          if (tabela === 'user_permission_overrides') {
            const rows = overrides.filter((o) => filtros.every(([c, v]) => o[c] === v));
            return resolve({ data: rows, error: null });
          }
          return resolve({ data: [], error: null });
        },
      };
      return b;
    },
  };
}

const tplAdminOutraEmpresa = {
  id: 'tpl-x', empresa_id: 'empresa-outra', stable_key: 'administrador',
  display_name: 'Administrador', driver_financial_visibility_mode: null,
};
const tplOperador = {
  id: 'tpl-op', empresa_id: 'empresa-1', stable_key: 'operador',
  display_name: 'Operador', driver_financial_visibility_mode: null,
};

test('interno sem template: default-deny, não vira Administrador', async () => {
  const supabase = stub({
    usuario: { id: 'u1', tipo: 'admin', empresa_id: 'empresa-1', permission_template_id: null, empresas: { tipo: 'transportadora' } },
    templates: [{ ...tplOperador, id: 'tpl-adm', stable_key: 'administrador' }],
  });
  const eff = await loadEffectivePermissions(supabase, { uid: 'u1', tipo: 'admin', empresa_id: 'empresa-1' });
  assert.equal(eff.permissions['users.manage'], false);
  assert.equal(eff.permissions['freight.view'], false);
  assert.equal(eff.templateStableKey, null);
});

test('template de outra empresa não concede', async () => {
  const supabase = stub({
    usuario: { id: 'u1', tipo: 'admin', empresa_id: 'empresa-1', permission_template_id: 'tpl-x', empresas: { tipo: 'transportadora' } },
    templates: [tplAdminOutraEmpresa],
  });
  const eff = await loadEffectivePermissions(supabase, { uid: 'u1', tipo: 'admin', empresa_id: 'empresa-1' });
  assert.equal(eff.permissions['users.manage'], false);
  assert.equal(eff.templateStableKey, null);
});

test('template da própria empresa concede o baseline dele', async () => {
  const supabase = stub({
    usuario: { id: 'u1', tipo: 'admin', empresa_id: 'empresa-1', permission_template_id: 'tpl-op', empresas: { tipo: 'transportadora' } },
    templates: [tplOperador],
  });
  const eff = await loadEffectivePermissions(supabase, { uid: 'u1', tipo: 'admin', empresa_id: 'empresa-1' });
  assert.equal(eff.permissions['freight.view'], true);
  assert.equal(eff.permissions['launch.approve'], false);
});

test('override de outra empresa não concede; da própria concede', async () => {
  const base = {
    usuario: { id: 'u1', tipo: 'admin', empresa_id: 'empresa-1', permission_template_id: 'tpl-op', empresas: { tipo: 'transportadora' } },
    templates: [tplOperador],
  };
  const outra = await loadEffectivePermissions(stub({
    ...base,
    overrides: [{ usuario_id: 'u1', empresa_id: 'empresa-outra', permission_key: 'launch.approve', effect: 'allow' }],
  }), { uid: 'u1', tipo: 'admin', empresa_id: 'empresa-1' });
  assert.equal(outra.permissions['launch.approve'], false);

  const propria = await loadEffectivePermissions(stub({
    ...base,
    overrides: [{ usuario_id: 'u1', empresa_id: 'empresa-1', permission_key: 'launch.approve', effect: 'allow' }],
  }), { uid: 'u1', tipo: 'admin', empresa_id: 'empresa-1' });
  assert.equal(propria.permissions['launch.approve'], true);
});

test('motorista sem template mantém baseline motorista (contexto próprio)', async () => {
  const supabase = stub({
    usuario: { id: 'm1', tipo: 'motorista', empresa_id: 'empresa-1', permission_template_id: null, empresas: { tipo: 'transportadora' } },
    templates: [],
  });
  const eff = await loadEffectivePermissions(supabase, { uid: 'm1', tipo: 'motorista', empresa_id: 'empresa-1' });
  assert.equal(eff.permissions['freight.view'], true);
  assert.equal(eff.permissions['users.manage'], false);
  assert.equal(eff.driverFinancialVisibility, 'commission_only');
});
