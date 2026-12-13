const test = require('node:test');
const assert = require('node:assert/strict');
const {
  cnpjValido, formatarCnpj, validarCamposUnidade, validarCentroCusto, progressoSetup,
} = require('../services/estruturaOperacionalDomainService');

test('CNPJ válido formatado e só dígitos; inválido e repetido recusados', () => {
  assert.equal(cnpjValido('11.222.333/0001-81'), true);
  assert.equal(cnpjValido('11222333000181'), true);
  assert.equal(cnpjValido('11.222.333/0001-82'), false);
  assert.equal(cnpjValido('11111111111111'), false);
  assert.equal(cnpjValido('123'), false);
  assert.equal(formatarCnpj('11222333000181'), '11.222.333/0001-81');
});

test('unidade sem CNPJ próprio é válida (unidade, não empresa do grupo)', () => {
  const r = validarCamposUnidade({ cidade: 'Luís Eduardo Magalhães', uf: 'ba' });
  assert.equal(r.ok, true);
  assert.equal(r.dados.documento, null);
  assert.equal(r.dados.pais, 'BR');
  assert.equal(r.dados.moeda, 'BRL');
  assert.equal(r.dados.uf, 'BA');
});

test('filial com CNPJ inválido, CEP curto e moeda errada é recusada com pt-BR', () => {
  const r = validarCamposUnidade({ documento: '11.222.333/0001-82', cep: '47850', moeda: 'real' });
  assert.equal(r.ok, false);
  assert.equal(r.erros.length, 3);
  assert.match(r.erros[0], /CNPJ da filial inválido/);
});

test('filial completa normaliza documento, CEP e responsável', () => {
  const r = validarCamposUnidade({
    documento: '11222333000181', endereco: 'Rod. BR-242, km 10', cep: '47850-000',
    responsavel_nome: '  Gerente da Filial  ',
  });
  assert.equal(r.ok, true);
  assert.equal(r.dados.documento, '11.222.333/0001-81');
  assert.equal(r.dados.cep, '47850000');
  assert.equal(r.dados.responsavel_nome, 'Gerente da Filial');
});

test('centro de custo exige nome e código; vínculo com unidade opcional', () => {
  assert.equal(validarCentroCusto({}).ok, false);
  const r = validarCentroCusto({ nome: 'Operação LEM', codigo: 'CC-100', codigo_erp: '1.01.100' });
  assert.equal(r.ok, true);
  assert.equal(r.dados.unidade_operacional_id, null);
  assert.equal(validarCentroCusto({ nome: 'X', codigo: 'Y', status: 'excluido' }).ok, false);
});

test('progresso do setup guiado reflete o que já existe', () => {
  const vazio = progressoSetup({});
  assert.equal(vazio.concluidos, 0);
  const parcial = progressoSetup({
    unidades: [{ status: 'ativo', documento: '11.222.333/0001-81' }],
    centrosCusto: [{ status: 'ativo' }],
    memberships: [{ status: 'ativo' }],
  });
  assert.equal(parcial.concluidos, 4);
  assert.equal(parcial.passos.find((p) => p.chave === 'regiao').feito, false);
});
