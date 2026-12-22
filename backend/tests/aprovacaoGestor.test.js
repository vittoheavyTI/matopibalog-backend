'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  exigeAprovacaoGestor, decidirAprovacao, ehSchemaAprovacaoAusente,
  mapearItemAprovacaoFrete, mapearItemAprovacaoChamada,
} = require('../services/freights/aprovacaoGestor');
const { buildFreightInsertPayload } = require('../services/freights/freightCreationService');

test('opção desligada por padrão: Comercial fecha direto', () => {
  assert.equal(exigeAprovacaoGestor(null), false);
  assert.equal(exigeAprovacaoGestor({}), false);
  assert.equal(decidirAprovacao({ exige: false, criadorPodeAprovar: false }), 'nao_exigida');
});

test('opção ligada: Comercial aguarda, gestor lançando fecha direto registrado', () => {
  assert.equal(exigeAprovacaoGestor({ exige_aprovacao_gestor_frete: true }), true);
  assert.equal(decidirAprovacao({ exige: true, criadorPodeAprovar: false }), 'aguardando');
  assert.equal(decidirAprovacao({ exige: true, criadorPodeAprovar: true }), 'aprovada');
});

test('frete aguardando nasce pendente com aprovacao_status; sem opção, sem colunas novas', () => {
  const base = {
    body: { origem: 'Luís Eduardo Magalhães, Bahia', destino: 'Salvador, Bahia', modalidade_calculo: 'valor_fixo', valor_frete: 14000 },
    motoristaId: 'mot-1',
    motorista: { empresa_id: 'emp-1', placa_veiculo: 'ABC1D23', percentual_comissao: null, paga_comissao: false },
    empresa: { tipo: 'transportadora' },
    unidadeOperacionalId: null,
  };
  const aguardando = buildFreightInsertPayload({ ...base, aprovacao: { status: 'aguardando', solicitadaPor: 'comercial-1' } });
  assert.equal(aguardando.payload.status, 'pendente');
  assert.equal(aguardando.payload.aprovacao_status, 'aguardando');
  assert.equal(aguardando.payload.aprovacao_solicitada_por, 'comercial-1');
  const direto = buildFreightInsertPayload({ ...base, aprovacao: { status: 'nao_exigida', solicitadaPor: 'comercial-1' } });
  assert.equal(direto.payload.status, 'ativo');
  assert.equal('aprovacao_status' in direto.payload, false);
});

test('schema 140 ausente é reconhecido para 503 nomeado, sem furar a trava', () => {
  assert.equal(ehSchemaAprovacaoAusente({ code: 'PGRST204', message: "Could not find the 'aprovacao_status' column" }), true);
  assert.equal(ehSchemaAprovacaoAusente({ code: '23505', message: 'duplicate key' }), false);
});

test('card do gestor (chamada): cliente contratante, carga, pontos, valor total e quem lançou', () => {
  const item = mapearItemAprovacaoChamada({
    id: 'c1', origem: 'Luís Eduardo Magalhães, Bahia', destino: 'Salvador, Bahia',
    carga_descricao: 'Soja', equipamento: 'Graneleiro',
    pontos_coleta: [{ nome: 'Fazenda Boa Vista', endereco: 'Rod. BA-460, km 12', peso_kg: 50000 }],
    peso_total_kg: 50000, caminhoes_necessarios: 1,
    modalidade_valor: 'valor_fixo_caminhao', valor_por_caminhao: 14000, valor_unitario: 14000,
    cliente_contratante: 'Fazenda Boa Vista',
    observacao_lancamento: 'Coleta só após as 7h',
    aprovacao_solicitada_por: 'comercial-1', created_at: '2026-12-22T01:00:00Z',
  }, { 'comercial-1': 'TESTE Comercial' });
  assert.equal(item.cliente_contratante, 'Fazenda Boa Vista');
  assert.equal(item.carga_descricao, 'Soja');
  assert.equal(item.pontos_coleta[0].nome, 'Fazenda Boa Vista');
  assert.equal(item.valor_total_estimado, 14000);
  assert.equal(item.valor_tonelada, 280);
  assert.equal(item.solicitada_por_nome, 'TESTE Comercial');
  assert.equal(item.destino_exato, 'Salvador, Bahia');
  assert.equal(item.observacao_lancamento, 'Coleta só após as 7h');
});

test('card do gestor (frete): rota estimada, comissão e destino exato', () => {
  const item = mapearItemAprovacaoFrete({
    id: 'f1', origem: 'LEM', destino: 'Salvador', valor_frete: 14000, toneladas: 50,
    placa: 'TST1A11', criado_em: '2026-12-22T01:00:00Z',
    rota_estimativa: {
      resolved_origin: 'Fazenda Boa Vista, Luís Eduardo Magalhães/BA',
      resolved_destination: 'Porto de Salvador, Salvador/BA',
      distance_km: 993.25, duration_minutes: 859, tolls_amount: 210.5,
    },
    motoristas: { placa_veiculo: 'TST1A11', percentual_comissao: 12, paga_comissao: true, usuarios: { nome: 'TESTE Motorista' } },
  });
  assert.equal(item.destino_exato, 'Porto de Salvador, Salvador/BA');
  assert.equal(item.distancia_km, 993.25);
  assert.equal(item.pedagio, 210.5);
  assert.equal(item.comissao_estimada, 1680);
  assert.equal(item.valor_tonelada, 280);
});

test('cliente contratante: opcional no payload, antigo sem cliente fica null no card', () => {
  const { payload } = buildFreightInsertPayload({
    body: { origem: 'LEM', destino: 'Salvador', modalidade_calculo: 'valor_fixo', valor_frete: 14000, cliente_contratante: '  Agro Boa Vista  ' },
    motoristaId: 'mot-1',
    motorista: { empresa_id: 'emp-1', placa_veiculo: 'ABC1D23', percentual_comissao: null, paga_comissao: false },
    empresa: { tipo: 'transportadora' }, unidadeOperacionalId: null,
  });
  assert.equal(payload.cliente_contratante, 'Agro Boa Vista');
  const semCliente = buildFreightInsertPayload({
    body: { origem: 'LEM', destino: 'Salvador', modalidade_calculo: 'valor_fixo', valor_frete: 14000 },
    motoristaId: 'mot-1',
    motorista: { empresa_id: 'emp-1', placa_veiculo: 'ABC1D23', percentual_comissao: null, paga_comissao: false },
    empresa: { tipo: 'transportadora' }, unidadeOperacionalId: null,
  });
  assert.equal('cliente_contratante' in semCliente.payload, false);
  assert.equal(mapearItemAprovacaoFrete({ id: 'f-antigo', origem: 'LEM', destino: 'Salvador' }).cliente_contratante, null);
});
