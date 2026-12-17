'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  classificarConta, perfilPermitidoNaMatriz, escopoDoPerfil,
  validarEscopoAtribuicao, rotuloEscopoUsuario,
} = require('../services/permissions/perfilPlanoEstrutura');

const tpl = (stable_key, is_system_baseline = true) => ({ stable_key, is_system_baseline });
const solo = { conta: 'autonomo_solo', estruturaOperacional: false, operationalScopeMode: 'legacy', unidades: [], regioes: [] };
const maisAdmin = { conta: 'autonomo_admin', estruturaOperacional: false, operationalScopeMode: 'legacy', unidades: [], regioes: [] };
const empresaSemEstrutura = { conta: 'empresa', estruturaOperacional: false, operationalScopeMode: 'legacy', unidades: [], regioes: [] };
const empresaComEstrutura = {
  conta: 'empresa', estruturaOperacional: true, operationalScopeMode: 'enforced',
  unidades: [{ id: 'u1', nome: 'Matriz' }], regioes: [{ id: 'r1', nome: 'Oeste' }],
};

test('classificação Solo/+Admin/empresa por entitlement e fallback de nome', () => {
  assert.equal(classificarConta({ empresaTipo: 'autonomo', planoNome: 'Autônomo Solo' }), 'autonomo_solo');
  assert.equal(classificarConta({ empresaTipo: 'autonomo', planoNome: 'Autônomo + Admin' }), 'autonomo_admin');
  assert.equal(classificarConta({ empresaTipo: 'autonomo', planoNome: 'Renomeado', painelAdministrador: true }), 'autonomo_admin');
  assert.equal(classificarConta({ empresaTipo: 'autonomo', planoNome: 'Renomeado', painelAdministrador: false }), 'autonomo_solo');
  assert.equal(classificarConta({ empresaTipo: 'transportadora', planoNome: 'Start' }), 'empresa');
});

test('Solo sem painel; +Admin só Administrador', () => {
  for (const key of ['administrador', 'gestor', 'operador', 'gerente_regional', 'financeiro']) {
    assert.equal(perfilPermitidoNaMatriz(solo, tpl(key)), false, key);
  }
  assert.equal(perfilPermitidoNaMatriz(maisAdmin, tpl('administrador')), true);
  for (const key of ['gestor', 'operador', 'gerente_filial', 'comercial']) {
    assert.equal(perfilPermitidoNaMatriz(maisAdmin, tpl(key)), false, key);
  }
  assert.equal(perfilPermitidoNaMatriz(maisAdmin, tpl('personalizado_x', false)), false);
});

test('empresa libera básicos, hierárquicos, especialistas e personalizados', () => {
  for (const key of ['administrador', 'gestor', 'operador', 'gerente_frota', 'gerente_filial',
    'gerente_regional', 'gerente_nacional', 'financeiro', 'comercial']) {
    assert.equal(perfilPermitidoNaMatriz(empresaSemEstrutura, tpl(key)), true, key);
  }
  assert.equal(perfilPermitidoNaMatriz(empresaSemEstrutura, tpl('meu_perfil', false)), true);
});

test('motorista, embarcador e suporte nunca são equipe do cliente', () => {
  for (const ctx of [solo, maisAdmin, empresaSemEstrutura, empresaComEstrutura]) {
    for (const key of ['motorista', 'embarcador', 'analista_suporte',
      'analista_junior_suporte_ti', 'analista_pleno_suporte_ti',
      'analista_senior_gerente_suporte_ti']) {
      assert.equal(perfilPermitidoNaMatriz(ctx, tpl(key)), false, key);
    }
  }
});

test('sem estrutura: hierárquico com escopo empresa inteira honesto', () => {
  const escopo = escopoDoPerfil(empresaSemEstrutura, 'gerente_regional');
  assert.equal(escopo.isolamento, false);
  assert.match(escopo.rotulo, /empresa inteira/);
  const ok = validarEscopoAtribuicao(empresaSemEstrutura, tpl('gerente_regional'), {});
  assert.equal(ok.ok, true);
  assert.equal(ok.membership, null);
  const isolado = validarEscopoAtribuicao(empresaSemEstrutura, tpl('gerente_regional'),
    { regiao_operacional_id: 'r1' });
  assert.equal(isolado.ok, false);
  assert.equal(isolado.status, 403);
});

test('com estrutura aplicada: filial exige unidade e região exige região', () => {
  assert.equal(validarEscopoAtribuicao(empresaComEstrutura, tpl('gerente_filial'), {}).ok, false);
  const filial = validarEscopoAtribuicao(empresaComEstrutura, tpl('gerente_filial'),
    { unidade_operacional_id: 'u1' });
  assert.equal(filial.ok, true);
  assert.deepEqual(filial.membership,
    { scope_level: 'LOCAL', unidade_operacional_id: 'u1', regiao_operacional_id: null });
  assert.match(filial.rotulo, /Filial Matriz/);

  assert.equal(validarEscopoAtribuicao(empresaComEstrutura, tpl('gerente_regional'), {}).ok, false);
  const regional = validarEscopoAtribuicao(empresaComEstrutura, tpl('gerente_regional'),
    { regiao_operacional_id: 'r1' });
  assert.equal(regional.ok, true);
  assert.equal(regional.membership.scope_level, 'REGIONAL');
  assert.match(regional.rotulo, /Região Oeste/);

  assert.equal(validarEscopoAtribuicao(empresaComEstrutura, tpl('gerente_filial'),
    { unidade_operacional_id: 'outra-empresa' }).ok, false);
});

test('gerente nacional recebe GLOBAL da empresa', () => {
  const nacional = validarEscopoAtribuicao(empresaComEstrutura, tpl('gerente_nacional'), {});
  assert.equal(nacional.ok, true);
  assert.equal(nacional.membership.scope_level, 'GLOBAL');
  const jaTem = validarEscopoAtribuicao(empresaComEstrutura, tpl('gerente_nacional'), {},
    [{ status: 'ativo', scope_level: 'GLOBAL', grupo_id: null }]);
  assert.equal(jaTem.membership, null);
});

test('vínculo existente satisfaz atribuição sem duplicar', () => {
  const r = validarEscopoAtribuicao(empresaComEstrutura, tpl('gerente_regional'), {},
    [{ status: 'ativo', scope_level: 'REGIONAL', regiao_operacional_id: 'r1', grupo_id: null }]);
  assert.equal(r.ok, true);
  assert.equal(r.membership, null);
  assert.match(r.rotulo, /Região Oeste/);
});

test('downgrade: selo mostra isolamento congelado e acesso legado mantido', () => {
  const rotulo = rotuloEscopoUsuario(empresaSemEstrutura, 'gerente_filial',
    [{ status: 'ativo', scope_level: 'LOCAL', unidade_operacional_id: 'u1', grupo_id: null }]);
  assert.match(rotulo, /congelado/);
  assert.match(rotulo, /legado mantido/);
  assert.equal(rotuloEscopoUsuario(empresaSemEstrutura, 'operador', []),
    'Escopo: empresa inteira');
  assert.match(rotuloEscopoUsuario(empresaComEstrutura, 'gerente_regional', []),
    /sem vínculo/);
});
