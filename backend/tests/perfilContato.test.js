'use strict';
const test = require('node:test'); const assert = require('node:assert/strict');
const fs = require('node:fs'); const path = require('node:path');
const { sanitizarPerfil, telefoneWhatsApp } = require('../utils/perfilContato');
const { linksContato } = require('../services/ticketService');
test('perfil aceita telefone e celular distintos com endereco completo', () => {
  const { update, erros } = sanitizarPerfil({ telefone: '(77) 3333-0000', celular: '(77) 99999-0000', cep: '47850-000', cidade: 'Cidade Teste', endereco: 'Rua Teste, 1', bairro: 'Centro' });
  assert.deepEqual(erros, []);
  assert.equal(update.celular, '(77) 99999-0000');
  assert.equal(update.telefone, '(77) 3333-0000');
});
test('perfil recusa celular/cep invalidos com motivo', () => {
  assert.match(sanitizarPerfil({ celular: '123' }).erros[0], /celular valido/);
  assert.match(sanitizarPerfil({ cep: '123' }).erros[0], /CEP valido/);
});
test('WhatsApp prefere celular valido e cai para telefone', () => {
  assert.equal(telefoneWhatsApp({ telefone: '(77) 3333-0000', celular: '(77) 99999-0000' }), '5577999990000');
  assert.equal(telefoneWhatsApp({ telefone: '(77) 99999-0000', celular: '123' }), '5577999990000');
  const links = linksContato({ telefone: '(77) 3333-0000', celular: '(77) 99999-0000', assunto: 'ML-1' });
  assert.match(links.whatsapp, /wa\.me\/5577999990000/);
});
test('migration 119 cria celular aditiva com backfill movel', () => {
  const mig = fs.readFileSync(path.join(__dirname, '..', 'migrations', '119_usuarios_celular.sql'), 'utf8');
  assert.match(mig, /ADD COLUMN IF NOT EXISTS celular text/);
  assert.doesNotMatch(mig, /DROP/i);
});
