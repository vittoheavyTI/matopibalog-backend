'use strict';
const test = require('node:test'); const assert = require('node:assert/strict');
const d = require('../services/conversasDomain');
test('telefone BR normaliza, mascara e hash nao expoe numero', () => {
  assert.equal(d.normalizarTelefoneBR('(77) 99999-0000'), '5577999990000');
  assert.equal(d.mascararTelefone('5577999990000'), '+55 (77) *****-0000');
  assert.equal(d.hashTelefone('5577999990000').includes('99999'), false);
  assert.equal(d.normalizarTelefoneBR('123'), null);
});
test('canal do usuario vence empresa e Teams usa UPN separado', () => {
  assert.equal(d.canalPreferido({ usuario: { canal_preferido: 'teams' }, empresa: { canal_preferido: 'whatsapp' } }), 'teams');
  assert.match(d.linksContatoConversas({ email: 'login@x.com', teamsUpn: 'teams@empresa.com' }).teams, /teams%40empresa/);
});
test('envio fail-closed sem canal conectado ou servico ativo', () => {
  assert.equal(d.podeEnviar({ escopo: 'suporte', canal: { status: 'desconectado' } }).ok, false);
  assert.equal(d.podeEnviar({ escopo: 'empresa', canal: { status: 'conectado' }, servico: { status: 'nao_contratado' } }).codigo, 'servico_nao_contratado');
  assert.equal(d.podeEnviar({ escopo: 'empresa', canal: { status: 'conectado' }, servico: { status: 'ativo' } }).ok, true);
});
test('campanha exige consentimento e respeita SAIR/optout', () => {
  assert.equal(d.ehOptout(' SAIR '), true);
  assert.equal(d.elegibilidadeCampanha({ usuario: { telefone: '77999990000' } }).ok, false);
  assert.equal(d.elegibilidadeCampanha({ usuario: { telefone: '77999990000', conversas_consentimento_em: '2026-12-16' }, optouts: [{ escopo: 'campanhas' }] }).status, 'bloqueado_optout');
});
