'use strict';

// Simulação A2 (2026-12-19): expiração e "redistribuição" da chamada Uber.
// Não existe redistribuição automática no produto (sem re-oferta/cron): a
// chamada vencida expira preguiçosamente nas listagens, o aceite tardio é
// recusado pela RPC e a redistribuição é o gestor abrir NOVA chamada — quem
// já aceitou (frete ativo) não é rechamado por padrão. Estes testes travam
// esse comportamento; se a redistribuição automática entrar, eles devem ser
// revistos junto com a regra nova.

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  service, makeSupabase, seedMotoristas, limparRegistros, fretesCriados,
  EMPRESA, EMPRESA_B, GESTOR,
} = require('./freightCallFakeSupabase');

function chamadaVencida({ ofertas, caminhoesNecessarios = 1, status = 'aberta' }) {
  return {
    freight_calls: [{
      id: 'c-vencida', empresa_id: EMPRESA, origem: 'Fazenda A', destino: 'Armazém B',
      peso_total_kg: 20000, valor_por_caminhao: 3000, modalidade_valor: 'valor_fixo_caminhao',
      valor_unitario: 3000, escopo_motoristas: 'frota_propria', pontos_coleta: [],
      equipamento: null, caminhoes_necessarios: caminhoesNecessarios, status,
      expires_at: new Date(Date.now() - 60000).toISOString(),
      created_by: GESTOR.uid, created_at: new Date(Date.now() - 3600000).toISOString(),
    }],
    freight_call_offers: ofertas,
  };
}

function oferta(id, motoristaId, status = 'pendente', extra = {}) {
  return {
    id, empresa_id: EMPRESA, motorista_empresa_id: EMPRESA, call_id: 'c-vencida',
    motorista_id: motoristaId, capacidade_kg: 20000, equipamento: null, fracoes: [],
    mostrar_valor: false, valor_bruto_estimado: 3000, valor_motorista_estimado: null,
    comissao_percentual: null, vinculo_tipo: 'vinculado', status,
    created_at: new Date().toISOString(), ...extra,
  };
}

test('aceite após o vencimento é 409 chamada_expirada, sem frete e sem consumir a vaga', async () => {
  limparRegistros();
  const supabase = makeSupabase({
    ...seedMotoristas([{ id: 'm1', capacidade: 20000 }, { id: 'm2', capacidade: 20000 }]),
    ...chamadaVencida({ ofertas: [oferta('o1', 'm1'), oferta('o2', 'm2')] }),
  });
  await assert.rejects(
    service.aceitarOferta(supabase, { empresaId: EMPRESA, offerId: 'o1', motoristaId: 'm1', user: { uid: 'm1' } }),
    (e) => e.status === 409 && e.code === 'chamada_expirada',
  );
  assert.equal(fretesCriados.length, 0);
  // A RPC recusa sem persistir expiração: oferta segue pendente até a listagem.
  assert.equal(supabase._db.freight_call_offers.find((o) => o.id === 'o1').status, 'pendente');
  assert.equal(supabase._db.freight_calls[0].status, 'aberta');

  // A listagem do gestor materializa a expiração (chamada + pendentes) e
  // NENHUMA oferta nova é criada: não há redistribuição automática.
  const itens = await service.listarChamadas(supabase, { empresaId: EMPRESA });
  assert.equal(itens[0].status, 'expirada');
  assert.deepEqual(itens[0].ofertas.map((o) => o.status), ['expirada', 'expirada']);
  assert.equal(supabase._db.freight_call_offers.length, 2);
  assert.equal(supabase._db.freight_calls.length, 1);

  // Depois de expirada, o aceite tardio continua recusado (oferta resolvida).
  await assert.rejects(
    service.aceitarOferta(supabase, { empresaId: EMPRESA, offerId: 'o2', motoristaId: 'm2', user: { uid: 'm2' } }),
    (e) => e.status === 409 && e.code === 'oferta_nao_pendente',
  );
  assert.equal(fretesCriados.length, 0);
});

test('expiração parcial: quem aceitou mantém vaga/frete, pendente expira e nova chamada não rechama quem está em viagem', async () => {
  limparRegistros();
  const supabase = makeSupabase({
    ...seedMotoristas([
      { id: 'm1', capacidade: 20000 }, { id: 'm2', capacidade: 20000 }, { id: 'm3', capacidade: 20000 },
    ]),
    // m1 já tem o frete ativo materializado do aceite anterior.
    fretes: [{ id: 'frete-m1', empresa_id: EMPRESA, motorista_id: 'm1', status: 'ativo' }],
    ...chamadaVencida({
      caminhoesNecessarios: 2,
      ofertas: [
        oferta('o1', 'm1', 'aceita', { frete_id: 'frete-m1' }),
        oferta('o2', 'm2'), oferta('o3', 'm3'),
      ],
    }),
  });
  const itens = await service.listarChamadas(supabase, { empresaId: EMPRESA });
  assert.equal(itens[0].status, 'expirada');
  assert.equal(itens[0].confirmados, 1);
  const porMotorista = Object.fromEntries(itens[0].ofertas.map((o) => [o.motorista_id, o.status]));
  assert.deepEqual(porMotorista, { m1: 'aceita', m2: 'expirada', m3: 'expirada' });

  // Redistribuição = nova chamada do gestor para o restante. Por padrão quem
  // está em viagem (m1) não recebe a nova oferta; m2/m3 voltam a ser chamados.
  const nova = await service.criarChamada(supabase, {
    empresaId: EMPRESA, user: GESTOR, origem: 'Fazenda A', destino: 'Armazém B',
    pesoTotalKg: 20000, valorPorCaminhao: 3000,
  });
  assert.equal(nova.status, 'aberta');
  assert.deepEqual(nova.ofertas.map((o) => o.motorista_id).sort(), ['m2', 'm3']);
  const aceite = await service.aceitarOferta(supabase, {
    empresaId: EMPRESA,
    offerId: nova.ofertas.find((o) => o.motorista_id === 'm2').id,
    motoristaId: 'm2', user: { uid: 'm2' },
  });
  assert.equal(aceite.chamada_status, 'preenchida');
  assert.ok(aceite.frete_id);
});

