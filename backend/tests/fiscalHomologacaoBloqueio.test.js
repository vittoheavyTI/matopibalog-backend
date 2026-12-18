'use strict';
// Regressão da homologação fiscal ponta a ponta (2026-12-17):
// gate/manual/direto retornam 'bloqueado' DEPOIS do envio_iniciado
// (status 'enviando'); sem a transição enviando->bloqueado o documento
// travava em 'enviando' com erro 409 e sem botão de saída na tela.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const f = require('../services/fiscal/documentos');

const doc = { tipo: 'cte', modo: 'emissor_contratado', ambiente: 'homologacao', payload_hash: 'a'.repeat(64) };

test('manual, direto e produção sem gate viram bloqueado transitável de enviando', async () => {
  for (const [d, cfg] of [
    [{ ...doc, modo: 'manual' }, {}],
    [{ ...doc, modo: 'direto_orgaos' }, {}],
    [{ ...doc, ambiente: 'producao' }, { adaptador: 'simulador_matopiba' }],
    [{ ...doc, ambiente: 'producao' }, { adaptador: 'rest_generico', emissao_real_liberada: 'nao' }],
  ]) {
    const r = await f.executarAdaptador(d, cfg, {});
    assert.equal(r.status, 'bloqueado');
    assert.equal(f.podeTransicionar('enviando', r.status), true);
    assert.equal(f.podeTransicionar('bloqueado', 'na_fila'), true);
  }
});

test('simulador em homologação autoriza sem XML/PDF nem chave (honesto)', async () => {
  const r = await f.executarAdaptador(doc, { adaptador: 'simulador_matopiba' }, {});
  assert.equal(r.status, 'autorizado');
  assert.equal(r.serie, 'SIM');
  assert.match(r.protocolo, /^SIM-/);
  assert.equal(r.chave_acesso, null);
  assert.equal(r.xml_url, null);
  assert.equal(r.pdf_url, null);
  assert.match(r.mensagem, /Nenhum órgão ou ERP/);
});

test('revalidar atualiza payload e tela reenfileira de bloqueado', () => {
  const rota = fs.readFileSync(path.join(__dirname, '../routes/fiscal.js'), 'utf8');
  assert.ok(rota.includes('atualizacao.payload = fiscalOp.montarPayload'));
  assert.ok(rota.includes("!['autorizado', 'cancelado', 'cancelamento_solicitado'].includes(doc.status)"));
  const tela = fs.readFileSync(path.join(__dirname, '../../painel_web/src/pages/FiscalOperacional.tsx'), 'utf8');
  assert.ok(tela.includes("'contingencia', 'bloqueado'"));
});
