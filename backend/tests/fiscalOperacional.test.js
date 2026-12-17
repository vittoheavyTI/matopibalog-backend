'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const op = require('../services/fiscal/operacional');

const dadosCompletos = {
  tomador: { nome: 'Empresa Tomadora', documento: '11.222.333/0001-81' },
  destinatario: { nome: 'Cliente', documento: '529.982.247-25' },
  carga: { descricao: 'Soja a granel', peso_kg: 30000, valor_mercadoria: 90000 },
  origem: { municipio: 'Luís Eduardo Magalhães', uf: 'BA', codigo_ibge: '2919553' },
  destino: { municipio: 'Barreiras', uf: 'BA', codigo_ibge: '2903201' },
  itens: [{ descricao: 'Soja', ncm: '12019000', quantidade: 30, valor_unitario: 3000 }],
  impostos: { icms_aliquota: 12, iss_aliquota: 5 },
  codigo_servico: '16.01', responsavel: 'Setor fiscal',
};
const ctx = { empresa_cnpj: '11.222.333/0001-81', configurado: true, modo: 'erp_cliente', placa: 'ABC1D23', motorista_nome: 'Motorista' };

test('documentoValido CPF/CNPJ', () => {
  assert.equal(op.documentoValido('529.982.247-25'), true);
  assert.equal(op.documentoValido('11.222.333/0001-81'), true);
  assert.equal(op.documentoValido('111.111.111-11'), false);
  assert.equal(op.documentoValido('123'), false);
});
test('sem pendências nos 4 tipos com dados completos', () => {
  for (const tipo of ['cte', 'mdfe', 'nfe', 'nfse']) {
    assert.deepEqual(op.pendenciasPorTipo(tipo, dadosCompletos, ctx), [], tipo);
  }
});
test('pendências apontam tomador, carga, UF/IBGE, itens e impostos', () => {
  const codigos = op.pendenciasPorTipo('cte', {}, ctx).map((p) => p.codigo);
  for (const c of ['responsavel_fiscal', 'tomador_nome', 'tomador_documento', 'origem_uf', 'destino_ibge', 'carga_peso', 'imposto_icms']) {
    assert.ok(codigos.includes(c), c);
  }
  assert.ok(op.pendenciasPorTipo('nfe', {}, ctx).some((p) => p.codigo === 'itens'));
  assert.ok(op.pendenciasPorTipo('nfse', {}, ctx).some((p) => p.codigo === 'codigo_servico'));
  assert.ok(op.pendenciasPorTipo('nfse', {}, ctx).some((p) => p.codigo === 'imposto_iss'));
});
test('ERP não configurado vira pendência; manual não exige integração', () => {
  assert.ok(op.pendenciasPorTipo('cte', dadosCompletos, { ...ctx, configurado: false }).some((p) => p.codigo === 'integracao'));
  assert.deepEqual(op.pendenciasPorTipo('cte', dadosCompletos, { ...ctx, configurado: false, modo: 'manual' }), []);
});
test('montarPayload liga frete e remove segredos', () => {
  const payload = op.montarPayload('cte', { id: 'f1', placa: 'ABC1D23', origem: 'LEM', destino: 'Barreiras', valor_frete: 5000 },
    { ...dadosCompletos, impostos: { icms_aliquota: 12, token: 'segredo' } }, { nome: 'Empresa', cnpj: '11222333000181' });
  assert.equal(payload.frete.id, 'f1'); assert.equal(payload.valor_total, 5000);
  assert.equal(payload.impostos.token, undefined);
});
test('resumoEstados conta fila, pendências e erros', () => {
  const r = op.resumoEstados([
    { status: 'na_fila', pendencias: [] }, { status: 'autorizado', pendencias: [{}] },
    { status: 'contingencia', pendencias: [] }, { status: 'erro_temporario', pendencias: [] },
  ]);
  assert.deepEqual(r, { total: 4, com_pendencias: 1, na_fila: 1, autorizado: 1, rejeitado: 0, contingencia: 1, erro: 1 });
});

const pacote = require('../services/fiscal/pacoteMotorista');
test('pacote só inclui autorizados e canais/status honestos', () => {
  const docs = [{ id: '1', tipo: 'cte', status: 'autorizado' }, { id: '2', tipo: 'mdfe', status: 'na_fila' }];
  assert.deepEqual(pacote.documentosDoPacote(docs).map((d) => d.id), ['1']);
  assert.deepEqual(pacote.normalizarCanais({ whatsapp: true }), { app: true, whatsapp: true, email: false });
  assert.equal(pacote.statusInicial({ app: true, whatsapp: true, email: false }).whatsapp, 'pendente_conector');
});
