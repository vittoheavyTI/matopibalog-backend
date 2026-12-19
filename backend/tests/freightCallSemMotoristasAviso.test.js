'use strict';
// Frente R (2026-12-19): aviso ao gestor quando a chamada fecha
// sem_motoristas por recusa total/parcial. Sem redistribuição automática.
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  service, makeSupabase, seedMotoristas, limparRegistros, notificacoesEmpresa,
  setFalharNotificacaoEmpresa, EMPRESA, GESTOR,
} = require('./freightCallFakeSupabase');

function cenario({ ofertas, necessarios = 1, status = 'aberta', vencida = false, unidade = 'unidade-1' }) {
  return {
    ...seedMotoristas([{ id: 'm1', capacidade: 20000 }, { id: 'm2', capacidade: 20000 }]),
    freight_calls: [{
      id: 'c1', empresa_id: EMPRESA, origem: 'Fazenda A', destino: 'Armazém B',
      peso_total_kg: 20000, valor_por_caminhao: 3000, modalidade_valor: 'valor_fixo_caminhao',
      valor_unitario: 3000, escopo_motoristas: 'frota_propria', pontos_coleta: [],
      equipamento: null, caminhoes_necessarios: necessarios, status,
      unidade_operacional_id: unidade,
      expires_at: new Date(Date.now() + (vencida ? -60000 : 3600000)).toISOString(),
      created_by: GESTOR.uid, created_at: new Date().toISOString(),
    }],
    freight_call_offers: ofertas,
  };
}
function oferta(id, motoristaId, status = 'pendente') {
  return {
    id, empresa_id: EMPRESA, motorista_empresa_id: EMPRESA, call_id: 'c1',
    motorista_id: motoristaId, capacidade_kg: 20000, equipamento: null, fracoes: [],
    mostrar_valor: false, valor_bruto_estimado: 3000, valor_motorista_estimado: null,
    comissao_percentual: null, vinculo_tipo: 'vinculado', status,
    created_at: new Date().toISOString(),
  };
}
const avisos = () => notificacoesEmpresa.filter((n) => n.dados.tipo === 'freight_call_sem_motoristas');

