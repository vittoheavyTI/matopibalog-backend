'use strict';

// Simulação A2 (2026-12-19): valor fixo × por tonelada, comissão mista
// (sim/não/inválida), autônomo externo + proximidade e composição
// cavalo+carreta (bitrem) na chamada Uber (migration 132).

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  service, makeSupabase, seedMotoristas, limparRegistros, fretesCriados,
  notificacoesUsuario, EMPRESA, EMPRESA_B, GESTOR,
} = require('./freightCallFakeSupabase');

const ORIGEM = { lat: -12.0, lng: -45.0 };

function seedMisto() {
  return seedMotoristas([
    // Vinculado com comissão de 10%.
    { id: 'vin-com', capacidade: 30000, paga_comissao: true, percentual_comissao: 10 },
    // Vinculado sem comissão (percentual cadastrado não pode vazar valor).
    { id: 'vin-sem', capacidade: 30000, paga_comissao: false, percentual_comissao: 10 },
    // Autônomo externo (empresa própria tipo autonomo).
    {
      id: 'ext-1', empresa_id: 'empresa-autonomo-1', empresa_tipo: 'autonomo',
      capacidade: 20000, localizacao: { lat: -12.01, lng: -45.01 },
    },
    // Motorista de OUTRA transportadora: nunca é "externo" chamável.
    { id: 'outra-transp', empresa_id: EMPRESA_B, empresa_tipo: 'transportadora', capacidade: 40000 },
    // Autônomo não aprovado e autônomo com usuário inativo: fora.
    {
      id: 'ext-pendente', empresa_id: 'empresa-autonomo-2', empresa_tipo: 'autonomo',
      capacidade: 20000, status_cadastro: 'pendente',
    },
    {
      id: 'ext-inativo', empresa_id: 'empresa-autonomo-3', empresa_tipo: 'autonomo',
      capacidade: 20000, usuario_status: 'inativo',
    },
  ]);
}

test('frota_e_externo por tonelada: comissão mista, externo integral e outra transportadora fora', async () => {
  limparRegistros();
  const supabase = makeSupabase(seedMisto());
  const chamada = await service.criarChamada(supabase, {
    empresaId: EMPRESA, user: GESTOR, origem: 'Fazenda A', destino: 'Armazém B',
    pesoTotalKg: 60000, modalidadeValor: 'valor_por_tonelada', valorUnitario: 100,
    escopoMotoristas: 'frota_e_externo',
    origemLatitude: ORIGEM.lat, origemLongitude: ORIGEM.lng,
  });
  const porMotorista = Object.fromEntries(chamada.ofertas.map((o) => [o.motorista_id, o]));
  assert.deepEqual(Object.keys(porMotorista).sort(), ['ext-1', 'vin-com', 'vin-sem']);

  // Vinculado com comissão: bruto estimado 30t×R$100, vê só a comissão (10%).
  assert.equal(porMotorista['vin-com'].vinculo_tipo, 'vinculado');
  assert.equal(porMotorista['vin-com'].toneladas_estimadas, 30);
  assert.equal(porMotorista['vin-com'].valor_bruto_estimado, 3000);
  assert.equal(porMotorista['vin-com'].mostrar_valor, true);
  assert.equal(porMotorista['vin-com'].comissao_percentual, 10);
  assert.equal(porMotorista['vin-com'].valor_motorista_estimado, 300);

  // Vinculado sem comissão: nenhum valor exibível, mesmo com percentual no cadastro.
  assert.equal(porMotorista['vin-sem'].mostrar_valor, false);
  assert.equal(porMotorista['vin-sem'].comissao_percentual, null);
  assert.equal(porMotorista['vin-sem'].valor_motorista_estimado, null);

  // Externo: bruto integral pelas toneladas dele (20t), empresa de origem gravada.
  assert.equal(porMotorista['ext-1'].vinculo_tipo, 'externo_autonomo');
  assert.equal(porMotorista['ext-1'].motorista_empresa_id, 'empresa-autonomo-1');
  assert.equal(porMotorista['ext-1'].toneladas_estimadas, 20);
  assert.equal(porMotorista['ext-1'].valor_motorista_estimado, 2000);
  assert.equal(porMotorista['ext-1'].mostrar_valor, true);
  assert.ok(porMotorista['ext-1'].distancia_origem_km > 0
    && porMotorista['ext-1'].distancia_origem_km < 5);

  // Notificações respeitam a mesma regra de exibição.
  const msg = Object.fromEntries(notificacoesUsuario.map((n) => [n.usuarioId, n.dados.mensagem]));
  assert.match(msg['vin-com'], /Sua comissão estimada \(10%\): R\$ 300,00/);
  assert.doesNotMatch(msg['vin-sem'], /R\$/);
  assert.match(msg['ext-1'], /Valor do frete: R\$ 2000,00/);
});

