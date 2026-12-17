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

test('destino WhatsApp resolve nono digito e recusa numero sem WhatsApp', async () => {
  assert.deepEqual(qr.candidatosJid('(77) 99999-0000'), [
    '5577999990000@s.whatsapp.net', '557799990000@s.whatsapp.net',
  ]);
  const sock = {
    async onWhatsApp(...jids) {
      return jids.map((jid) => ({ jid, exists: jid === '557799990000@s.whatsapp.net' }));
    },
  };
  assert.equal(await qr.resolverJidDestino(sock, '5577999990000'), '557799990000@s.whatsapp.net');
  await assert.rejects(
    qr.resolverJidDestino({ onWhatsApp: async () => [{ jid: 'x', exists: false }] }, '5577999990000'),
    (e) => e.codigo === 'sem_whatsapp',
  );
  assert.equal(qr.statusDoAck(0), 'falhou');
  assert.equal(qr.statusDoAck(1), null);
  assert.equal(qr.statusDoAck(2), 'enviada');
  assert.equal(qr.statusDoAck(3), 'entregue');
  assert.equal(qr.statusDoAck(4), 'lida');
});

test('fila envia para o celular (nao telefone fixo) e marca enviada so com confirmacao', async () => {
  const updates = [];
  const mensagem = {
    id: 'm1', conversa_id: 'c1', direcao: 'saida', corpo: 'oi', status: 'enfileirada', tentativas: 0,
  };
  const supabase = {
    from(tabela) {
      const b = {
        _update: null, _count: false,
        select(cols, opts) { b._count = !!opts?.head; return b; },
        eq() { return b; }, in() { return b; }, or() { return b; },
        lt() { return b; }, gte() { return b; }, order() { return b; },
        limit() { return Promise.resolve({ data: [mensagem], error: null }); },
        update(patch) { b._update = patch; updates.push({ tabela, patch }); return b; },
        async maybeSingle() {
          if (b._update && tabela === 'conversa_mensagens') return { data: { ...mensagem, ...b._update }, error: null };
          if (tabela === 'conversas') return { data: { id: 'c1', escopo: 'suporte', contato_usuario_id: 'u1' }, error: null };
          if (tabela === 'usuarios') return { data: { id: 'u1', telefone: '(77) 3611-0000', celular: '(77) 99999-0000', conversas_optout_em: null }, error: null };
          return { data: null, error: null };
        },
        then(resolve) {
          return Promise.resolve(b._count ? { count: 0, error: null } : { data: null, error: null }).then(resolve);
        },
      };
      return b;
    },
    async rpc() { return { data: true, error: null }; },
  };
  const runtime = new qr.ConversasQrRuntime({ supabase, logger: { error() {} } });
  runtime.canal = { id: 'canal1' };
  runtime.status = 'conectado';
  const enviados = [];
  runtime.sock = {
    onWhatsApp: async (...jids) => jids.map((jid) => ({ jid, exists: jid.startsWith('5577999990000') })),
    sendMessage: async (jid, conteudo, opcoes) => {
      enviados.push({ jid, conteudo, opcoes });
      return { key: { id: opcoes.messageId, remoteJid: jid } };
    },
  };
  await runtime.processarFila();
  clearTimeout(runtime.queueTimer);
  assert.equal(enviados.length, 1);
  assert.equal(enviados[0].jid, '5577999990000@s.whatsapp.net');
  const final = updates.filter((u) => u.tabela === 'conversa_mensagens').at(-1);
  assert.equal(final.patch.status, 'enviada');
  assert.equal(final.patch.erro, null);
});

test('ack de erro marca falhou sem rebaixar entregue', async () => {
  const chamadas = [];
  const supabase = {
    from() {
      const b = {
        update(patch) { b._patch = patch; return b; },
        eq() { return b; },
        in(col, valores) { chamadas.push({ patch: b._patch, valores }); return Promise.resolve({ error: null }); },
      };
      return b;
    },
  };
  const runtime = new qr.ConversasQrRuntime({ supabase, logger: { error() {} } });
  await runtime.aoAtualizarMensagens([{ key: { id: 'ext1' }, update: { status: 0 } }]);
  assert.equal(chamadas[0].patch.status, 'falhou');
  assert.equal(chamadas[0].patch.erro, 'ack_erro');
  assert.equal(chamadas[0].valores.includes('entregue'), false);
  await runtime.aoAtualizarRecibos([{ key: { id: 'ext1' }, receipt: { receiptTimestamp: 123 } }]);
  assert.equal(chamadas[1].patch.status, 'entregue');
});

