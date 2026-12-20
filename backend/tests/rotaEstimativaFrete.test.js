'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { sanitizarRotaEstimativa, buildFreightInsertPayload } = require('../services/freights/freightCreationService');

test('sanitiza estimativa da Mesa e descarta campos estranhos', () => {
  const out = sanitizarRotaEstimativa({
    origin: 'Luís Eduardo Magalhães/BA', destination: 'Salvador/BA',
    route_source: 'PROVIDER', provider: 'OpenStreetMap/OSRM',
    distance_km: 993.25, duration_minutes: 856, tolls_amount: 180,
    cost: { fuel_cost: 2383.8, tolls_cost: 180, estimated_route_cost: 2563.8, partial: false },
    segredo: 'nao-persistir', warnings: ['x'],
  });
  assert.equal(out.distance_km, 993.25);
  assert.equal(out.cost.estimated_route_cost, 2563.8);
  assert.equal('segredo' in out, false);
  assert.equal('warnings' in out, false);
});

test('estimativa inválida vira null e não entra no payload do frete', () => {
  assert.equal(sanitizarRotaEstimativa(null), null);
  assert.equal(sanitizarRotaEstimativa('x'), null);
  const { payload } = buildFreightInsertPayload({
    body: { origem: 'A', destino: 'B', valor_frete: 1000, rota_estimativa: { distance_km: 10, provider: 'OSM' } },
    motoristaId: 'm1', motorista: { empresa_id: 'e1', placa_veiculo: 'ABC1D23', percentual_comissao: 0 },
    empresa: { tipo: 'empresa' }, unidadeOperacionalId: null,
  });
  assert.equal(payload.rota_estimativa.distance_km, 10);
});

test('createFreteSchema preserva data e rota_estimativa da Mesa (sem strip)', () => {
  const { createFreteSchema } = require('../schemas/fretes');
  const r = createFreteSchema.safeParse({
    origem: 'Luís Eduardo Magalhães', destino: 'Barreiras', valor_frete: 5000,
    data: '2026-12-20', rota_estimativa: { origin: 'LEM', destination: 'Barreiras', distance_km: 90 },
  });
  assert.equal(r.success, true);
  assert.equal(r.data.data, '2026-12-20');
  assert.equal(r.data.rota_estimativa.distance_km, 90);
});