test('minhasOfertas dispara a expiração preguiçosa e o motorista vê a oferta expirada sem valor', async () => {
  limparRegistros();
  const supabase = makeSupabase({
    ...seedMotoristas([{ id: 'm1', capacidade: 20000 }]),
    ...chamadaVencida({ ofertas: [oferta('o1', 'm1')] }),
  });
  // Sem listarChamadas antes: a própria leitura do motorista expira.
  const minhas = await service.minhasOfertas(supabase, { empresaId: EMPRESA, motoristaId: 'm1' });
  assert.equal(minhas.length, 1);
  assert.equal(minhas[0].status, 'expirada');
  assert.equal(minhas[0].chamada.status, 'expirada');
  assert.equal(minhas[0].valor_bruto_estimado, null);
  assert.equal(minhas[0].chamada.valor_unitario, null);
  assert.equal(supabase._db.freight_calls[0].status, 'expirada');
  assert.equal(supabase._db.freight_call_offers[0].status, 'expirada');
});

test('chamada preenchida vencida não expira nem ressuscita ofertas perdidas', async () => {
  limparRegistros();
  const supabase = makeSupabase({
    ...seedMotoristas([{ id: 'm1', capacidade: 20000 }, { id: 'm2', capacidade: 20000 }]),
    ...chamadaVencida({
      status: 'preenchida',
      ofertas: [oferta('o1', 'm1', 'aceita', { frete_id: 'frete-m1' }), oferta('o2', 'm2', 'perdida')],
    }),
  });
  const itens = await service.listarChamadas(supabase, { empresaId: EMPRESA });
  assert.equal(itens[0].status, 'preenchida');
  assert.deepEqual(
    Object.fromEntries(itens[0].ofertas.map((o) => [o.motorista_id, o.status])),
    { m1: 'aceita', m2: 'perdida' },
  );
});

test('recusa de oferta vencida ainda pendente é aceita como limpeza e não reabre a chamada', async () => {
  limparRegistros();
  const supabase = makeSupabase({
    ...seedMotoristas([{ id: 'm1', capacidade: 20000 }]),
    ...chamadaVencida({ ofertas: [oferta('o1', 'm1')] }),
  });
  const recusa = await service.recusarOferta(supabase, {
    empresaId: EMPRESA, offerId: 'o1', motoristaId: 'm1', reason: 'prazo venceu',
  });
  assert.equal(recusa.oferta.status, 'recusada');
  assert.equal(supabase._db.freight_calls[0].status, 'aberta'); // expira na listagem
  const itens = await service.listarChamadas(supabase, { empresaId: EMPRESA });
  assert.equal(itens[0].status, 'expirada');
  assert.equal(itens[0].ofertas[0].status, 'recusada'); // motivo/desfecho preservados
});

// Defeito A2 corrigido na Frente G: expirarChamadasVencidas filtra por
// empresaId — a listagem da empresa A não expira chamada vencida da B.
test('listarChamadas da empresa A não expira chamada vencida da empresa B', async () => {
  const supabase = makeSupabase({
    ...seedMotoristas([{ id: 'm1', capacidade: 20000 }]),
    freight_calls: [{
      id: 'c-b', empresa_id: EMPRESA_B, origem: 'X', destino: 'Y', peso_total_kg: 10000,
      caminhoes_necessarios: 1, status: 'aberta', pontos_coleta: [],
      expires_at: new Date(Date.now() - 60000).toISOString(),
      created_by: 'gestor-b', created_at: new Date().toISOString(),
    }],
    freight_call_offers: [{
      id: 'o-b', empresa_id: EMPRESA_B, call_id: 'c-b', motorista_id: 'm1',
      status: 'pendente', fracoes: [], created_at: new Date().toISOString(),
    }],
  });
  await service.listarChamadas(supabase, { empresaId: EMPRESA });
  assert.equal(supabase._db.freight_calls[0].status, 'aberta');
  assert.equal(supabase._db.freight_call_offers[0].status, 'pendente');

  // Sem empresa nem callIds explícitos, nenhuma varredura global acontece.
  assert.deepEqual(await service.expirarChamadasVencidas(supabase, null), []);
  assert.equal(supabase._db.freight_calls[0].status, 'aberta');

  // A própria empresa B expira a dela normalmente na listagem dela.
  const itensB = await service.listarChamadas(supabase, { empresaId: EMPRESA_B });
  assert.equal(itensB[0].status, 'expirada');
  assert.equal(supabase._db.freight_call_offers[0].status, 'expirada');
});