test('nota interna de conversa vinculada grava no ticket e cliente nao ve', () => {
  const rotas = fs.readFileSync(path.join(__dirname, '..', 'routes', 'conversas.js'), 'utf8');
  assert.match(rotas, /interna && conversa\.ticket_id/);
  assert.match(rotas, /support_ticket_messages'\)\.insert\(\{[\s\S]*?visibilidade: 'interna'/);
  assert.match(rotas, /support_ticket_events'\)\.insert\(\{[\s\S]*?tipo: 'nota_interna'/);
  assert.match(rotas, /nota_ticket_falhou/);
  const tickets = fs.readFileSync(path.join(__dirname, '..', 'routes', 'tickets.js'), 'utf8');
  assert.match(tickets, /perm\.super \|\| perm\.fila \|\| m\.visibilidade !== 'interna'/);
  assert.match(tickets, /perm\.super \|\| perm\.fila \|\| e\.tipo !== 'nota_interna'/);
});

test('trava anti-autoenvio bloqueia destino igual ao numero de suporte', () => {
  const sock = { user: { id: '5577999999572:3@s.whatsapp.net' } };
  assert.equal(qr.ehAutoEnvio('(77) 99999-9572', sock, null), true);
  assert.equal(qr.ehAutoEnvio('(77) 99999-0000', sock, null), false);
  const canal = { numero_hash: require('../services/conversasDomain').hashTelefone('5577999999572') };
  assert.equal(qr.ehAutoEnvio('5577999999572', null, canal), true);
  const servico = fs.readFileSync(path.join(__dirname, '..', 'services', 'conversasQr.js'), 'utf8');
  assert.match(servico, /autoenvio_bloqueado/);
});

test('reenvio libera falhou/bloqueada e aguardando alem do limite, nunca entregue', () => {
  const agora = Date.parse('2026-12-17T03:00:00.000Z');
  const antiga = new Date(agora - qr.LIMITE_REENVIO_MS - 1000).toISOString();
  const recente = new Date(agora - 1000).toISOString();
  // Caso ML-1004: enviada aguardando entrega ha muito tempo ganha Reenviar.
  assert.equal(qr.podeReenviar({ direcao: 'saida', status: 'enviada', atualizado_em: antiga }, agora), true);
  assert.equal(qr.podeReenviar({ direcao: 'saida', status: 'enfileirada', atualizado_em: antiga }, agora), true);
  assert.equal(qr.podeReenviar({ direcao: 'saida', status: 'enviando', atualizado_em: antiga }, agora), true);
  assert.equal(qr.podeReenviar({ direcao: 'saida', status: 'falhou', atualizado_em: recente }, agora), true);
  assert.equal(qr.podeReenviar({ direcao: 'saida', status: 'bloqueada', atualizado_em: recente }, agora), true);
  // Dentro do limite nao duplica entrega a caminho; entregue/lida nunca.
  assert.equal(qr.podeReenviar({ direcao: 'saida', status: 'enviada', atualizado_em: recente }, agora), false);
  assert.equal(qr.podeReenviar({ direcao: 'saida', status: 'entregue', atualizado_em: antiga }, agora), false);
  assert.equal(qr.podeReenviar({ direcao: 'saida', status: 'lida', atualizado_em: antiga }, agora), false);
  assert.equal(qr.podeReenviar({ direcao: 'interna', status: 'falhou', atualizado_em: antiga }, agora), false);
  const rotas = fs.readFileSync(path.join(__dirname, '..', 'routes', 'conversas.js'), 'utf8');
  // Concorrencia otimista + external_id preservado: ack tardio nao duplica.
  assert.match(rotas, /podeReenviar\(mensagem\)/);
  assert.match(rotas, /\.eq\('status', mensagem\.status\)\.eq\('atualizado_em', mensagem\.atualizado_em\)/);
  assert.match(rotas, /ja_entregue/);
  assert.match(rotas, /aguardando_confirmacao/);
  const tela = fs.readFileSync(path.join(__dirname, '..', '..', 'painel_web', 'src', 'pages', 'Conversas.tsx'), 'utf8');
  assert.match(tela, /aguardandoAlemDoLimite/);
  assert.match(tela, /sem confirmação de entrega/);
  assert.match(tela, /podeReenviar\(m\)/);
});

test('ack tardio de entrega antes do reenvio nao duplica envio', async () => {
  const updates = [];
  const mensagem = {
    id: 'm-antiga', conversa_id: 'c1', direcao: 'saida', corpo: 'oi',
    status: 'enfileirada', tentativas: 0, external_id: 'EXT-ANTIGO',
  };
  const supabase = {
    from(tabela) {
      const b = {
        _update: null, _count: false,
        select(cols, opts) { b._count = !!opts?.head; return b; },
        eq() { return b; }, in() { return b; }, or() { return b; },
        lt() { return b; }, gte() { return b; }, order() { return b; },
        limit() { return Promise.resolve({ data: [mensagem], error: null }); },
        update(patch) { b._update = patch; updates.push({ tabela, patch }); return b; },
        async maybeSingle() {
          if (b._update && tabela === 'conversa_mensagens') return { data: { ...mensagem, ...b._update }, error: null };
          if (tabela === 'conversa_mensagens') return { data: { status: 'entregue' }, error: null };
          if (tabela === 'conversas') return { data: { id: 'c1', escopo: 'suporte', contato_usuario_id: 'u1' }, error: null };
          if (tabela === 'usuarios') return { data: { id: 'u1', telefone: null, celular: '(77) 99999-0000', conversas_optout_em: null }, error: null };
          return { data: null, error: null };
        },
        then(resolve) {
          return Promise.resolve(b._count ? { count: 0, error: null } : { data: null, error: null }).then(resolve);
        },
      };
      return b;
    },
    async rpc() { return { data: true, error: null }; },
  };
  const runtime = new qr.ConversasQrRuntime({ supabase, logger: { error() {} } });
  runtime.canal = { id: 'canal1' };
  runtime.status = 'conectado';
  let enviados = 0;
  runtime.sock = {
    onWhatsApp: async (...jids) => jids.map((jid) => ({ jid, exists: true })),
    sendMessage: async () => { enviados += 1; return { key: { id: 'EXT-ANTIGO' } }; },
  };
  await runtime.processarFila();
  clearTimeout(runtime.queueTimer);
  assert.equal(enviados, 0);
  // Nenhum update rebaixa o entregue confirmado pelo ack tardio.
  assert.equal(updates.some((u) => u.patch.status === 'enviada'), false);
});