test('escopos isolam o universo: frota_propria não chama externo e externo_autonomo não chama a frota', async () => {
  limparRegistros();
  const frota = await service.criarChamada(makeSupabase(seedMisto()), {
    empresaId: EMPRESA, user: GESTOR, origem: 'Origem A', destino: 'Destino B',
    pesoTotalKg: 30000, valorPorCaminhao: 2500, escopoMotoristas: 'frota_propria',
  });
  assert.deepEqual(frota.ofertas.map((o) => o.motorista_id).sort(), ['vin-com', 'vin-sem']);

  const externo = await service.criarChamada(makeSupabase(seedMisto()), {
    empresaId: EMPRESA, user: GESTOR, origem: 'Origem A', destino: 'Destino B',
    pesoTotalKg: 20000, valorPorCaminhao: 2500, escopoMotoristas: 'externo_autonomo',
  });
  assert.deepEqual(externo.ofertas.map((o) => o.motorista_id), ['ext-1']);
  // Valor fixo: externo recebe o fixo integral, independente da capacidade.
  assert.equal(externo.ofertas[0].valor_motorista_estimado, 2500);
  assert.equal(externo.modalidade_valor, 'valor_fixo_caminhao');
  assert.equal(externo.valor_por_caminhao, 2500);
});

test('preview externo ordena por proximidade (sem localização por último); frota ordena por capacidade', async () => {
  limparRegistros();
  const supabase = makeSupabase(seedMotoristas([
    {
      id: 'ext-longe', empresa_id: 'aut-1', empresa_tipo: 'autonomo', capacidade: 40000,
      localizacao: { lat: -13.0, lng: -46.0 },
    },
    {
      id: 'ext-perto', empresa_id: 'aut-2', empresa_tipo: 'autonomo', capacidade: 10000,
      localizacao: { lat: -12.01, lng: -45.01 },
    },
    { id: 'ext-sem-loc', empresa_id: 'aut-3', empresa_tipo: 'autonomo', capacidade: 30000 },
  ]));
  const preview = await service.preview(supabase, {
    empresaId: EMPRESA, pesoTotalKg: 10000, escopoMotoristas: 'externo_autonomo',
    origemLatitude: ORIGEM.lat, origemLongitude: ORIGEM.lng,
  });
  assert.deepEqual(preview.candidatos.map((c) => c.motorista_id),
    ['ext-perto', 'ext-longe', 'ext-sem-loc']);
  assert.ok(preview.candidatos[0].distancia_origem_km < preview.candidatos[1].distancia_origem_km);
  assert.equal(preview.candidatos[2].distancia_origem_km, null);
  assert.equal(preview.candidatos[0].vinculo_tipo, 'externo_autonomo');

  // Sem origem informada, distância é desconhecida (null), nunca zero inventado.
  const semOrigem = await service.preview(supabase, {
    empresaId: EMPRESA, pesoTotalKg: 10000, escopoMotoristas: 'externo_autonomo',
  });
  assert.ok(semOrigem.candidatos.every((c) => c.distancia_origem_km === null));
});

test('comissão inválida não mostra valor: paga sem percentual, percentual zero e sem paga_comissao', () => {
  const base = {
    modalidadeValor: 'valor_fixo_caminhao', valorUnitario: 2000,
    pesoTotalKg: 20000, empresaChamadoraId: EMPRESA,
  };
  for (const candidato of [
    { empresa_id: EMPRESA, capacidade_kg: 20000, paga_comissao: true, percentual_comissao: null },
    { empresa_id: EMPRESA, capacidade_kg: 20000, paga_comissao: true, percentual_comissao: 0 },
    { empresa_id: EMPRESA, capacidade_kg: 20000, paga_comissao: null, percentual_comissao: 15 },
    { empresa_id: EMPRESA, capacidade_kg: 20000, paga_comissao: false, percentual_comissao: 15 },
  ]) {
    const r = service.remuneracaoOferta({ ...base, candidato });
    assert.equal(r.mostrar_valor, false);
    assert.equal(r.valor_motorista_estimado, null);
    assert.equal(r.comissao_percentual, null);
  }
  // Toneladas estimadas nunca passam do peso total nem da capacidade.
  const teto = service.remuneracaoOferta({
    modalidadeValor: 'valor_por_tonelada', valorUnitario: 100, pesoTotalKg: 12000,
    empresaChamadoraId: EMPRESA,
    candidato: { empresa_id: EMPRESA, capacidade_kg: 40000, paga_comissao: true, percentual_comissao: 10 },
  });
  assert.equal(teto.toneladas_estimadas, 12);
  assert.equal(teto.valor_bruto_estimado, 1200);
  assert.equal(teto.valor_motorista_estimado, 120);
});

