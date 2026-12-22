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
