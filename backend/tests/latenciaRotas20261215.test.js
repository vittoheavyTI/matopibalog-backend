'use strict';

// Latência 2026-12-15: /fleet/pendencias, /operacional/contexto e /admin/*
// passavam de 3s por round-trips sequenciais e payload descartado, não por
// N+1. Estes testes travam a equivalência das fontes enxutas, o reuso de
// governança/perfil já carregados e o anti-ruído de lentidão.

const test = require('node:test');
const assert = require('node:assert/strict');
const fleet = require('../services/fleet/fleetService');
const { listPendencias } = require('../services/pendencias/pendenciasService');
const { carregarEntitlements } = require('../services/permissions/permissionResolver');
const {
  fingerprintDe, agruparIncidentes, montarIncidente, notificarInterno,
} = require('../services/observabilidadeService');

// Query builder thenable mínimo: registra tabela/select e devolve as linhas
// configuradas, ignorando filtros (o recorte em memória é testado à parte).
function supabaseMock(rowsPorTabela, registro = []) {
  return {
    from(tabela) {
      const q = {
        select(cols) { registro.push({ tabela, cols }); return q; },
        eq() { return q; }, in() { return q; }, is() { return q; },
        not() { return q; }, order() { return q; }, or() { return q; },
        gte() { return q; }, limit() { return q; },
        maybeSingle: async () => ({ data: (rowsPorTabela[tabela] || [])[0] || null, error: null }),
        then(resolve) { return Promise.resolve({ data: rowsPorTabela[tabela] || [], error: null }).then(resolve); },
      };
      return q;
    },
  };
}

const linhasFrota = {
  fleet_assets: [
    { id: 'a1', plate: 'ABC1D23', internal_identifier: 'CAV-01', status: 'active', created_at: '2026-12-01T10:00:00Z', unidade_operacional_id: 'un1' },
    { id: 'a2', plate: 'XYZ9Z99', internal_identifier: 'CAV-02', status: 'active', created_at: '2026-12-01T10:00:00Z', unidade_operacional_id: 'un2' },
  ],
  vehicle_compositions: [
    { id: 'c1', code: 'COMP-01', status: 'active', created_at: '2026-12-01T10:00:00Z', unidade_operacional_id: 'un1', vehicle_composition_members: [] },
  ],
  driver_vehicle_assignments: [{ asset_id: 'a2', composition_id: null }],
  maintenance_events: [
    { id: 'm1', asset_id: 'a1', status: 'open', work_order: 'OS-1', supplier: null, scheduled_at: null, created_at: '2026-12-10T10:00:00Z' },
    { id: 'm2', asset_id: 'a2', status: 'open', work_order: 'OS-2', supplier: null, scheduled_at: null, created_at: '2026-12-10T10:00:00Z' },
  ],
  asset_documents: [
    { id: 'd1', asset_id: 'a1', document_type: 'CRLV', nome_documento: null, expires_at: '2026-12-01' },
    { id: 'd2', asset_id: 'a2', document_type: 'CRLV', nome_documento: null, expires_at: '2026-12-01' },
  ],
};

test('pendências: fonte enxuta não busca pneus/fretes/odômetros nem select *', async () => {
  const registro = [];
  const fonte = await fleet.getPendenciasSource(
    supabaseMock(linhasFrota, registro),
    { empresaId: 'e1', operationalScope: null },
  );
  const tabelas = registro.map((r) => r.tabela);
  assert.deepEqual(tabelas.sort(), [
    'asset_documents', 'driver_vehicle_assignments', 'fleet_assets',
    'maintenance_events', 'vehicle_compositions',
  ]);
  for (const r of registro) assert.ok(!/(^|,)\s*\*/.test(r.cols), `${r.tabela} sem select *: ${r.cols}`);
  assert.equal(fonte.assets.length, 2);
  assert.equal(fonte.maintenance.length, 2);
});

test('pendências: escopo restrito filtra manutenção/documentos/vínculos pelos acessíveis', async () => {
  // Assets/compositions já vêm recortados pela unidade no mock (só a1/c1):
  // manutenção/documento/vínculo de a2 não podem vazar para a Central.
  const rows = {
    ...linhasFrota,
    fleet_assets: [linhasFrota.fleet_assets[0]],
  };
  const scope = { mode: 'LOCAL', allowed_unit_ids: ['un1'], authorized_empresa_ids: ['e1'] };
  const fonte = await fleet.getPendenciasSource(supabaseMock(rows), { empresaId: 'e1', operationalScope: scope });
  assert.deepEqual(fonte.maintenance.map((m) => m.id), ['m1']);
  assert.deepEqual(fonte.documents.map((d) => d.id), ['d1']);
  assert.deepEqual(fonte.driver_assignments, []);
});

