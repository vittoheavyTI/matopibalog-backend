'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const central = require('../services/assinaturas/central');

test('modelo e envelope validam signatários, ordem e testemunha', () => {
  const { modelo, erros } = central.normalizarModelo({ nome: 'Contrato motorista', conteudo: 'Conteúdo contratual de teste com tamanho suficiente.' });
  assert.deepEqual(erros, []);
  const r = central.normalizarEnvelope({
    titulo: 'Contrato de teste', documento_texto: modelo.conteudo,
    signatarios: [
      { nome: 'Testemunha', email: 'testemunha@teste.local', papel: 'testemunha', ordem: 9 },
      { nome: 'Motorista', email: 'motorista@teste.local', papel: 'signatario', ordem: 2 },
    ],
  }, modelo, new Date('2026-12-17T12:00:00Z'));
  assert.deepEqual(r.erros, []);
  assert.deepEqual(r.signatarios.map((s) => [s.ordem, s.papel]), [[1, 'signatario'], [2, 'testemunha']]);
  assert.match(r.envelope.documento_hash, /^[0-9a-f]{64}$/);
});

test('fluxo descartável: ordem, OTP, consentimento, conclusão, recusa e expiração', () => {
  const { envelope, signatarios } = central.normalizarEnvelope({
    titulo: 'Teste', documento_texto: 'Documento descartável para validar assinatura.',
    signatarios: [
      { nome: 'Um', email: 'um@teste.local', ordem: 1 },
      { nome: 'Dois', email: 'dois@teste.local', papel: 'testemunha', ordem: 2 },
    ],
  }, null, new Date('2026-12-17T12:00:00Z'));
  const estado = signatarios.map((s, i) => ({ ...s, id: String(i + 1), status: 'pendente' }));
  assert.equal(central.signatarioAtual(estado).email, 'um@teste.local');
  const codigo = central.novoOtp();
  assert.match(codigo, /^\d{6}$/);
  assert.equal(central.compararHash(central.hashSegredo(`1:${codigo}`), central.hashSegredo(`1:${codigo}`)), true);
  estado[0].status = 'assinado';
  assert.equal(central.signatarioAtual(estado).papel, 'testemunha');
  estado[1].status = 'assinado';
  assert.equal(central.statusEnvelope(envelope, estado), 'concluido');
  estado[1].status = 'recusado';
  assert.equal(central.statusEnvelope(envelope, estado), 'recusado');
  estado[1].status = 'pendente';
  assert.equal(central.statusEnvelope(envelope, estado, new Date('2027-02-01T00:00:00Z')), 'expirado');
});

test('PDF certificado e hash encadeado são gerados', () => {
  const envelope = {
    id: 'env-1', titulo: 'Contrato ção', status: 'concluido', ambiente: 'homologacao',
    nivel: 'simples', metodo: 'interno_otp', documento_texto: 'Texto do documento de teste.',
    documento_hash: central.sha256('Texto do documento de teste.'),
  };
  const evento = { criado_em: '2026-12-17T12:00:00Z', tipo_evento: 'concluido', mensagem: 'Concluído', hash_evento: central.hashEvento(null, { tipo: 'concluido' }) };
  const pdf = central.gerarPdf(envelope, [{ ordem: 1, nome: 'Ana', papel: 'signatario', email: 'ana@teste.local', status: 'assinado', assinado_em: evento.criado_em, nome_assinatura: 'Ana' }], [evento]);
  assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
  assert.ok(pdf.length > 1000);
  assert.match(evento.hash_evento, /^[0-9a-f]{64}$/);
});

test('webhook DocuSeal exige HMAC e tolerância de tempo', () => {
  const raw = Buffer.from(JSON.stringify({ event_type: 'form.completed' }));
  const ts = 1797500000; const segredo = 'whsec_teste';
  const hex = crypto.createHmac('sha256', segredo).update(`${ts}.`).update(raw).digest('hex');
  assert.equal(central.verificarWebhookDocuSeal(raw, `${ts}.${hex}`, segredo, ts + 10), true);
  assert.equal(central.verificarWebhookDocuSeal(raw, `${ts}.${hex}`, segredo, ts + 301), false);
  assert.equal(central.verificarWebhookDocuSeal(raw, `${ts}.00`, segredo, ts), false);
});

test('adaptador DocuSeal usa template existente e não envia e-mail duplicado', async () => {
  let chamada;
  const http = { post: async (url, body, opts) => { chamada = { url, body, opts }; return { data: { id: 42, submitters: [{ id: 7, email: 'ana@teste.local', embed_src: 'https://assinatura.teste/s/abc' }] } }; } };
  const r = await central.criarSubmissaoDocuSeal({
    config: { base_url: 'https://assinatura.teste/' }, token: 'token-teste',
    modelo: { provider_template_id: '9' }, envelope: { id: 'env-1' },
    signatarios: [{ nome: 'Ana', email: 'ana@teste.local', papel: 'signatario' }], http,
  });
  assert.equal(chamada.url, 'https://assinatura.teste/api/submissions');
  assert.equal(chamada.body.send_email, false);
  assert.equal(chamada.body.external_id, 'env-1');
  assert.equal(r.provider_id, '42');
  assert.equal(r.submitters[0].signing_url, 'https://assinatura.teste/s/abc');
});

test('resumoEnvioEmail propaga enviado:false sem detalhe sensível', () => {
  assert.deepEqual(central.resumoEnvioEmail({ enviado: false, motivo: 'desabilitado', detalhe: 'x' }),
    { enviado: false, motivo: 'desabilitado' });
  assert.deepEqual(central.resumoEnvioEmail(null), { enviado: false, motivo: 'falha_envio' });
  assert.deepEqual(central.resumoEnvioEmail({ enviado: true, id: 'e1' }), { enviado: true, motivo: null });
});

test('rotação para testemunha preserva link original como anterior', () => {
  const original = central.novoToken();
  const novo = central.novoToken();
  const campos = central.camposRotacaoToken(
    { token_hash: central.hashSegredo(original) }, novo, '2026-12-24T12:00:00Z', '2026-12-17T12:00:00Z');
  assert.equal(campos.token_hash_anterior, central.hashSegredo(original));
  assert.equal(campos.token_hash, central.hashSegredo(novo));
  assert.notEqual(campos.token_hash, campos.token_hash_anterior);
});
