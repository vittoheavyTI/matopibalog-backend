'use strict';

// Mesa de Frete (2026-12-20): contrato HTTP sem descarte silencioso,
// filtros de escolha dos caminhões, prévia de divisão de coleta única
// (ex.: 800 t) e multi-coleta ponta a ponta com localização colada
// (preview → criar → aceitar → frete materializado), só com dados de teste.

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  service, makeSupabase, seedMotoristas, limparRegistros, fretesCriados,
  EMPRESA, GESTOR,
} = require('./freightCallFakeSupabase');
const {
  previewFreightCallSchema, createFreightCallSchema,
} = require('../schemas/freightCalls');

const UUID = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

test('schema da Mesa não descarta modalidade/escopo/coordenadas/filtros (validate substitui o body)', () => {
  const corpo = {
    peso_total_kg: 800000,
    modalidade_valor: 'valor_por_tonelada',
    valor_unitario: 95.5,
    escopo_motoristas: 'frota_e_externo',
    origem_latitude: -12.1234,
    origem_longitude: -45.1234,
    capacidade_minima_kg: 25000,
    distancia_maxima_km: 120,
    motoristas_excluidos_ids: [UUID(1)],
    pontos_coleta: [{
      nome: 'Fazenda Boa Vista', peso_kg: 800000,
      latitude: -12.1234, longitude: -45.1234,
    }],
  };
  const preview = previewFreightCallSchema.parse(corpo);
  assert.equal(preview.modalidade_valor, 'valor_por_tonelada');
  assert.equal(preview.valor_unitario, 95.5);
  assert.equal(preview.escopo_motoristas, 'frota_e_externo');
  assert.equal(preview.origem_latitude, -12.1234);
  assert.equal(preview.origem_longitude, -45.1234);
  assert.equal(preview.capacidade_minima_kg, 25000);
  assert.equal(preview.distancia_maxima_km, 120);
  assert.deepEqual(preview.motoristas_excluidos_ids, [UUID(1)]);
  assert.equal(preview.pontos_coleta[0].latitude, -12.1234);
  assert.equal(preview.pontos_coleta[0].longitude, -45.1234);

  const criar = createFreightCallSchema.parse({
    ...corpo, origem: 'Fazenda Boa Vista', destino: 'Armazém Central',
  });
  assert.equal(criar.modalidade_valor, 'valor_por_tonelada');
  assert.equal(criar.valor_unitario, 95.5);
  assert.equal(criar.pontos_coleta[0].latitude, -12.1234);

  // Modalidade/escopo fora do contrato continuam recusados na borda.
  assert.equal(previewFreightCallSchema.safeParse({
    peso_total_kg: 1000, modalidade_valor: 'por_km',
  }).success, false);
  assert.equal(previewFreightCallSchema.safeParse({
    peso_total_kg: 1000, origem_latitude: 999,
  }).success, false);
});

test('prévia de divisão de 800 t: cada caminhão até a própria capacidade, restante explícito', async () => {
  limparRegistros();
  // 30 caminhões de teste: 20 × 35 t + 10 × 20 t = 900 t de capacidade.
  const defs = [];
  for (let i = 1; i <= 20; i += 1) defs.push({ id: `c35-${i}`, capacidade: 35000 });
  for (let i = 1; i <= 10; i += 1) defs.push({ id: `c20-${i}`, capacidade: 20000 });
  const supabase = makeSupabase(seedMotoristas(defs));

  const r = await service.preview(supabase, { empresaId: EMPRESA, pesoTotalKg: 800000 });
  assert.equal(r.suficiente, true);
  // 20 × 35 t = 700 t; faltam 100 t = 5 × 20 t → 25 caminhões.
  assert.equal(r.caminhoes_necessarios, 25);
  assert.equal(r.distribuicao_sugerida.length, 25);
  const soma = r.distribuicao_sugerida.reduce((t, d) => t + d.peso_atribuido_kg, 0);
  assert.equal(soma, 800000);
  assert.ok(r.distribuicao_sugerida.every((d) => d.peso_atribuido_kg <= d.capacidade_kg));
  assert.equal(r.peso_nao_distribuido_kg, 0);

  // Capacidade insuficiente: o que não cabe aparece, não some da prévia.
  const pouco = await service.preview(
    makeSupabase(seedMotoristas([{ id: 'solo', capacidade: 30000 }])),
    { empresaId: EMPRESA, pesoTotalKg: 800000 },
  );
  assert.equal(pouco.suficiente, false);
  assert.deepEqual(
    pouco.distribuicao_sugerida.map((d) => [d.motorista_id, d.peso_atribuido_kg]),
    [['solo', 30000]],
  );
  assert.equal(pouco.peso_nao_distribuido_kg, 770000);
});