test('aceite externo por tonelada materializa frete por tonelada pago ao motorista; vinculado fixo mantém o fixo', async () => {
  limparRegistros();
  const supabase = makeSupabase(seedMisto());
  const chamada = await service.criarChamada(supabase, {
    empresaId: EMPRESA, user: GESTOR, origem: 'Fazenda A', destino: 'Armazém B',
    pesoTotalKg: 60000, modalidadeValor: 'valor_por_tonelada', valorUnitario: 100,
    escopoMotoristas: 'frota_e_externo',
  });
  const ofertaExt = chamada.ofertas.find((o) => o.motorista_id === 'ext-1');
  await service.aceitarOferta(supabase, {
    empresaId: EMPRESA, offerId: ofertaExt.id, motoristaId: 'ext-1', user: { uid: 'ext-1' },
  });
  assert.equal(fretesCriados.length, 1);
  assert.equal(fretesCriados[0].empresaIdOverride, EMPRESA);
  assert.equal(fretesCriados[0].body.modalidade_calculo, 'por_tonelada');
  assert.equal(fretesCriados[0].body.valor_tonelada, 100);
  assert.equal(fretesCriados[0].body.toneladas, 20); // min(capacidade, peso)
  assert.equal(fretesCriados[0].body.valor_frete, 2000);
  assert.equal(fretesCriados[0].body.quem_recebeu, 'motorista');

  limparRegistros();
  const supabase2 = makeSupabase(seedMisto());
  const fixa = await service.criarChamada(supabase2, {
    empresaId: EMPRESA, user: GESTOR, origem: 'Origem A', destino: 'Destino B',
    pesoTotalKg: 30000, valorPorCaminhao: 2500, escopoMotoristas: 'frota_propria',
  });
  const ofertaVin = fixa.ofertas.find((o) => o.motorista_id === 'vin-com');
  await service.aceitarOferta(supabase2, {
    empresaId: EMPRESA, offerId: ofertaVin.id, motoristaId: 'vin-com', user: { uid: 'vin-com' },
  });
  assert.equal(fretesCriados[0].body.modalidade_calculo, 'valor_fixo');
  assert.equal(fretesCriados[0].body.valor_frete, 2500);
  assert.equal(fretesCriados[0].body.quem_recebeu, undefined);
});

test('modalidade, escopo e coordenada inválidos são 422 tipados sem gravar chamada', async () => {
  limparRegistros();
  const supabase = makeSupabase(seedMisto());
  const base = {
    empresaId: EMPRESA, user: GESTOR, origem: 'Origem A', destino: 'Destino B', pesoTotalKg: 10000,
  };
  await assert.rejects(service.criarChamada(supabase, { ...base, modalidadeValor: 'por_km' }),
    (e) => e.status === 422 && e.code === 'modalidade_valor_invalida');
  await assert.rejects(service.criarChamada(supabase, { ...base, escopoMotoristas: 'todos' }),
    (e) => e.status === 422 && e.code === 'escopo_motoristas_invalido');
  await assert.rejects(service.criarChamada(supabase, { ...base, origemLatitude: 999 }),
    (e) => e.status === 422 && e.code === 'origem_latitude_invalida');
  await assert.rejects(service.criarChamada(supabase, { ...base, origemLongitude: -999 }),
    (e) => e.status === 422 && e.code === 'origem_longitude_invalida');
  assert.equal(supabase._db.freight_calls.length, 0);
});

