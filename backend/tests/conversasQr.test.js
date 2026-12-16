'use strict';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'segredo-de-teste-com-mais-de-32-caracteres';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const qr = require('../services/conversasQr');

test('sessao QR criptografa AES-GCM e nao expoe texto puro', () => {
  const canal = '00000000-0000-4000-8000-000000000001';
  const registro = qr.criptografar(canal, '{"segredo":"nao-vazar"}');
  assert.equal(JSON.stringify(registro).includes('nao-vazar'), false);
  assert.equal(qr.descriptografar(canal, registro), '{"segredo":"nao-vazar"}');
  assert.throws(() => qr.descriptografar('outro-canal', registro));
});

test('JID, texto e fechamento sao classificados sem log sensivel', () => {
  assert.equal(qr.telefoneDoJid('5577999990000:12@s.whatsapp.net'), '5577999990000');
  assert.equal(qr.jidDoTelefone('(77) 99999-0000'), '5577999990000@s.whatsapp.net');
  assert.equal(qr.extrairTexto({ message: { extendedTextMessage: { text: ' oi ' } } }), 'oi');
  assert.deepEqual(qr.classificarFechamento(401), { acao: 'logout', status: 'desconectado' });
  assert.equal(qr.classificarFechamento(403).status, 'restrito');
  assert.equal(qr.classificarFechamento(440).acao, 'pausar');
  assert.equal(qr.codigoErro({ output: { statusCode: 515 }, message: 'telefone corpo' }), '515');
});

test('migration 117 tem lease, quarentena, RLS e nao conecta numero', () => {
  const sql = fs.readFileSync(path.join(__dirname, '..', 'migrations', '117_conversas_qr_suporte_backend.sql'), 'utf8');
  assert.match(sql, /conversa_auth_registros/);
  assert.match(sql, /conversa_qr_claim_lease/);
  assert.match(sql, /conversa_quarentena/);
  assert.match(sql, /ENABLE ROW LEVEL SECURITY/);
  assert.match(sql, /GRANT EXECUTE[\s\S]*service_role/);
  assert.doesNotMatch(sql, /status\)\s*VALUES[\s\S]*conectado/);
});

test('rotas QR sao super-admin e cliente/campanha seguem bloqueados', () => {
  const rotas = fs.readFileSync(path.join(__dirname, '..', 'routes', 'conversas.js'), 'utf8');
  assert.match(rotas, /router\.post\('\/qr\/conectar'[\s\S]*?if \(!c\.superAdmin\)/);
  assert.match(rotas, /cliente_futuro_vps/);
  assert.match(rotas, /qrRuntime\.agendarFila/);
  const servico = fs.readFileSync(path.join(__dirname, '..', 'services', 'conversasQr.js'), 'utf8');
  assert.match(servico, /syncFullHistory: false/);
  assert.match(servico, /conversa_qr_heartbeat_lease/);
  assert.doesNotMatch(servico, /console\.log\([^\n]*(qr|telefone|corpo)/i);
});