test('filtros de escolha: capacidade mínima, distância máxima e desmarcado manual recusado (anti-fraude)', async () => {
  limparRegistros();
  const supabase = makeSupabase(seedMotoristas([
    { id: 'grande-perto', capacidade: 40000, localizacao: { lat: -12.01, lng: -45.01 } },
    { id: 'grande-longe', capacidade: 40000, localizacao: { lat: -14.0, lng: -47.0 } },
    { id: 'pequeno-perto', capacidade: 10000, localizacao: { lat: -12.01, lng: -45.01 } },
    { id: 'grande-sem-loc', capacidade: 40000 },
    { id: 'sem-capacidade', capacidade: null, localizacao: { lat: -12.01, lng: -45.01 } },
  ]));
  const base = {
    empresaId: EMPRESA, pesoTotalKg: 30000,
    origemLatitude: -12.0, origemLongitude: -45.0,
  };

  const filtrado = await service.preview(supabase, {
    ...base, capacidadeMinimaKg: 25000, distanciaMaximaKm: 50,
  });
  assert.deepEqual(filtrado.candidatos.map((c) => c.motorista_id), ['grande-perto']);
  assert.deepEqual(filtrado.excluidos_filtros.capacidade_minima.sort(),
    ['pequeno-perto', 'sem-capacidade']);
  assert.deepEqual(filtrado.excluidos_filtros.distancia_maxima.sort(),
    ['grande-longe', 'grande-sem-loc']);
  assert.equal(filtrado.filtros_escolha.capacidade_minima_kg, 25000);
  assert.equal(filtrado.filtros_escolha.distancia_maxima_km, 50);

  // Anti-fraude: desmarcar motorista manualmente é recusado (422 tipado),
  // sem gravar chamada — a elegibilidade é só pelas regras do sistema.
  await assert.rejects(
    service.criarChamada(supabase, {
      ...base, user: GESTOR, origem: 'Fazenda A', destino: 'Armazém B',
      valorPorCaminhao: 4000, motoristasExcluidosIds: ['grande-perto', 'grande-longe'],
    }),
    (e) => e.status === 422 && e.code === 'exclusao_manual_nao_permitida',
  );
  assert.equal(supabase._db.freight_calls.length, 0);

  // Filtro inválido é 422 tipado, sem gravar chamada.
  await assert.rejects(
    service.preview(supabase, { ...base, capacidadeMinimaKg: -1 }),
    (e) => e.status === 422 && e.code === 'capacidade_minima_invalida',
  );
  await assert.rejects(
    service.preview(supabase, { ...base, distanciaMaximaKm: 0 }),
    (e) => e.status === 422 && e.code === 'distancia_maxima_invalida',
  );
});

