'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  exigeAprovacaoGestor, decidirAprovacao, ehSchemaAprovacaoAusente,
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
