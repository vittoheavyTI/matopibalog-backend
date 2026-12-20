'use strict';

// Simulação A2 (2026-12-19): vazamento entre empresas na chamada Uber.
// Empresa B não lista/cancela/aceita chamada da A; externo só vê a própria
// oferta; idempotência é por empresa. (RLS/PostgREST direto segue fora daqui:
// é introspecção de produção, gate da Frente B.)

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  service, makeSupabase, seedMotoristas, limparRegistros, fretesCriados,
  EMPRESA, EMPRESA_B, GESTOR,
} = require('./freightCallFakeSupabase');

const GESTOR_B = { uid: 'gestor-b', role: 'admin' };

function seedDuasEmpresas() {
  return seedMotoristas([
    { id: 'a1', capacidade: 30000, paga_comissao: true, percentual_comissao: 10 },
    { id: 'a2', capacidade: 30000 },
    { id: 'b1', empresa_id: EMPRESA_B, capacidade: 30000 },
    {
      id: 'ext-1', empresa_id: 'empresa-autonomo-1', empresa_tipo: 'autonomo', capacidade: 20000,
    },
  ]);
}

async function chamadaDaA(supabase, extra = {}) {
  return service.criarChamada(supabase, {
    empresaId: EMPRESA, user: GESTOR, origem: 'Fazenda A', destino: 'Armazém B',
    pesoTotalKg: 30000, valorPorCaminhao: 3000, ...extra,
  });
}

test('empresa B não lista nem cancela a chamada da empresa A', async () => {
  limparRegistros();
  const supabase = makeSupabase(seedDuasEmpresas());
  const chamada = await chamadaDaA(supabase);

  assert.deepEqual(await service.listarChamadas(supabase, { empresaId: EMPRESA_B }), []);
  const daA = await service.listarChamadas(supabase, { empresaId: EMPRESA });
  assert.equal(daA.length, 1);
  assert.equal(daA[0].id, chamada.id);

  await assert.rejects(
    service.cancelarChamada(supabase, { empresaId: EMPRESA_B, callId: chamada.id, user: GESTOR_B }),
    (e) => e.status === 404 && e.code === 'chamada_nao_encontrada',
  );
  // A chamada da A segue intacta e cancelável pela própria empresa.
  assert.equal(supabase._db.freight_calls[0].status, 'aberta');
  const cancelada = await service.cancelarChamada(supabase, {
    empresaId: EMPRESA, callId: chamada.id, user: GESTOR,
  });
  assert.equal(cancelada.status, 'cancelada');
});

test('motorista da empresa B não vê ofertas da A e não aceita/recusa oferta alheia', async () => {
  limparRegistros();
  const supabase = makeSupabase(seedDuasEmpresas());
  const chamada = await chamadaDaA(supabase);
  assert.deepEqual(
    await service.minhasOfertas(supabase, { empresaId: EMPRESA_B, motoristaId: 'b1' }), [],
  );

  const ofertaA1 = chamada.ofertas.find((o) => o.motorista_id === 'a1');
  await assert.rejects(
    service.aceitarOferta(supabase, {
      empresaId: EMPRESA_B, offerId: ofertaA1.id, motoristaId: 'b1', user: { uid: 'b1' },
    }),
    (e) => e.status === 403 && e.code === 'oferta_de_outro_motorista',
  );
  await assert.rejects(
    service.recusarOferta(supabase, {
      empresaId: EMPRESA_B, offerId: ofertaA1.id, motoristaId: 'b1', reason: 'tentativa',
    }),
    (e) => e.status === 403 && e.code === 'oferta_de_outro_motorista',
  );
  assert.equal(fretesCriados.length, 0);
  assert.equal(
    supabase._db.freight_call_offers.find((o) => o.id === ofertaA1.id).status, 'pendente',
  );
});