test('multi-coleta ponta a ponta: localização nos pontos, por tonelada, aceite materializa fretes', async () => {
  limparRegistros();
  const supabase = makeSupabase(seedMotoristas([
    { id: 'm1', nome: 'Ana', capacidade: 30000, tipo_carreta: 'Graneleiro' },
    { id: 'm2', nome: 'Bruno', capacidade: 30000, tipo_carreta: 'Graneleiro' },
    { id: 'm3', nome: 'Caio', capacidade: 30000, tipo_carreta: 'Graneleiro' },
  ]));
  const pontos = [
    {
      nome: 'Fazenda Boa Vista', endereco: 'Estrada vicinal km 12', peso_kg: 45000,
      latitude: -12.1234, longitude: -45.1234,
    },
    {
      nome: 'Fazenda Santa Rita', peso_kg: 35000,
      latitude: -12.2345, longitude: -45.2345,
    },
  ];

  // 1) Prévia: 80 t em 2 pontos → 3 caminhões, frações na ordem da rota.
  const preview = await service.preview(supabase, {
    empresaId: EMPRESA, pontosColeta: pontos,
    modalidadeValor: 'valor_por_tonelada', valorUnitario: 100,
    origemLatitude: -12.1234, origemLongitude: -45.1234,
  });
  assert.equal(preview.peso_total_kg, 80000);
  assert.equal(preview.caminhoes_necessarios, 3);
  assert.equal(preview.pontos_coleta[0].latitude, -12.1234);
  assert.equal(preview.peso_nao_distribuido_kg, 0);
  assert.equal(
    preview.distribuicao_sugerida.reduce((t, d) => t + d.peso_atribuido_kg, 0),
    80000,
  );

  // 2) Criar: pontos com localização gravados, valor por tonelada no contrato.
  const chamada = await service.criarChamada(supabase, {
    empresaId: EMPRESA, user: GESTOR, origem: 'Fazenda Boa Vista',
    destino: 'Armazém Central', pontosColeta: pontos,
    modalidadeValor: 'valor_por_tonelada', valorUnitario: 100,
    origemLatitude: -12.1234, origemLongitude: -45.1234,
  });
  assert.equal(chamada.modalidade_valor, 'valor_por_tonelada');
  assert.equal(chamada.valor_unitario, 100);
  assert.equal(chamada.pontos_coleta[1].longitude, -45.2345);
  assert.equal(chamada.ofertas.length, 3);

  // 3) Aceites: frações somam os 80 t e cada frete nasce por tonelada
  //    com as toneladas efetivamente atribuídas àquele caminhão.
  for (const oferta of chamada.ofertas) {
    await service.aceitarOferta(supabase, {
      empresaId: EMPRESA, offerId: oferta.id,
      motoristaId: oferta.motorista_id, user: { uid: oferta.motorista_id },
    });
  }
  assert.equal(fretesCriados.length, 3);
  const toneladasFretes = fretesCriados.map((f) => f.body.toneladas).sort((a, b) => a - b);
  assert.deepEqual(toneladasFretes, [20, 30, 30]);
  assert.ok(fretesCriados.every((f) => f.body.modalidade_calculo === 'por_tonelada'
    && f.body.valor_tonelada === 100
    && f.body.valor_frete === f.body.toneladas * 100));

  // 4) Consolidação na chamada-mãe e localização visível ao motorista.
  const [listada] = await service.listarChamadas(supabase, { empresaId: EMPRESA });
  assert.equal(listada.peso_atribuido_kg, 80000);
  assert.equal(listada.peso_restante_kg, 0);
  const minhas = await service.minhasOfertas(supabase, { empresaId: EMPRESA, motoristaId: 'm1' });
  assert.equal(minhas[0].chamada.pontos_coleta[0].latitude, -12.1234);
  assert.equal(minhas[0].chamada.pontos_coleta[1].latitude, -12.2345);
});

test('ponto com meia coordenada ou fora da faixa é 422, sem gravar', async () => {
  limparRegistros();
  const supabase = makeSupabase(seedMotoristas([{ id: 'm1', capacidade: 30000 }]));
  await assert.rejects(
    service.criarChamada(supabase, {
      empresaId: EMPRESA, user: GESTOR, origem: 'Fazenda A', destino: 'Armazém B',
      pontosColeta: [{ nome: 'Fazenda A', peso_kg: 10000, latitude: -12.1 }],
    }),
    (e) => e.status === 422 && e.code === 'pontos_coleta_invalidos',
  );
  await assert.rejects(
    service.criarChamada(supabase, {
      empresaId: EMPRESA, user: GESTOR, origem: 'Fazenda A', destino: 'Armazém B',
      pontosColeta: [{ nome: 'Fazenda A', peso_kg: 10000, latitude: 999, longitude: -45 }],
    }),
    (e) => e.status === 422 && e.code === 'latitude_invalida',
  );
  assert.equal(supabase._db.freight_calls.length, 0);
});
