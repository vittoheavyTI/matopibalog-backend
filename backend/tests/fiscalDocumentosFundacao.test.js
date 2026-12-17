'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const f = require('../services/fiscal/documentos');

test('solicitação é idempotente, sanitiza segredos e exige origem', () => {
  const a = f.normalizarSolicitacao({ tipo: 'cte', origem_id: 'frete-1', payload: { valor: 100, token: 'x' } }, { modo: 'erp_cliente' });
  const b = f.normalizarSolicitacao({ tipo: 'cte', origem_id: 'frete-1', payload: { valor: 100 } }, { modo: 'erp_cliente' });
  assert.deepEqual(a.erros, []);
  assert.equal(a.documento.chave_idempotencia, b.documento.chave_idempotencia);
  assert.equal(a.documento.payload.token, undefined);
  assert.ok(f.normalizarSolicitacao({ tipo: 'cte' }).erros.length);
});

test('produção e direto com órgãos ficam bloqueados sem gate', async () => {
  const doc = { tipo: 'cte', modo: 'erp_cliente', ambiente: 'producao', payload_hash: 'a'.repeat(64) };
  assert.equal(f.gateEmissao(doc, {}, {}).ok, false);
  assert.equal(f.gateEmissao({ ...doc, modo: 'direto_orgaos', ambiente: 'homologacao' }, {}, {}).ok, false);
  const sim = await f.executarAdaptador({ ...doc, ambiente: 'homologacao' }, { adaptador: 'simulador_matopiba' }, {});
  assert.equal(sim.status, 'autorizado');
  assert.match(sim.mensagem, /Nenhum órgão ou ERP/);
});

test('adaptador REST genérico envia idempotency-key e normaliza retorno', async () => {
  let visto;
  const doc = { tipo: 'mdfe', modo: 'erp_cliente', ambiente: 'homologacao', origem_tipo: 'frete', origem_id: '1', chave_idempotencia: 'k1', payload: {} };
  const r = await f.executarAdaptador(doc, { base_url: 'https://erp.exemplo.test', caminho_emissao: '/fiscal', tipo_autenticacao: 'bearer' },
    { token: 'segredo' }, async (url, init) => { visto = { url, init }; return { status: 200, json: async () => ({ status: 'autorizado', id: 'erp-9', chave_acesso: '123', xml_url: 'https://erp.exemplo.test/x.xml' }) }; });
  assert.equal(visto.init.headers['idempotency-key'], 'k1');
  assert.equal(r.id_externo, 'erp-9');
  assert.equal(r.status, 'autorizado');
});

test('webhook HMAC, transições e pendências de dados do frete', () => {
  const corpo = Buffer.from('{"status":"autorizado"}');
  const sig = crypto.createHmac('sha256', 's').update(corpo).digest('hex');
  assert.equal(f.verificarWebhook(corpo, `sha256=${sig}`, 's'), true);
  assert.equal(f.verificarWebhook(corpo, 'sha256=00', 's'), false);
  assert.equal(f.podeTransicionar('autorizado', 'cancelamento_solicitado'), true);
  assert.equal(f.podeTransicionar('cancelado', 'na_fila'), false);
  const pend = f.validarProntidao({ tipo: 'cte', modo: 'erp_cliente', payload: {} }, {});
  assert.ok(pend.some((p) => p.codigo === 'tomador'));
  assert.ok(pend.some((p) => p.codigo === 'responsavel_fiscal'));
});

test('migration 124 tem fila, eventos, RLS e RPC idempotente', () => {
  const sql = fs.readFileSync(path.join(__dirname, '../migrations/124_fiscal_documentos_fila_eventos.sql'), 'utf8');
  for (const trecho of ['fiscal_documentos', 'fiscal_documentos_eventos', 'UNIQUE (empresa_id, chave_idempotencia)',
    'ENABLE ROW LEVEL SECURITY', 'criar_fiscal_documento', 'transicionar_fiscal_documento', 'GRANT SELECT, INSERT ON TABLE public.fiscal_documentos_eventos']) {
    assert.ok(sql.includes(trecho), trecho);
  }
});