test('externo vê só a própria oferta (sem nomes/valores dos vinculados) e o agregado de confirmados', async () => {
  limparRegistros();
  const supabase = makeSupabase(seedDuasEmpresas());
  const chamada = await chamadaDaA(supabase, {
    pesoTotalKg: 60000, escopoMotoristas: 'frota_e_externo',
  });
  assert.equal(chamada.ofertas.length, 3); // a1, a2, ext-1 (b1 fora)

  const minhas = await service.minhasOfertas(supabase, {
    empresaId: 'empresa-autonomo-1', motoristaId: 'ext-1',
  });
  assert.equal(minhas.length, 1);
  assert.equal(minhas[0].motorista_id, 'ext-1');
  assert.equal(minhas[0].valor_motorista_estimado, 3000);
  assert.equal(minhas[0].chamada.confirmados, 0);
  assert.equal(minhas[0].chamada.caminhoes_necessarios, 2);
  const serializado = JSON.stringify(minhas);
  assert.doesNotMatch(serializado, /"a1"|"a2"|Motorista a1|Motorista a2/);

  // O vinculado sem comissão também não enxerga valor nenhum da chamada.
  const doA2 = await service.minhasOfertas(supabase, { empresaId: EMPRESA, motoristaId: 'a2' });
  assert.equal(doA2.length, 1);
  assert.equal(doA2[0].valor_bruto_estimado, null);
  assert.equal(doA2[0].valor_motorista_estimado, null);
  assert.equal(doA2[0].chamada.valor_unitario, null);
  assert.equal(doA2[0].chamada.valor_por_caminhao, null);
});

test('preview da empresa A não inclui motoristas da B nem expõe candidatos de outra transportadora', async () => {
  limparRegistros();
  const supabase = makeSupabase(seedDuasEmpresas());
  const frota = await service.preview(supabase, { empresaId: EMPRESA, pesoTotalKg: 30000 });
  assert.deepEqual(frota.candidatos.map((c) => c.motorista_id).sort(), ['a1', 'a2']);

  const comExterno = await service.preview(supabase, {
    empresaId: EMPRESA, pesoTotalKg: 30000, escopoMotoristas: 'frota_e_externo',
  });
  assert.deepEqual(comExterno.candidatos.map((c) => c.motorista_id).sort(), ['a1', 'a2', 'ext-1']);
  assert.ok(comExterno.candidatos.every((c) => c.empresa_id !== EMPRESA_B));
});

test('idempotência é por empresa: mesmo client_request_id em A e B cria chamadas distintas', async () => {
  limparRegistros();
  const supabase = makeSupabase(seedDuasEmpresas());
  const clientRequestId = 'req-compartilhado-1';
  const daA = await chamadaDaA(supabase, { clientRequestId });
  const daB = await service.criarChamada(supabase, {
    empresaId: EMPRESA_B, user: GESTOR_B, origem: 'Fazenda B', destino: 'Armazém C',
    pesoTotalKg: 30000, valorPorCaminhao: 2800, clientRequestId,
  });
  assert.notEqual(daA.id, daB.id);
  assert.equal(daB.replay, false);
  assert.deepEqual(daB.ofertas.map((o) => o.motorista_id), ['b1']);

  // Replay dentro da mesma empresa devolve a mesma chamada, sem duplicar ofertas.
  const replay = await chamadaDaA(supabase, { clientRequestId });
  assert.equal(replay.id, daA.id);
  assert.equal(replay.replay, true);
  assert.equal(supabase._db.freight_calls.length, 2);
});

test('seleção manual do gestor é recusada (anti-fraude) e não grava chamada', async () => {
  limparRegistros();
  const supabase = makeSupabase(seedDuasEmpresas());
  // Nem id da própria empresa, nem de outra: a elegibilidade é definida
  // pelas regras do sistema, sem escolha manual de motorista.
  await assert.rejects(
    chamadaDaA(supabase, { motoristaIds: ['a1', 'b1', 'ext-1'] }),
    (e) => e.status === 422 && e.code === 'selecao_manual_nao_permitida',
  );
  assert.equal(supabase._db.freight_calls.length, 0);
});