test('listPendencias deriva os mesmos itens sem overview inteiro', async () => {
  const registro = [];
  const rows = {
    ...linhasFrota,
    pending_task_sla_settings: [],
    pending_task_states: [],
  };
  const r = await listPendencias(supabaseMock(rows, registro), {
    empresaId: 'e1', operationalScope: null, now: new Date('2026-12-11T12:00:00Z'),
  });
  const codes = r.items.map((i) => i.code).sort();
  assert.deepEqual(codes, [
    'assets_without_assignment', 'compositions_without_driver',
    'documents_expired', 'documents_expired',
    'maintenance_open', 'maintenance_open',
  ]);
  assert.equal(r.summary.total, 6);
  assert.ok(!registro.some((x) => ['tires', 'freight_vehicle_assignments', 'odometer_events'].includes(x.tabela)));
});

test('entitlements reusam governança já resolvida na requisição (sem reler)', async () => {
  const supabaseQueExplode = { from() { throw new Error('não deveria consultar'); } };
  const ent = await carregarEntitlements(supabaseQueExplode, {
    empresaId: 'e1',
    user: { id: 'u1' },
    portalGovernanca: {
      entitlements: {
        estrutura_operacional: { permitido: true },
        fleet: { permitido: false },
        operation_campaign: { permitido: true },
      },
    },
  });
  assert.equal(ent.estrutura_operacional, true);
  assert.equal(ent.fleet, false);
  assert.equal(ent.operation_campaign, true);
  assert.equal(ent.partner_network, false);
});

test('fingerprint de lentidão ignora status; agrupamento junta histórico', () => {
  const a = fingerprintDe({ kind: 'lentidao', method: 'GET', path: '/fleet/pendencias', statusCode: 200 });
  const b = fingerprintDe({ kind: 'lentidao', method: 'GET', path: '/fleet/pendencias', statusCode: 403 });
  assert.equal(a, b);
  const grupos = agruparIncidentes([
    { id: '1', fingerprint: 'fp-200', kind: 'lentidao', method: 'GET', path: '/x', status: 'aberto', status_code: 200, created_at: '2026-12-15T10:00:00Z', duration_ms: 3200 },
    { id: '2', fingerprint: 'fp-403', kind: 'lentidao', method: 'GET', path: '/x', status: 'aberto', status_code: 403, created_at: '2026-12-15T11:00:00Z', duration_ms: 4100 },
    { id: '3', fingerprint: 'fp-y', kind: 'lentidao', method: 'GET', path: '/y', status: 'aberto', status_code: 200, created_at: '2026-12-15T11:00:00Z', duration_ms: 3100 },
  ]);
  assert.equal(grupos.length, 2);
  assert.equal(grupos.find((g) => g.path === '/x').ocorrencias, 2);
});

function clientObs({ ocorrencias, jaAvisados = [] }) {
  return {
    from(tabela) {
      const q = {
        select() { return q; }, eq() { return q; }, in() { return q; }, gte() { return q; },
        limit: async () => {
          if (tabela === 'usuarios') return { data: [{ id: 'super1' }], error: null };
          if (tabela === 'system_incidents') return { data: Array.from({ length: ocorrencias }, (_, i) => ({ id: String(i) })), error: null };
          if (tabela === 'notificacoes') return { data: jaAvisados.map((id) => ({ usuario_id: id })), error: null };
          return { data: [], error: null };
        },
      };
      return q;
    },
  };
}

test('lentidão isolada não toca o sino; repetida (3×/1h) avisa uma vez', async () => {
  const inc = montarIncidente({ kind: 'lentidao', method: 'GET', path: '/fleet/pendencias', statusCode: 200, message: 'Resposta lenta: 4210 ms', durationMs: 4210 });
  const chamadas = [];
  const notificar = async (uid, dados) => { chamadas.push([uid, dados]); return { id: 'n1' }; };

  const isolada = await notificarInterno(inc, { supabase: clientObs({ ocorrencias: 1 }), notificar, agora: 1797340000000 });
  assert.equal(isolada.suprimido, true);
  assert.equal(chamadas.length, 0);

  const repetida = await notificarInterno(inc, { supabase: clientObs({ ocorrencias: 3 }), notificar, agora: 1797340000000 });
  assert.equal(repetida.notificadas, 1);
  assert.equal(chamadas.length, 1);
  assert.match(chamadas[0][1].mensagem, /3× na última hora/);
  assert.equal(chamadas[0][1].metadata.modulo, 'observabilidade');
});

test('cooldown rolante: já avisado na janela não recebe de novo', async () => {
  const inc = montarIncidente({ kind: 'lentidao', method: 'GET', path: '/operacional/contexto', statusCode: 200, message: 'Resposta lenta: 3431 ms', durationMs: 3431 });
  const chamadas = [];
  const r = await notificarInterno(inc, {
    supabase: clientObs({ ocorrencias: 5, jaAvisados: ['super1'] }),
    notificar: async (uid, dados) => { chamadas.push([uid, dados]); return { id: 'n' }; },
    agora: 1797340000000,
  });
  assert.equal(r.notificadas, 0);
  assert.equal(chamadas.length, 0);
});
