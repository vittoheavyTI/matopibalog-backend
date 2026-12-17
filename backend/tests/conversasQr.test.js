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
  assert.equal(qr.classificarFechamento(440).acao, 'reconectar');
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

function supabaseFake({ canal, registroQr = null, rpcs = [] }) {
  return {
    from(tabela) {
      const builder = {
        select() { return builder; },
        eq() { return builder; },
        async maybeSingle() {
          if (tabela === 'conversa_controle_qr') return { data: { habilitado: true }, error: null };
          if (tabela === 'conversa_canais') return { data: canal, error: null };
          if (tabela === 'conversa_auth_registros') return { data: registroQr, error: null };
          return { data: null, error: null };
        },
      };
      return builder;
    },
    async rpc(nome, args) { rpcs.push({ nome, args }); return { data: true, error: null }; },
  };
}

test('status de outra instancia reconhece conectado pelo canal com lease vigente', async () => {
  const canal = {
    id: '00000000-0000-4000-8000-000000000002', escopo: 'suporte', status: 'conectado',
    numero_mascarado: '+55 (77) *****-9572', lease_owner: 'outra-instancia',
    lease_expires_at: new Date(Date.now() + 40000).toISOString(),
  };
  const runtime = new qr.ConversasQrRuntime({ supabase: supabaseFake({ canal }), logger: { error() {} } });
  const status = await runtime.statusPublico({ incluirQr: true });
  assert.equal(status.conectado, true);
  assert.equal(status.status, 'conectado');
  assert.equal(status.numero_mascarado, canal.numero_mascarado);
});

test('QR persistido criptografado e servido por outra instancia sem apagar no polling', async () => {
  const canal = {
    id: '00000000-0000-4000-8000-000000000003', escopo: 'suporte', status: 'conectando',
    lease_owner: 'dona-do-lease', lease_expires_at: new Date(Date.now() + 40000).toISOString(),
  };
  const expira = Date.now() + 55000;
  const registroQr = qr.criptografar(canal.id, JSON.stringify({
    qr_data_url: 'data:image/png;base64,QRTESTE', expira_em: expira,
  }), 'qr-atual:current');
  assert.equal(JSON.stringify(registroQr).includes('QRTESTE'), false);
  const runtime = new qr.ConversasQrRuntime({
    supabase: supabaseFake({ canal, registroQr }), logger: { error() {} },
  });
  const status = await runtime.statusPublico({ incluirQr: true });
  assert.equal(status.status, 'conectando');
  assert.equal(status.qr_data_url, 'data:image/png;base64,QRTESTE');
  assert.equal(status.qr_expira_em, new Date(expira).toISOString());
});

test('sessao pareada sem registered do Baileys v7 reconecta no boot por creds.me', async () => {
  assert.equal(qr.sessaoRegistrada({ registered: false, me: { id: '5577999999572:3@s.whatsapp.net' } }), true);
  assert.equal(qr.sessaoRegistrada({ registered: false }), false);
  assert.equal(qr.classificarFechamento(440).acao, 'reconectar');
  const canal = {
    id: '00000000-0000-4000-8000-000000000004', escopo: 'suporte', status: 'desconectado',
    numero_mascarado: null, lease_owner: null, lease_expires_at: null,
  };
  const creds = { registered: false, me: { id: '5577999999572:3@s.whatsapp.net' } };
  const registro = qr.criptografar(canal.id, JSON.stringify(creds), 'creds:main');
  const runtime = new qr.ConversasQrRuntime({
    supabase: supabaseFake({ canal, registroQr: registro }),
    importarBaileys: async () => ({ BufferJSON: { reviver: undefined, replacer: undefined } }),
    logger: { error() {} },
  });
  let conectou = false;
  runtime.conectar = async () => { conectou = true; };
  await runtime.iniciarSeSessaoExistente();
  assert.equal(conectou, true);
});

test('shutdown de instancia antiga nao marca desconectado canal da nova dona', async () => {
  const canal = {
    id: '00000000-0000-4000-8000-000000000005', escopo: 'suporte', status: 'conectado',
    numero_mascarado: '+55 (77) *****-9572', lease_owner: 'nova-instancia', lease_generation: 9,
    lease_expires_at: new Date(Date.now() + 40000).toISOString(),
  };
  let updates = 0;
  const supabase = {
    from(tabela) {
      const builder = {
        select() { return builder; }, eq() { return builder; },
        update() { updates += 1; return builder; },
        insert() { return Promise.resolve({}); },
        async maybeSingle() {
          if (tabela === 'conversa_controle_qr') return { data: { habilitado: true }, error: null };
          return { data: canal, error: null };
        },
      };
      return builder;
    },
    async rpc() { return { data: false, error: null }; },
  };
  const runtime = new qr.ConversasQrRuntime({ supabase, logger: { error() {} } });
  runtime.canal = canal;
  runtime.sock = { ev: { removeAllListeners() {} }, end() {}, ws: { close() {} } };
  runtime.status = 'conectado';
  await runtime.desconectar({ apagarSessao: false });
  assert.equal(updates, 0);
  assert.equal(canal.status, 'conectado');
});
