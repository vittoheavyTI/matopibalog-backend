// Chamada de frete com app fechado: o push precisa ser data-only de alta
// prioridade (sem notification, senao o app nao acorda) e carregar
// oferta_id/entidade_id + expires_at para o toque parar no prazo.
// pushService exige config/supabase no topo (client real, process.exit sem
// env). Intercepta antes de carregar, mesmo padrão de dispatchService.test.js:
// aqui só interessa a montagem pura do payload.
const Module = require('node:module');
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === '../config/supabase') return { from: () => ({}) };
  return originalLoad.apply(this, arguments);
};

const test = require('node:test');
const assert = require('node:assert/strict');
const pushService = require('../services/pushService');
Module._load = originalLoad;

test('chamada de frete: data-only high, ttl, collapseKey e aliases', () => {
  const msg = pushService._montarMensagem(['tok-1'], {
    titulo: 'Nova chamada de frete',
    mensagem: 'Chamada de frete de A para B.',
    data: {
      tipo: 'freight_call_offer',
      referencia_id: 'oferta-1',
      expires_at: '2026-12-20T12:00:00.000Z',
    },
  });
  assert.equal(msg.notification, undefined);
  assert.equal(msg.android.priority, 'high');
  assert.equal(msg.android.ttl, 5 * 60 * 1000);
  assert.equal(msg.android.collapseKey, 'freight_call_offer:oferta-1');
  assert.equal(msg.data.tipo, 'freight_call_offer');
  assert.equal(msg.data.oferta_id, 'oferta-1');
  assert.equal(msg.data.entidade_id, 'oferta-1');
  assert.equal(msg.data.expires_at, '2026-12-20T12:00:00.000Z');
  assert.equal(msg.data.titulo, 'Nova chamada de frete');
  // FCM exige data string->string.
  assert.ok(Object.values(msg.data).every((v) => typeof v === 'string'));
});

test('push comum mantem notification e canal padrao', () => {
  const msg = pushService._montarMensagem(['tok-1'], {
    titulo: 'Aviso',
    mensagem: 'Texto',
    data: { tipo: 'frete_criado', referencia_id: 'f-1' },
  });
  assert.deepEqual(msg.notification, { title: 'Aviso', body: 'Texto' });
  assert.equal(msg.android.notification.channelId, 'matopibalog_notificacoes');
  assert.equal(msg.data.oferta_id, undefined);
});

test('re-chamada apos recusa: oferta nova gera payload/collapseKey novos', () => {
  // Sequencia do defeito: tentativa 1 recusada, tentativa 2 (chamada e
  // oferta novas, mesma rota) precisa chegar como chamada nova — nunca
  // colapsada/deduplicada com a anterior.
  const tentativa1 = pushService._montarMensagem(['tok-1'], {
    titulo: 'Nova chamada de frete',
    mensagem: 'Chamada de frete de A para B.',
    data: {
      tipo: 'freight_call_offer',
      oferta_id: 'oferta-1',
      call_id: 'chamada-1',
      tentativa_numero: 1,
      expires_at: '2026-12-22T12:00:00.000Z',
    },
  });
  const tentativa2 = pushService._montarMensagem(['tok-1'], {
    titulo: 'Nova chamada de frete',
    mensagem: 'Chamada de frete de A para B.',
    data: {
      tipo: 'freight_call_offer',
      oferta_id: 'oferta-2',
      call_id: 'chamada-2',
      tentativa_numero: 2,
      expires_at: '2026-12-22T12:05:00.000Z',
    },
  });
  assert.notEqual(tentativa1.android.collapseKey, tentativa2.android.collapseKey);
  assert.equal(tentativa2.android.collapseKey, 'freight_call_offer:oferta-2');
  assert.equal(tentativa2.data.oferta_id, 'oferta-2');
  assert.equal(tentativa2.data.call_id, 'chamada-2');
  assert.equal(tentativa2.data.tentativa_numero, '2');
  assert.equal(tentativa2.notification, undefined);
  assert.equal(tentativa2.android.priority, 'high');
});
