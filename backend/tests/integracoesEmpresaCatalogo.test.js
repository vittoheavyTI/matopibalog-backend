'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
process.env.INTEGRATIONS_SECRET_KEY = Buffer.alloc(32, 7).toString('base64');
const { CATALOGO_EMPRESA, porServico, validarConfig, mascararConfig } = require('../services/integracoes/catalogoEmpresa');

test('catálogo cobre fiscal, ERP, cobrança, comunicação, operação e plataforma', () => {
  const ids = CATALOGO_EMPRESA.map((i) => i.servico);
  for (const id of ['fiscal_transporte', 'nfse_nacional', 'erp_empresa', 'asaas_empresa', 'whatsapp_empresa', 'mapas_rotas', 'email_empresa', 'push_app', 'ia_voz']) {
    assert.ok(ids.includes(id), id);
  }
});

test('segredo é criptografado, preservado em branco e nunca mascarado com sufixo', () => {
  const def = porServico.get('asaas_empresa');
  const salvo = validarConfig(def, { ambiente: 'homologacao', api_key: 'segredo-teste' });
  assert.deepEqual(salvo.erros, []);
  assert.match(salvo.config.api_key, /^enc:v1:/);
  const mantido = validarConfig(def, { ambiente: 'homologacao', api_key: '' }, salvo.config);
  assert.equal(mantido.config.api_key, salvo.config.api_key);
  assert.deepEqual(mascararConfig(def, salvo.config).mascarados, { api_key: '****' });
});

test('rejeita campo desconhecido, URL sem HTTPS e modo fiscal inválido', () => {
  const def = porServico.get('fiscal_transporte');
  const r = validarConfig(def, { modo: 'inventado', provedor: 'x', ambiente: 'homologacao', base_url: 'http://exemplo.test', certificado_pfx: 'não' });
  assert.ok(r.erros.length >= 3);
});