test('recusa total avisa gestor uma vez, com unidade/permissão/dedupe e criador dentro', async () => {
  limparRegistros();
  const supabase = makeSupabase(cenario({ ofertas: [oferta('o1', 'm1')] }));
  const r = await service.recusarOferta(supabase, { empresaId: EMPRESA, offerId: 'o1', motoristaId: 'm1' });
  assert.equal(r.chamada_status, 'sem_motoristas');
  assert.equal(avisos().length, 1);
  const [a] = avisos();
  assert.equal(a.empresaId, EMPRESA);
  assert.equal(a.dados.titulo, 'Chamada de frete encerrou sem motoristas');
  assert.match(a.dados.mensagem, /Fazenda A para Armazém B \(0\/1/);
  assert.match(a.dados.mensagem, /Abra uma nova chamada/);
  assert.equal(a.dados.entidade_tipo, 'freight_call');
  assert.equal(a.dados.dedupe_key, 'freight_call_sem_motoristas:c1');
  assert.equal(a.opcoes.permissao, 'freight.create');
  assert.equal(a.opcoes.unidade_operacional_id, 'unidade-1');
  assert.equal(a.opcoes.excluir_usuario_id, undefined);
  // Repetição não duplica.
  await service.recusarOferta(supabase, { empresaId: EMPRESA, offerId: 'o1', motoristaId: 'm1' });
  assert.equal(avisos().length, 1);
});

test('duas ofertas: só a última recusa avisa; simultâneas não duplicam', async () => {
  limparRegistros();
  const supabase = makeSupabase(cenario({ ofertas: [oferta('o1', 'm1'), oferta('o2', 'm2')] }));
  await service.recusarOferta(supabase, { empresaId: EMPRESA, offerId: 'o1', motoristaId: 'm1' });
  assert.equal(avisos().length, 0);
  await service.recusarOferta(supabase, { empresaId: EMPRESA, offerId: 'o2', motoristaId: 'm2' });
  assert.equal(avisos().length, 1);

  limparRegistros();
  const s2 = makeSupabase(cenario({ ofertas: [oferta('o1', 'm1'), oferta('o2', 'm2')] }));
  await Promise.all([
    service.recusarOferta(s2, { empresaId: EMPRESA, offerId: 'o1', motoristaId: 'm1' }),
    service.recusarOferta(s2, { empresaId: EMPRESA, offerId: 'o2', motoristaId: 'm2' }),
  ]);
  assert.equal(avisos().length, 1);
});

test('parcial 1/2 avisa com título parcial; preenchida/cancelada/vencida não avisam', async () => {
  limparRegistros();
  const supabase = makeSupabase(cenario({
    necessarios: 2, ofertas: [oferta('o1', 'm1', 'aceita'), oferta('o2', 'm2')],
  }));
  const r = await service.recusarOferta(supabase, { empresaId: EMPRESA, offerId: 'o2', motoristaId: 'm2' });
  assert.equal(r.chamada_status, 'sem_motoristas');
  assert.equal(avisos().length, 1);
  assert.equal(avisos()[0].dados.titulo, 'Chamada de frete encerrou parcialmente');
  assert.match(avisos()[0].dados.mensagem, /\(1\/2/);

  for (const status of ['preenchida', 'cancelada']) {
    limparRegistros();
    const s = makeSupabase(cenario({ status, ofertas: [oferta('o1', 'm1')] }));
    await service.recusarOferta(s, { empresaId: EMPRESA, offerId: 'o1', motoristaId: 'm1' }).catch(() => {});
    assert.equal(avisos().length, 0, status);
  }
  limparRegistros();
  const sv = makeSupabase(cenario({ vencida: true, ofertas: [oferta('o1', 'm1')] }));
  await service.recusarOferta(sv, { empresaId: EMPRESA, offerId: 'o1', motoristaId: 'm1' }).catch(() => {});
  assert.equal(avisos().length, 0);
});

test('pré-133: CAS do backend fecha e avisa uma vez', async () => {
  limparRegistros();
  const supabase = makeSupabase(cenario({ ofertas: [oferta('o1', 'm1')] }));
  const rpcOriginal = supabase.rpc;
  supabase.rpc = async (nome, params) => {
    const res = await rpcOriginal(nome, params);
    if (nome === 'freight_call_decline' && res.data?.code === 'recusada') {
      supabase._db.freight_calls[0].status = 'aberta'; // RPC antiga não fecha
      res.data = { ...res.data, chamada_status: 'aberta' };
    }
    return res;
  };
  const r = await service.recusarOferta(supabase, { empresaId: EMPRESA, offerId: 'o1', motoristaId: 'm1' });
  assert.equal(r.chamada_status, 'sem_motoristas');
  assert.equal(supabase._db.freight_calls[0].status, 'sem_motoristas');
  assert.equal(avisos().length, 1);
});

test('23514 sem 133: derivado avisa com dedupe; repetição não cria segundo aviso distinto', async () => {
  limparRegistros();
  const supabase = makeSupabase(cenario({ ofertas: [oferta('o1', 'm1')] }));
  const rpcOriginal = supabase.rpc;
  supabase.rpc = async (nome, params) => {
    const res = await rpcOriginal(nome, params);
    if (nome === 'freight_call_decline' && res.data?.code === 'recusada') {
      supabase._db.freight_calls[0].status = 'aberta';
      res.data = { ...res.data, chamada_status: 'aberta' };
    }
    return res;
  };
  const fromOriginal = supabase.from;
  supabase.from = (tabela) => {
    const b = fromOriginal(tabela);
    if (tabela !== 'freight_calls') return b;
    const updateOriginal = b.update.bind(b);
    b.update = (patch) => {
      if (patch.status === 'sem_motoristas') {
        b._executar = () => ({ data: null, error: { code: '23514', message: 'check violation' } });
        return b;
      }
      return updateOriginal(patch);
    };
    return b;
  };
  const r = await service.recusarOferta(supabase, { empresaId: EMPRESA, offerId: 'o1', motoristaId: 'm1' });
  assert.equal(r.chamada_status, 'sem_motoristas');
  assert.equal(avisos().length, 1);
  assert.equal(avisos()[0].dados.dedupe_key, 'freight_call_sem_motoristas:c1');
});

test('falha de notificação não derruba a recusa', async () => {
  limparRegistros();
  setFalharNotificacaoEmpresa(true);
  const supabase = makeSupabase(cenario({ ofertas: [oferta('o1', 'm1')] }));
  const r = await service.recusarOferta(supabase, { empresaId: EMPRESA, offerId: 'o1', motoristaId: 'm1' });
  assert.equal(r.chamada_status, 'sem_motoristas');
  assert.equal(supabase._db.freight_call_offers[0].status, 'recusada');
  setFalharNotificacaoEmpresa(false);
});
