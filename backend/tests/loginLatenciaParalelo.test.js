'use strict';

// Latência de login (2026-12-14): /auth/me levava 3–4,5s em produção porque
// termos/permissões/governança eram consultados em série, com leituras
// duplicadas de usuarios. Estes testes travam o paralelismo e o reaproveito
// do perfil já carregado, sem mudar semântica de autoridade.

const test = require('node:test');
const assert = require('node:assert/strict');
const { verificarTermosObrigatoriosPendentes } = require('../services/termsAuthorityService');
const { loadEffectivePermissions } = require('../services/permissions/permissionResolver');
const { TEMPLATE_BASELINE_ALLOW } = require('../services/permissions/permissionRegistry');

test('termos: ativos e aceites são buscados em paralelo', async () => {
  const iniciadas = [];
  const resolvers = {};
  const client = {
    from(tabela) {
      iniciadas.push(tabela);
      const b = {
        select: () => b,
        eq: () => b,
        contains: () => b,
        then(resolve) {
          resolvers[tabela] = resolve;
        },
      };
      return b;
    },
  };
  const promise = verificarTermosObrigatoriosPendentes({
    usuarioId: 'u1', role: 'admin', supabaseClient: client,
  });
  // Ambas as consultas já começaram antes de qualquer resposta.
  await new Promise((r) => setImmediate(r));
  assert.deepEqual([...iniciadas].sort(), ['termos', 'termos_aceites']);
  resolvers.termos({ data: [{ id: 't1' }, { id: 't2' }], error: null });
  resolvers.termos_aceites({ data: [{ termo_id: 't1' }], error: null });
  const r = await promise;
  assert.deepEqual(r, { temPendentes: true, count: 1 });
});

test('permissões: perfil_carregado não relê usuarios e mantém o template', async () => {
  const tabelasConsultadas = [];
  const tpl = {
    id: 'tpl-op', empresa_id: 'empresa-1', stable_key: 'operador',
    display_name: 'Operador', driver_financial_visibility_mode: null,
  };
  const supabase = {
    from(tabela) {
      tabelasConsultadas.push(tabela);
      const filtros = [];
      const b = {
        select: () => b,
        eq(col, val) { filtros.push([col, val]); return b; },
        in: () => b,
        maybeSingle() {
          if (tabela === 'permission_templates') return Promise.resolve({ data: tpl, error: null });
          return Promise.resolve({ data: null, error: null });
        },
        then(resolve) {
          if (tabela === 'permission_template_permissions') {
            const chaves = TEMPLATE_BASELINE_ALLOW.operador || [];
            return resolve({ data: chaves.map((k) => ({ permission_key: k, allowed: true })), error: null });
          }
          return resolve({ data: [], error: null });
        },
      };
      return b;
    },
  };
  const eff = await loadEffectivePermissions(supabase, {
    uid: 'u1', tipo: 'admin', empresa_id: 'empresa-1', empresa_tipo: 'transportadora',
    perfil_carregado: true, permission_template_id: 'tpl-op', permissoes: {},
  });
  assert.equal(tabelasConsultadas.includes('usuarios'), false);
  assert.equal(eff.templateStableKey, 'operador');
  assert.equal(eff.permissions['freight.view'], true);
});
