'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { perfilExternoPermitidoNaMatriz, perfilPermitidoNaMatriz } =
  require('../services/permissions/perfilPlanoEstrutura');
const { TEMPLATE_BASELINE_ALLOW } = require('../services/permissions/permissionRegistry');
const { lancamentoMesa } = require('../services/shipperPortal/shipperRequestReviewService');

const tpl = { stable_key: 'embarcador', is_system_baseline: true };
test('embarcador externo: empresa e +Admin sim, Solo não, nunca equipe interna', () => {
  assert.equal(perfilExternoPermitidoNaMatriz({ conta: 'empresa' }, tpl), true);
  assert.equal(perfilExternoPermitidoNaMatriz({ conta: 'autonomo_admin' }, tpl), true);
  assert.equal(perfilExternoPermitidoNaMatriz({ conta: 'autonomo_solo' }, tpl), false);
  assert.equal(perfilPermitidoNaMatriz({ conta: 'empresa' }, tpl), false);
  assert.deepEqual([...TEMPLATE_BASELINE_ALLOW.embarcador], []);
});

test('solicitação vira lançamento pré-preenchido com cliente contratante', async () => {
  const tabelas = {
    shipper_transport_requests: {
      id: 'r1', reference_code: 'SOL-1', status: 'SUBMITTED', shipper_org_id: 'o1',
      cargo_name: 'Soja', destination_name: 'Salvador/BA', quantity_unit: 'kg',
      window_start: '2026-12-23T00:00:00Z', window_end: null, notes: 'Coleta após 7h',
      submitted_at: null, decided_at: null, decision_reason: null, campaign_id: null, created_at: null,
    },
    shipper_organizations: { nome: 'Fazenda Boa Vista' },
  };
  const supabase = {
    from(tabela) {
      const q = {
        select: () => q, eq: () => q, order: () => q,
        maybeSingle: async () => ({ data: tabelas[tabela], error: null }),
        then: (ok) => ok({ data: [{ nome: 'LEM/BA', quantidade: 50000, quantity_unit: 'kg', ordem: 1 }], error: null }),
      };
      return q;
    },
  };
  const pre = await lancamentoMesa(supabase, { empresaId: 'e1', requestId: 'r1' });
  assert.equal(pre.cliente_contratante, 'Fazenda Boa Vista');
  assert.equal(pre.origem, 'LEM/BA');
  assert.equal(pre.destino, 'Salvador/BA');
  assert.equal(pre.peso_toneladas, 50);
  assert.match(pre.observacao_lancamento, /Coleta após 7h/);
});