test('composição bitrem: carretas ativas somam, carreta inativa e cavalo não entram, composição inativa é desconhecida', async () => {
  limparRegistros();
  const seed = seedMotoristas([{ id: 'm-bitrem' }, { id: 'm-inativa' }]);
  const supabase = makeSupabase({
    ...seed,
    driver_vehicle_assignments: [
      {
        driver_id: 'm-bitrem', asset_id: null, composition_id: 'comp-bitrem',
        empresa_id: EMPRESA, assignment_status: 'active', valid_until: null,
      },
      {
        driver_id: 'm-inativa', asset_id: null, composition_id: 'comp-inativa',
        empresa_id: EMPRESA, assignment_status: 'active', valid_until: null,
      },
    ],
    vehicle_compositions: [
      { id: 'comp-bitrem', empresa_id: EMPRESA, status: 'active', metadata: {} },
      { id: 'comp-inativa', empresa_id: EMPRESA, status: 'inactive', metadata: { capacity_kg: 50000 } },
    ],
    vehicle_composition_members: [
      { composition_id: 'comp-bitrem', asset_id: 'cavalo', member_role: 'primary_power', valid_until: null },
      { composition_id: 'comp-bitrem', asset_id: 'carreta-1', member_role: 'trailer', valid_until: null },
      { composition_id: 'comp-bitrem', asset_id: 'carreta-2', member_role: 'trailer', valid_until: null },
      { composition_id: 'comp-bitrem', asset_id: 'carreta-inativa', member_role: 'trailer', valid_until: null },
      { composition_id: 'comp-inativa', asset_id: 'carreta-3', member_role: 'trailer', valid_until: null },
    ],
    fleet_assets: [
      // Cavalo com "capacidade" cadastrada não pode inflar o conjunto.
      { id: 'cavalo', empresa_id: EMPRESA, status: 'active', plate: 'CAV1A11', useful_capacity_kg: 90000, metadata: {} },
      { id: 'carreta-1', empresa_id: EMPRESA, status: 'active', plate: 'CAR1A11', useful_capacity_kg: 18000, metadata: { tipo_carreta: 'Graneleiro' } },
      { id: 'carreta-2', empresa_id: EMPRESA, status: 'active', plate: 'CAR2A22', useful_capacity_kg: 17000, metadata: {} },
      { id: 'carreta-inativa', empresa_id: EMPRESA, status: 'inactive', plate: 'CAR3A33', useful_capacity_kg: 30000, metadata: {} },
      { id: 'carreta-3', empresa_id: EMPRESA, status: 'active', plate: 'CAR4A44', useful_capacity_kg: 40000, metadata: {} },
    ],
  });
  const preview = await service.preview(supabase, { empresaId: EMPRESA, pesoTotalKg: 35000 });
  const bitrem = preview.candidatos.find((c) => c.motorista_id === 'm-bitrem');
  assert.equal(bitrem.capacidade_kg, 35000); // 18t + 17t, sem cavalo nem inativa
  assert.equal(bitrem.equipamento, 'Graneleiro');
  assert.equal(bitrem.selecionado_no_calculo, true);
  const inativa = preview.candidatos.find((c) => c.motorista_id === 'm-inativa');
  assert.equal(inativa.capacidade_kg, null);
  assert.equal(preview.caminhoes_necessarios, 1);
  assert.equal(preview.suficiente, true);
});

// Defeito A2 corrigido na Frente G: minhasOfertas do vinculado com comissão
// devolve só a comissão; o externo continua vendo o bruto integral.
test('minhasOfertas do comissionado não expõe o valor bruto, só a comissão', async () => {
  const supabase = makeSupabase(seedMisto());
  await service.criarChamada(supabase, {
    empresaId: EMPRESA, user: GESTOR, origem: 'Origem A', destino: 'Destino B',
    pesoTotalKg: 30000, valorPorCaminhao: 3000, escopoMotoristas: 'frota_e_externo',
  });
  const minhas = await service.minhasOfertas(supabase, { empresaId: EMPRESA, motoristaId: 'vin-com' });
  assert.equal(minhas[0].valor_motorista_estimado, 300);
  assert.equal(minhas[0].comissao_percentual, 10);
  assert.equal(minhas[0].valor_bruto_estimado, null);
  assert.equal(minhas[0].chamada.valor_unitario, null);
  assert.equal(minhas[0].chamada.valor_por_caminhao, null);

  // Vinculado sem comissão: nenhum valor.
  const sem = await service.minhasOfertas(supabase, { empresaId: EMPRESA, motoristaId: 'vin-sem' });
  assert.equal(sem[0].valor_motorista_estimado, null);
  assert.equal(sem[0].valor_bruto_estimado, null);
  assert.equal(sem[0].chamada.valor_unitario, null);
  assert.equal(sem[0].chamada.valor_por_caminhao, null);

  // Externo: bruto integral visível (é o valor que ele recebe).
  const ext = await service.minhasOfertas(supabase, { empresaId: 'empresa-autonomo-1', motoristaId: 'ext-1' });
  assert.equal(ext[0].valor_motorista_estimado, 3000);
  assert.equal(ext[0].valor_bruto_estimado, 3000);
  assert.equal(ext[0].chamada.valor_unitario, 3000);
  assert.equal(ext[0].chamada.valor_por_caminhao, 3000);
});
