'use strict';
// Login único: identidade já autenticada na página principal é identificada
// pelo vínculo de embarcador, sem segunda conferência de senha.
const test = require('node:test');
const assert = require('node:assert/strict');
process.env.JWT_SECRET = process.env.JWT_SECRET || 'teste-login-unico';
const onboarding = require('../services/shipperPortal/shipperOnboardingService');

function fakeSupabase({ comVinculo }) {
  const tabelas = {
    shipper_portal_users: comVinculo ? { id: 'u1', shipper_org_id: 'o1', email: 'emb@exemplo.com', nome: 'Emb', status: 'active' } : null,
    shipper_organizations: { id: 'o1', nome: 'Org', status: 'active' },
    shipper_carrier_relationships: [{ id: 'r1', empresa_id: 'e1', shipper_org_id: 'o1', status: 'ACTIVE' }],
    empresas: [{ id: 'e1', nome: 'Transportadora' }],
  };
  return {
    auth: { admin: { getUserById: async () => ({ data: { user: { app_metadata: {} } }, error: null }) } },
    from(tabela) {
      const valor = tabelas[tabela];
      const q = {
        select: () => q, eq: () => q, in: () => Promise.resolve({ data: Array.isArray(valor) ? valor : [valor].filter(Boolean), error: null }),
        maybeSingle: () => Promise.resolve({ data: Array.isArray(valor) ? valor[0] : valor, error: null }),
        then: (resolve) => resolve({ data: Array.isArray(valor) ? valor : [valor].filter(Boolean), error: null }),
      };
      return q;
    },
  };
}

test('embarcador com vínculo ativo recebe sessão do Portal no login único', async () => {
  const sessao = await onboarding.loginPorIdentidadeAutenticada(fakeSupabase({ comVinculo: true }), { portalUserId: 'u1' });
  assert.ok(sessao.token);
  assert.equal(sessao.usuario.email, 'emb@exemplo.com');
  assert.equal(sessao.transportadoras[0].nome, 'Transportadora');
});

test('identidade sem vínculo de embarcador devolve null (login interno segue)', async () => {
  const sessao = await onboarding.loginPorIdentidadeAutenticada(fakeSupabase({ comVinculo: false }), { portalUserId: 'u2' });
  assert.equal(sessao, null);
});
