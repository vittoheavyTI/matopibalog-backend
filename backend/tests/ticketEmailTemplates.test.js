'use strict';
// Templates de e-mail dos chamados editáveis pelo super-admin.
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  TEMPLATES_PADRAO, validarTemplate, validarModelo, configEfetiva,
  renderizarEmail, previa,
} = require('../services/ticketEmailTemplates');

test('catálogo cobre todos os e-mails automáticos do chamado', () => {
  for (const chave of [
    'criado', 'mensagem', 'assumido_super_admin', 'autorizacao_gestor',
    'autorizacao_gestor_copia', 'autorizacao_autorizada', 'autorizacao_recusada',
    'acao_assumir', 'acao_transferir', 'acao_escalar', 'acao_pausar',
    'acao_retomar', 'acao_aprovacao_pausa', 'acao_resolver',
    'acao_assumir_e_resolver', 'acao_reabrir', 'acao_prioridade',
    'acao_setor', 'acao_agendar', 'acao_cancelar_agendamento', 'acao_mover',
  ]) assert.ok(TEMPLATES_PADRAO[chave], chave);
});

test('padrão renderiza igual ao texto histórico', () => {
  const criado = renderizarEmail(null, 'criado', {
    numero: 1004, titulo: 'Teste', severidade: 'S3', primeira_resposta_min: 120,
  });
  assert.equal(criado.assunto, '[Matopiba Log] Chamado ML-1004 aberto — Teste');
  assert.match(criado.corpo, /Primeira resposta em até 120 min/);
  const gestor = renderizarEmail(null, 'autorizacao_gestor', {
    numero: 1, titulo: 'Acesso', solicitante: 'Maria', permissao: 'x.view',
    justificativa: 'preciso', link_autorizar: 'https://exemplo/autorizar',
    link_recusar: 'https://exemplo/recusar',
  });
  assert.match(gestor.corpo, /Autorizar: https:\/\/exemplo\/autorizar/);
  assert.match(gestor.corpo, /Recusar: https:\/\/exemplo\/recusar/);
});

test('personalizado vale; desativado não envia', () => {
  const salvo = { templates: { criado: { assunto: 'Oi ML-{{numero}}', corpo: 'Texto novo {{titulo}}', ativo: true } } };
  assert.equal(renderizarEmail(salvo, 'criado', { numero: 7, titulo: 'X' }).assunto, 'Oi ML-7');
  const desligado = { templates: { mensagem: { assunto: 'A', corpo: 'B', ativo: false } } };
  assert.equal(renderizarEmail(desligado, 'mensagem', { numero: 7 }), null);
});

test('variável desconhecida e link fora do gestor não salvam', () => {
  assert.equal(validarTemplate('criado', { assunto: 'A {{token}}', corpo: 'B' }).ok, false);
  assert.equal(validarTemplate('autorizacao_gestor_copia', {
    assunto: 'A', corpo: 'clique {{link_autorizar}}',
  }).ok, false);
  assert.equal(validarTemplate('criado', { assunto: 'A\nB', corpo: 'C' }).ok, false);
  assert.equal(validarTemplate('inexistente', { assunto: 'A', corpo: 'B' }).ok, false);
});

test('gestor: links obrigatórios e não desativa', () => {
  const semLinks = validarTemplate('autorizacao_gestor', { assunto: 'A', corpo: 'sem links' });
  assert.equal(semLinks.ok, false);
  assert.match(semLinks.erro, /link_autorizar/);
  const desligado = validarTemplate('autorizacao_gestor', {
    assunto: 'A', corpo: '{{link_autorizar}} {{link_recusar}}', ativo: false,
  });
  assert.equal(desligado.ok, false);
});

test('salvo inválido cai no padrão, nunca quebra nem vaza variável', () => {
  const corrompido = { templates: { criado: { assunto: '{{token}}', corpo: '' } } };
  const r = renderizarEmail(corrompido, 'criado', { numero: 9, titulo: 'Y', severidade: 'S2', primeira_resposta_min: 60 });
  assert.equal(r.assunto, '[Matopiba Log] Chamado ML-9 aberto — Y');
  assert.equal(configEfetiva(corrompido).templates.criado.personalizado, false);
  assert.equal(configEfetiva(null).templates.criado.atual.ativo, true);
});

test('prévia usa exemplo sem token real', () => {
  const p = previa('autorizacao_gestor', TEMPLATES_PADRAO.autorizacao_gestor);
  assert.equal(p.ok, true);
  assert.match(p.corpo, /EXEMPLO-SEM-TOKEN-REAL/);
  assert.equal(previa('criado', { assunto: '{{senha}}', corpo: 'x' }).ok, false);
});

test('modelos do analista: variáveis de uma chave validadas', () => {
  assert.equal(validarModelo('atualizacao', { assunto: 'Oi {codigo}', corpo: 'Olá {solicitante}' }).ok, true);
  assert.equal(validarModelo('atualizacao', { assunto: 'Oi {token}', corpo: 'x' }).ok, false);
  const efetiva = configEfetiva({ modelos: { atualizacao: { assunto: 'Novo {codigo}', corpo: 'Corpo' } } });
  assert.equal(efetiva.modelos.atualizacao.atual.assunto, 'Novo {codigo}');
  assert.equal(efetiva.modelos.documentos.personalizado, false);
});
