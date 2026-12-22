'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fio = require('../services/fretes/freteEmailFioService');

test('fio: assunto idêntico e cabeçalhos respondem na raiz', () => {
  const base = { entidadeTipo: 'chamada_frete', entidadeId: 'abc-123', origem: 'LEM', destino: 'Salvador' };
  assert.equal(fio.assuntoFio(base), fio.assuntoFio(base));
  const primeiro = fio.cabecalhosFio({ ...base, passo: 'lancamento', primeiro: true });
  const aprovado = fio.cabecalhosFio({ ...base, passo: 'aprovado' });
  assert.equal(aprovado.inReplyTo, primeiro.messageId);
  assert.equal(aprovado.references, primeiro.messageId);
  assert.notEqual(aprovado.messageId, primeiro.messageId);
});

test('fio: enviarPassoFrete usa mesmo assunto e nome do gestor no corpo', async () => {
  const enviados = [];
  const r = await fio.enviarPassoFrete({
    empresaId: 'e1', entidadeTipo: 'chamada_frete', entidadeId: 'abc-123',
    origem: 'LEM', destino: 'Salvador', passo: 'aprovado',
    titulo: 'Frete aprovado por Maria Gestora.',
    detalhes: ['Observação do gestor: ok'],
    destinatarios: ['comercial@empresa.com.br'],
    enviar: async (msg) => { enviados.push(msg); return { enviado: true }; },
  });
  assert.equal(r.enviado, true);
  assert.match(enviados[0].texto, /Maria Gestora/);
  assert.equal(enviados[0].cabecalhos.inReplyTo, fio.messageIdRaiz('chamada_frete', 'abc-123'));
});
