'use strict';
// Regressão integração Portal Embarcador: sessão revogável (epoch), sino/
// pendências derivados de eventos reais e filtro por transportadora.
const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
process.env.JWT_SECRET = process.env.JWT_SECRET || 'teste-portal-integracao';
const { emitirTokenPortal, verifyPortalToken } = require('../middlewares/shipperPortalAuth');
const { derivarNotificacoes } = require('../services/shipperPortal/shipperTrackingService');

test('token do portal carrega session_epoch e o middleware expõe a época', () => {
  const token = emitirTokenPortal({ portalUserId: 'u1', shipperOrgId: 'o1', email: 'a@b.c', sessionEpoch: 3 });
  const decoded = jwt.verify(token, process.env.JWT_SECRET);
  assert.equal(decoded.session_epoch, 3);
  let next = false;
  const req = { headers: { authorization: `Bearer ${token}` }, cookies: {} };
  verifyPortalToken(req, { status: () => ({ json: () => {} }) }, () => { next = true; });
  assert.equal(next, true);
  assert.equal(req.portalUser.session_epoch, 3);
});

test('token interno continua recusado no portal (403)', () => {
  const interno = jwt.sign({ id: 'u1', empresa_id: 'e1' }, process.env.JWT_SECRET);
  let status = null;
  verifyPortalToken(
    { headers: { authorization: `Bearer ${interno}` }, cookies: {} },
    { status: (s) => { status = s; return { json: () => {} }; } },
    () => assert.fail('não deveria passar'),
  );
  assert.equal(status, 403);
});

test('notificações derivam só de eventos reais, com ação do embarcador em ajustes', () => {
  const itens = [
    { request_id: '1', reference_code: 'SOL-1', status_externo: 'AJUSTES_SOLICITADOS', status_rotulo: 'Ajustes solicitados', atualizado_em: '2026-12-22T10:00:00Z', comprovante_disponivel: false },
    { request_id: '2', reference_code: 'SOL-2', status_externo: 'EM_TRANSPORTE', status_rotulo: 'Em transporte', atualizado_em: '2026-12-22T11:00:00Z', comprovante_disponivel: true },
    { request_id: '3', reference_code: 'SOL-3', status_externo: 'EM_ANALISE', status_rotulo: 'Em análise', atualizado_em: '2026-12-22T12:00:00Z', comprovante_disponivel: false },
  ];
  const n = derivarNotificacoes(itens);
  assert.deepEqual(n.map((x) => x.tipo).sort(), ['AJUSTES_SOLICITADOS', 'COMPROVANTE_DISPONIVEL', 'PEDIDO_ACEITO']);
  assert.equal(n.find((x) => x.tipo === 'AJUSTES_SOLICITADOS').acao, 'REVISAR');
  assert.equal(derivarNotificacoes([]).length, 0);
});

const tracking = require('../services/shipperPortal/shipperTrackingService');

test('tracking Mesa: legado SUBMITTED com chamada aprovada sai de Em análise', () => {
  const mesa = { chamadas: [{ status: 'aberta', aprovacao_status: 'aprovada',
    created_at: '2026-12-23T10:14:00Z', aprovacao_decidida_em: '2026-12-23T11:37:00Z' }], fretes: [] };
  const status = tracking.derivarStatusExterno({
    request: { status: 'SUBMITTED', reference_code: 'SOL-MXZYMGLU' }, mesa,
  });
  assert.equal(status, 'EM_PLANEJAMENTO');
  const marcos = tracking.montarLinhaDoTempo({
    request: { status: 'SUBMITTED', submitted_at: '2026-12-23T09:58:00Z' }, mesa,
  });
  assert.deepEqual(marcos.map((m) => m.chave),
    ['SOLICITACAO_ENVIADA', 'LANCADO_MESA', 'APROVADO_TRANSPORTADORA']);
  const n = tracking.derivarNotificacoes([{ request_id: 'r1', reference_code: 'SOL-MXZYMGLU',
    status_externo: status, status_rotulo: 'Em planejamento', atualizado_em: '2026-12-23T11:37:00Z',
    mesa_lancado_em: '2026-12-23T10:14:00Z', mesa_aprovado_em: '2026-12-23T11:37:00Z' }]);
  assert.equal(n.length, 1);
  assert.match(n[0].titulo, /aprovado/);
});

test('tracking Mesa: referência exata na observação, sem casar prefixo', () => {
  assert.equal(tracking.referenciaNaObservacao(
    'Teste — Solicitação do embarcador SOL-MXZYMGLU', 'SOL-MXZYMGLU'), true);
  assert.equal(tracking.referenciaNaObservacao('SOL-MXZYMGLUX', 'SOL-MXZYMGLU'), false);
  assert.equal(tracking.referenciaNaObservacao('outro pedido', 'SOL-MXZYMGLU'), false);
});

test('tracking Mesa: frete em viagem vira Em transporte sem financeiro', () => {
  const status = tracking.derivarStatusExterno({
    request: { status: 'ACCEPTED' },
    mesa: { chamadas: [], fretes: [{ status: 'em_viagem', aprovacao_status: 'aprovada' }] },
  });
  assert.equal(status, 'EM_TRANSPORTE');
});

test('tracking Mesa: frete finalizado com chamada aberta é entrega parcial, não entregue', () => {
  const mesa = { chamadas: [{ status: 'aberta' }], fretes: [{ status: 'finalizado' }] };
  assert.equal(tracking.derivarStatusExterno({ request: { status: 'ACCEPTED' }, mesa }),
    'PARCIALMENTE_ENTREGUE');
  assert.equal(tracking.derivarStatusExterno({ request: { status: 'SUBMITTED' }, mesa }),
    'PARCIALMENTE_ENTREGUE');
});

test('tracking Mesa: ajustes solicitados não são escondidos por lançamento na Mesa', () => {
  const mesa = { chamadas: [], fretes: [{ status: 'finalizado' }] };
  const status = tracking.derivarStatusExterno({ request: { status: 'CHANGES_REQUESTED' }, mesa });
  assert.equal(status, 'AJUSTES_SOLICITADOS');
  assert.equal(tracking.derivarProximaAcao(status, { requestId: 'r1' }).tipo, 'REVISAR');
});

test('tracking Mesa: todos finalizados sem chamada pendente é entregue e a linha do tempo concorda', () => {
  const mesa = { chamadas: [{ status: 'preenchida' }],
    fretes: [{ status: 'finalizado', criado_em: '2026-12-23T10:00:00Z' }] };
  assert.equal(tracking.derivarStatusExterno({ request: { status: 'ACCEPTED' }, mesa }), 'ENTREGUE');
  const marcos = tracking.montarLinhaDoTempo({
    request: { status: 'ACCEPTED', submitted_at: '2026-12-23T09:00:00Z' }, mesa,
  });
  assert.ok(marcos.some((m) => m.chave === 'ENTREGA_CONCLUIDA'));
  assert.ok(!marcos.some((m) => m.chave === 'ENTREGA_PARCIAL'));
});
