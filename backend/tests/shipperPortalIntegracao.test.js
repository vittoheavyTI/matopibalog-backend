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

test('P0-3 residual Mesa: chamada não preenchida ou frete cancelado nunca é entregue', () => {
  for (const status of ['expirada', 'sem_motoristas', 'recusada', 'cancelada', 'aguardando_aprovacao']) {
    const mesa = { chamadas: [{ id: 'c1', status }], fretes: [{ status: 'finalizado' }] };
    assert.equal(tracking.derivarStatusExterno({ request: { status: 'ACCEPTED' }, mesa }),
      'PARCIALMENTE_ENTREGUE', status);
  }
  const cancelado = { chamadas: [{ id: 'c1', status: 'preenchida' }],
    fretes: [{ status: 'finalizado' }, { status: 'cancelado' }] };
  assert.equal(tracking.derivarStatusExterno({ request: { status: 'ACCEPTED' }, mesa: cancelado }),
    'PARCIALMENTE_ENTREGUE');
});

test('P0-3 residual Mesa: tentativa substituída por re-chamada não bloqueia entregue', () => {
  const mesa = { chamadas: [
    { id: 'c1', status: 'expirada', empresa_id: 'e1', created_at: '2026-12-23T09:00:00Z', observacao_lancamento: 'Solicitação do embarcador SOL-X' },
    { id: 'c2', status: 'preenchida', empresa_id: 'e1', created_at: '2026-12-23T10:00:00Z', observacao_lancamento: '[rechamada tentativa:2 anterior:c1 resultado_anterior:expirada] SOL-X' },
  ], fretes: [{ status: 'finalizado' }] };
  assert.equal(tracking.derivarStatusExterno({ request: { status: 'ACCEPTED' }, mesa }), 'ENTREGUE');
});

test('P0-3 quantidade residual vence Mesa e linha do tempo concorda', () => {
  const mesa = { chamadas: [{ id: 'c1', status: 'preenchida' }],
    fretes: [{ status: 'finalizado', criado_em: '2026-12-23T10:00:00Z' }] };
  const quantidade = { conclusivo: true, remaining: 70, completed: 30 };
  assert.equal(tracking.derivarStatusExterno(
    { request: { status: 'ACCEPTED' }, mesa, quantidade, temComprovante: true }),
  'PARCIALMENTE_ENTREGUE');
  const marcos = tracking.montarLinhaDoTempo({
    request: { status: 'ACCEPTED', submitted_at: '2026-12-23T09:00:00Z' }, mesa, quantidade,
  });
  assert.ok(marcos.some((m) => m.chave === 'ENTREGA_PARCIAL'));
  assert.ok(!marcos.some((m) => m.chave === 'ENTREGA_CONCLUIDA'));
});

test('P0-3 marcador de substituição inválido não elimina residual', () => {
  for (const obs of ['SOL-X [rechamada anterior:inexistente]', 'SOL-X [rechamada anterior:]', 'anterior:c1']) {
    const mesa = { chamadas: [
      { id: 'c1', status: 'expirada' },
      { id: 'c2', status: 'preenchida', observacao_lancamento: obs },
    ], fretes: [{ status: 'finalizado' }] };
    assert.equal(tracking.derivarStatusExterno({ request: { status: 'ACCEPTED' }, mesa }),
      'PARCIALMENTE_ENTREGUE', obs);
  }
});

test('P0-3 frete cancelado com substituto finalizado é parcial conservador e coerente', () => {
  const mesa = { chamadas: [{ id: 'c1', status: 'preenchida' }], fretes: [
    { status: 'cancelado', criado_em: '2026-12-23T09:00:00Z' },
    { status: 'finalizado', criado_em: '2026-12-23T10:00:00Z' },
  ] };
  assert.equal(tracking.derivarStatusExterno({ request: { status: 'ACCEPTED' }, mesa }),
    'PARCIALMENTE_ENTREGUE');
  const marcos = tracking.montarLinhaDoTempo({
    request: { status: 'ACCEPTED', submitted_at: '2026-12-23T08:00:00Z' }, mesa });
  assert.ok(marcos.some((m) => m.chave === 'ENTREGA_PARCIAL'));
  assert.ok(!marcos.some((m) => m.chave === 'ENTREGA_CONCLUIDA'));
});

test('P0-3 restante zero conclusivo permite conclusão; inconclusiva não afirma', () => {
  const mesa = { chamadas: [{ id: 'c1', status: 'preenchida' }],
    fretes: [{ status: 'finalizado', criado_em: '2026-12-23T10:00:00Z' }] };
  const req = { status: 'ACCEPTED', submitted_at: '2026-12-23T08:00:00Z' };
  assert.equal(tracking.derivarStatusExterno({ request: req, mesa,
    quantidade: { conclusivo: true, remaining: 0, completed: 50 } }), 'ENTREGUE');
  assert.ok(tracking.montarLinhaDoTempo({ request: req, mesa,
    quantidade: { conclusivo: true, remaining: 0, completed: 50 } })
    .some((m) => m.chave === 'ENTREGA_CONCLUIDA'));
  for (const quantidade of [
    { conclusivo: false, remaining: 0, completed: 50 },
    { conclusivo: false, remaining: 20, completed: 30 },
    { conclusivo: true, remaining: 0, completed: 0 },
  ]) {
    assert.equal(tracking.derivarStatusExterno({ request: req, mesa, quantidade, temComprovante: true }),
      'PARCIALMENTE_ENTREGUE', JSON.stringify(quantidade));
    const marcos = tracking.montarLinhaDoTempo({ request: req, mesa, quantidade });
    assert.ok(!marcos.some((m) => m.chave === 'ENTREGA_CONCLUIDA'));
  }
});


test('P0-3 marcador arbitrário de chamada preenchida sem relação não elimina residual', () => {
  const anterior = { id: 'c1', status: 'expirada', empresa_id: 'e1',
    created_at: '2026-12-23T09:00:00Z', observacao_lancamento: 'Solicitação SOL-X' };
  const casos = [
    // preenchida não relacionada: outra referência, sem SOL do anterior
    { id: 'c9', status: 'preenchida', empresa_id: 'e1', created_at: '2026-12-23T10:00:00Z',
      observacao_lancamento: '[rechamada tentativa:2 anterior:c1 resultado_anterior:expirada] SOL-OUTRO' },
    // tentativa incoerente com a cadeia
    { id: 'c9', status: 'preenchida', empresa_id: 'e1', created_at: '2026-12-23T10:00:00Z',
      observacao_lancamento: '[rechamada tentativa:5 anterior:c1 resultado_anterior:expirada] SOL-X' },
    // resultado anterior divergente do status real
    { id: 'c9', status: 'preenchida', empresa_id: 'e1', created_at: '2026-12-23T10:00:00Z',
      observacao_lancamento: '[rechamada tentativa:2 anterior:c1 resultado_anterior:cancelada] SOL-X' },
    // criada antes da anterior
    { id: 'c9', status: 'preenchida', empresa_id: 'e1', created_at: '2026-12-23T08:00:00Z',
      observacao_lancamento: '[rechamada tentativa:2 anterior:c1 resultado_anterior:expirada] SOL-X' },
    // outra empresa
    { id: 'c9', status: 'preenchida', empresa_id: 'e2', created_at: '2026-12-23T10:00:00Z',
      observacao_lancamento: '[rechamada tentativa:2 anterior:c1 resultado_anterior:expirada] SOL-X' },
    // estruturada (145) discorda do marcador: estruturada manda
    { id: 'c9', status: 'preenchida', empresa_id: 'e1', created_at: '2026-12-23T10:00:00Z',
      chamada_anterior_id: 'outra', tentativa_numero: 2, resultado_anterior: 'expirada',
      observacao_lancamento: '[rechamada tentativa:2 anterior:c1 resultado_anterior:expirada] SOL-X' },
  ];
  for (const substituta of casos) {
    const mesa = { chamadas: [anterior, substituta], fretes: [{ status: 'finalizado' }] };
    assert.equal(tracking.derivarStatusExterno({ request: { status: 'ACCEPTED' }, mesa }),
      'PARCIALMENTE_ENTREGUE', substituta.observacao_lancamento);
  }
  // duplicidade: duas reivindicam a mesma anterior -> nenhuma elimina
  const dup = { chamadas: [anterior,
    { id: 'c2', status: 'preenchida', empresa_id: 'e1', created_at: '2026-12-23T10:00:00Z',
      observacao_lancamento: '[rechamada tentativa:2 anterior:c1 resultado_anterior:expirada] SOL-X' },
    { id: 'c3', status: 'preenchida', empresa_id: 'e1', created_at: '2026-12-23T11:00:00Z',
      observacao_lancamento: '[rechamada tentativa:2 anterior:c1 resultado_anterior:expirada] SOL-X' }],
    fretes: [{ status: 'finalizado' }] };
  assert.equal(tracking.derivarStatusExterno({ request: { status: 'ACCEPTED' }, mesa: dup }),
    'PARCIALMENTE_ENTREGUE');
  // estruturada válida (145) substitui mesmo sem marcador
  const estruturada = { chamadas: [anterior,
    { id: 'c2', status: 'preenchida', empresa_id: 'e1', created_at: '2026-12-23T10:00:00Z',
      chamada_anterior_id: 'c1', tentativa_numero: 2, resultado_anterior: 'expirada',
      observacao_lancamento: 'SOL-X' }],
    fretes: [{ status: 'finalizado' }] };
  assert.equal(tracking.derivarStatusExterno({ request: { status: 'ACCEPTED' }, mesa: estruturada }),
    'ENTREGUE');
});

test('P0-3 conclusão única: quantidade zerada com frete aberto não conclui status nem timeline', () => {
  const quantidade = { conclusivo: true, target: 50, completed: 50, remaining: 0 };
  const req = { status: 'ACCEPTED', submitted_at: '2026-12-23T08:00:00Z' };
  const campaign = { id: 'camp-1', status: 'APPROVED', approved_at: '2026-12-23T08:30:00Z' };
  for (const aberto of ['em_viagem', 'em_andamento', 'pendente', 'ativo', 'desconhecido']) {
    const freights = [
      { id: 'f1', status: 'finalizado', created_at: '2026-12-23T09:00:00Z', updated_at: '2026-12-23T10:00:00Z' },
      { id: 'f2', status: aberto, created_at: '2026-12-23T09:30:00Z', updated_at: '2026-12-23T10:30:00Z' },
    ];
    const status = tracking.derivarStatusExterno({ request: req, campaign, freights, quantidade, temComprovante: true });
    assert.notEqual(status, 'ENTREGUE', aberto);
    assert.notEqual(status, 'COMPROVANTE_DISPONIVEL', aberto);
    const marcos = tracking.montarLinhaDoTempo({ request: req, campaign, freights, quantidade });
    assert.ok(!marcos.some((m) => m.chave === 'ENTREGA_CONCLUIDA'), aberto);
    assert.ok(marcos.some((m) => m.chave === 'ENTREGA_PARCIAL'), aberto);
  }
  // sem frete finalizado: nada de conclusão
  const semFinal = [{ id: 'f2', status: 'em_viagem', created_at: '2026-12-23T09:30:00Z' }];
  assert.equal(tracking.derivarStatusExterno(
    { request: req, campaign, freights: semFinal, quantidade }), 'EM_TRANSPORTE');
  const marcosSemFinal = tracking.montarLinhaDoTempo(
    { request: req, campaign, freights: semFinal, quantidade });
  assert.ok(marcosSemFinal.some((m) => m.chave === 'EM_TRANSPORTE'));
  assert.ok(!marcosSemFinal.some((m) => m.chave === 'ENTREGA_CONCLUIDA'));
  assert.ok(!marcosSemFinal.some((m) => m.chave === 'ENTREGA_PARCIAL'));
  // mesa: finalizado + em_viagem, quantidade zerada
  const mesa = { chamadas: [{ id: 'c1', status: 'preenchida' }], fretes: [
    { id: 'f1', status: 'finalizado', criado_em: '2026-12-23T09:00:00Z' },
    { id: 'f2', status: 'em_viagem', criado_em: '2026-12-23T09:30:00Z' }] };
  assert.equal(tracking.derivarStatusExterno({ request: req, mesa, quantidade }), 'EM_TRANSPORTE');
  const marcosMesa = tracking.montarLinhaDoTempo({ request: req, mesa, quantidade });
  assert.ok(!marcosMesa.some((m) => m.chave === 'ENTREGA_CONCLUIDA'));
});

test('P0-3 Mesa finalizada + frete aberto em freights não conclui (status × timeline)', () => {
  const quantidade = { conclusivo: true, target: 50, completed: 50, remaining: 0 };
  const req = { status: 'ACCEPTED', submitted_at: '2026-12-23T08:00:00Z' };
  const mesa = { chamadas: [{ id: 'c1', status: 'preenchida' }], fretes: [
    { id: 'f1', status: 'finalizado', criado_em: '2026-12-23T09:00:00Z' }] };
  // pendente/ativo = IN_EXECUTION, desconhecido = UNKNOWN, cancelado =
  // residual: nenhum estado não-finalizado em freights permite conclusão,
  // mesmo com Mesa finalizada, quantidade zerada e comprovante.
  const esperado = { em_viagem: 'EM_TRANSPORTE', em_andamento: 'EM_TRANSPORTE',
    pendente: 'PARCIALMENTE_ENTREGUE', ativo: 'PARCIALMENTE_ENTREGUE',
    desconhecido: 'PARCIALMENTE_ENTREGUE', cancelado: 'PARCIALMENTE_ENTREGUE' };
  for (const [aberto, statusEsperado] of Object.entries(esperado)) {
    const freights = [{ id: 'f2', status: aberto,
      created_at: '2026-12-23T09:30:00Z', updated_at: '2026-12-23T10:30:00Z' }];
    const status = tracking.derivarStatusExterno(
      { request: req, mesa, freights, quantidade, temComprovante: true });
    assert.equal(status, statusEsperado, aberto);
    assert.equal(tracking.derivarProximaAcao(status, { requestId: 'r1' }).tipo, 'ACOMPANHAR', aberto);
    const marcos = tracking.montarLinhaDoTempo({ request: req, mesa, freights, quantidade });
    assert.ok(!marcos.some((m) => m.chave === 'ENTREGA_CONCLUIDA'), aberto);
    assert.ok(marcos.some((m) => m.chave === 'ENTREGA_PARCIAL'), aberto);
  }
  // mesmo frete nos dois conjuntos com status divergente (Mesa f1 finalizado
  // × Campanha f1 em_viagem): vale o aberto — EM_TRANSPORTE, e a timeline
  // reconciliada não pode contar o duplicado finalizado como entrega.
  const divergente = [{ id: 'f1', status: 'em_viagem', created_at: '2026-12-23T09:30:00Z' }];
  assert.equal(tracking.derivarStatusExterno(
    { request: req, mesa, freights: divergente, quantidade }), 'EM_TRANSPORTE');
  const marcosDivergente = tracking.montarLinhaDoTempo(
    { request: req, mesa, freights: divergente, quantidade });
  assert.ok(marcosDivergente.some((m) => m.chave === 'EM_TRANSPORTE'));
  assert.ok(!marcosDivergente.some((m) => m.chave === 'ENTREGA_CONCLUIDA'));
  assert.ok(!marcosDivergente.some((m) => m.chave === 'ENTREGA_PARCIAL'));
  // simétrico: Campanha f1 finalizado × Mesa f1 em_viagem — mesma
  // reconciliação, sem depender da ordem de precedência dos conjuntos.
  const mesaEmViagem = { chamadas: [{ id: 'c1', status: 'preenchida' }], fretes: [
    { id: 'f1', status: 'em_viagem', criado_em: '2026-12-23T09:00:00Z' }] };
  const campanhaFinalizada = [{ id: 'f1', status: 'finalizado',
    created_at: '2026-12-23T09:30:00Z', updated_at: '2026-12-23T10:30:00Z' }];
  assert.equal(tracking.derivarStatusExterno(
    { request: req, mesa: mesaEmViagem, freights: campanhaFinalizada, quantidade }),
  'EM_TRANSPORTE');
  const marcosSimetrico = tracking.montarLinhaDoTempo(
    { request: req, mesa: mesaEmViagem, freights: campanhaFinalizada, quantidade });
  assert.ok(marcosSimetrico.some((m) => m.chave === 'EM_TRANSPORTE'));
  assert.ok(!marcosSimetrico.some((m) => m.chave === 'ENTREGA_CONCLUIDA'));
  assert.ok(!marcosSimetrico.some((m) => m.chave === 'ENTREGA_PARCIAL'));
  // conclusão comprovada pelos dois conjuntos não fica escondida:
  // Mesa só com chamada preenchida + freights finalizado + saldo zero
  const mesaSemFrete = { chamadas: [{ id: 'c1', status: 'preenchida' }], fretes: [] };
  const finalizados = [{ id: 'f9', status: 'finalizado',
    created_at: '2026-12-23T09:00:00Z', updated_at: '2026-12-23T10:00:00Z' }];
  assert.equal(tracking.derivarStatusExterno(
    { request: req, mesa: mesaSemFrete, freights: finalizados, quantidade }), 'ENTREGUE');
  assert.ok(tracking.montarLinhaDoTempo(
    { request: req, mesa: mesaSemFrete, freights: finalizados, quantidade })
    .some((m) => m.chave === 'ENTREGA_CONCLUIDA'));
});

test('P0-3 sem medição: conclusão exige frete finalizado da própria Mesa', () => {
  const req = { status: 'ACCEPTED', submitted_at: '2026-12-23T08:00:00Z' };
  const externoFinal = [{ id: 'f9', status: 'finalizado',
    created_at: '2026-12-23T09:00:00Z', updated_at: '2026-12-23T10:00:00Z' }];
  // Mesa só com chamada preenchida (alocação) + frete externo finalizado,
  // sem medição: NÃO conclui status nem timeline.
  const mesaSemFrete = { chamadas: [{ id: 'c1', status: 'preenchida' }], fretes: [] };
  const status = tracking.derivarStatusExterno(
    { request: req, mesa: mesaSemFrete, freights: externoFinal, temComprovante: true });
  assert.notEqual(status, 'ENTREGUE');
  assert.notEqual(status, 'COMPROVANTE_DISPONIVEL');
  assert.ok(!tracking.montarLinhaDoTempo({ request: req, mesa: mesaSemFrete, freights: externoFinal })
    .some((m) => m.chave === 'ENTREGA_CONCLUIDA'));
  // Mesa com frete finalizado + chamada preenchida, sem medição: conclui.
  const mesaFinal = { chamadas: [{ id: 'c1', status: 'preenchida' }], fretes: [
    { id: 'f1', status: 'finalizado', criado_em: '2026-12-23T09:00:00Z' }] };
  assert.equal(tracking.derivarStatusExterno({ request: req, mesa: mesaFinal }), 'ENTREGUE');
  assert.ok(tracking.montarLinhaDoTempo({ request: req, mesa: mesaFinal })
    .some((m) => m.chave === 'ENTREGA_CONCLUIDA'));
  // Mesa vazia/sem evidência, mesmo com objeto presente: não conclui.
  for (const mesaVazia of [{ chamadas: [], fretes: [] }, { chamadas: [{ id: 'c1', status: 'preenchida' }] }]) {
    assert.notEqual(tracking.derivarStatusExterno(
      { request: req, mesa: mesaVazia, freights: externoFinal }), 'ENTREGUE');
    assert.ok(!tracking.montarLinhaDoTempo({ request: req, mesa: mesaVazia, freights: externoFinal })
      .some((m) => m.chave === 'ENTREGA_CONCLUIDA'));
  }
});

test('P0-3 substituição exige evidência positiva de empresa e SOL', () => {
  const substituta = { id: 'c2', status: 'preenchida', empresa_id: 'e1',
    created_at: '2026-12-23T10:00:00Z',
    observacao_lancamento: '[rechamada tentativa:2 anterior:c1 resultado_anterior:expirada] SOL-X' };
  const anterior = { id: 'c1', status: 'expirada', empresa_id: 'e1',
    created_at: '2026-12-23T09:00:00Z', observacao_lancamento: 'Solicitação SOL-X' };
  const casos = [
    [{ ...anterior, empresa_id: undefined }, substituta],
    [anterior, { ...substituta, empresa_id: undefined }],
    [{ ...anterior, observacao_lancamento: 'sem referencia' }, substituta],
    [anterior, { ...substituta,
      observacao_lancamento: '[rechamada tentativa:2 anterior:c1 resultado_anterior:expirada]' }],
  ];
  for (const [ant, sub] of casos) {
    const mesa = { chamadas: [ant, sub], fretes: [{ status: 'finalizado' }] };
    assert.equal(tracking.derivarStatusExterno({ request: { status: 'ACCEPTED' }, mesa }),
      'PARCIALMENTE_ENTREGUE', JSON.stringify([ant.empresa_id, sub.empresa_id,
        ant.observacao_lancamento, sub.observacao_lancamento]));
  }
});

// Resposta REAL do serviço (obterMinhaOperacao/listarPendencias/
// listarNotificacoes) com supabase fake que honra filtros — não objeto
// montado à mão.
function fakeSupabase(tabelas) {
  const builder = (nome) => {
    const filtros = [];
    const b = {
      select: () => b, order: () => b, limit: () => b, or: () => b,
      eq: (c, v) => { filtros.push([c, v, 'eq']); return b; },
      in: (c, v) => { filtros.push([c, v, 'in']); return b; },
      maybeSingle: () => Promise.resolve({ data: linhas()[0] || null, error: null }),
      then: (resolve) => resolve({ data: linhas(), error: null }),
    };
    const linhas = () => (tabelas[nome] || []).filter((row) => filtros.every(([c, v, op]) => (
      op === 'in' ? v.includes(row[c]) : row[c] === v)));
    return b;
  };
  return { from: builder };
}

test('P0-3 resposta real do tracking consistente (detalhe, pendências, notificações)', async () => {
  const supabase = fakeSupabase({
    shipper_portal_users: [{ id: 'u1', shipper_org_id: 'org1', status: 'active' }],
    shipper_organizations: [{ id: 'org1', status: 'active' }],
    shipper_carrier_relationships: [{ id: 'rel1', shipper_org_id: 'org1', empresa_id: 'e1', status: 'ACTIVE' }],
    shipper_transport_requests: [{ id: 'r1', empresa_id: 'e1', shipper_org_id: 'org1',
      relationship_id: 'rel1', reference_code: 'SOL-X', status: 'ACCEPTED', campaign_id: null,
      cargo_name: 'Carga teste', destination_name: 'Salvador/BA', quantity_unit: 'ton',
      submitted_at: '2026-12-23T08:00:00Z', created_at: '2026-12-23T08:00:00Z',
      updated_at: '2026-12-23T10:00:00Z', current_submission_version: 1, revision_count: 0 }],
    freight_calls: [{ id: 'c1', empresa_id: 'e1', status: 'expirada', aprovacao_status: 'aprovada',
      aprovacao_decidida_em: '2026-12-23T09:30:00Z', created_at: '2026-12-23T09:00:00Z',
      observacao_lancamento: 'Solicitação do embarcador SOL-X' }],
    fretes: [{ id: 'f1', empresa_id: 'e1', status: 'finalizado', aprovacao_status: 'aprovada',
      aprovacao_decidida_em: '2026-12-23T09:30:00Z', criado_em: '2026-12-23T10:00:00Z',
      placa: null, observacao_lancamento: 'Solicitação do embarcador SOL-X', motoristas: null }],
    shipper_document_shares: [{ request_id: 'r1', shipper_org_id: 'org1', status: 'ACTIVE',
      source_kind: 'EPOD_EVIDENCIA', shared_at: '2026-12-23T10:30:00Z' }],
    shipper_transport_request_origins: [{ request_id: 'r1', nome: 'LEM/BA', quantidade: 50, quantity_unit: 'ton', ordem: 0 }],
  });
  const detalhe = await tracking.obterMinhaOperacao(supabase, { portalUserId: 'u1', requestId: 'r1' });
  assert.equal(detalhe.status_externo, 'PARCIALMENTE_ENTREGUE');
  assert.equal(detalhe.status_rotulo, 'Entrega parcial');
  assert.equal(detalhe.proxima_acao.tipo, 'ACOMPANHAR');
  assert.equal(detalhe.comprovante_disponivel, true);
  assert.equal(detalhe.entrega, null); // sem campanha, sem medição inventada
  assert.ok(detalhe.linha_do_tempo.some((m) => m.chave === 'ENTREGA_PARCIAL'));
  assert.ok(!detalhe.linha_do_tempo.some((m) => m.chave === 'ENTREGA_CONCLUIDA'));
  const { pendencias, total } = await tracking.listarPendencias(supabase, { portalUserId: 'u1' });
  assert.equal(total, 0); assert.deepEqual(pendencias, []);
  const { notificacoes } = await tracking.listarNotificacoes(supabase, { portalUserId: 'u1' });
  assert.ok(!notificacoes.some((n) => n.tipo === 'ENTREGA_CONCLUIDA'));
});

// P1-4 (Fase 0): notificação de ajustes tratada não reabre por atualização do
// registro; só um evento novo (nova rodada de ajustes, outra versão avaliada)
// gera pendência nova no sino.
test('P1-4: chave de ajustes é estável por versão avaliada, não por atualizado_em', () => {
  const base = { request_id: 'r9', reference_code: 'SOL-9', status_externo: 'AJUSTES_SOLICITADOS',
    status_rotulo: 'Ajustes solicitados', versao_atual: 1, comprovante_disponivel: false };
  const primeira = derivarNotificacoes([{ ...base, atualizado_em: '2026-12-23T10:00:00Z' }])[0];
  // Mesmo evento, registro atualizado depois (polling/reconexão/toque no banco):
  const mesma = derivarNotificacoes([{ ...base, atualizado_em: '2026-12-23T15:30:00Z' }])[0];
  assert.equal(mesma.chave, primeira.chave);
  // Embarcador corrigiu (v2) e a transportadora pediu ajustes de novo:
  // evento novo e identificável, chave nova (reabre legitimamente).
  const novaRodada = derivarNotificacoes([{ ...base, versao_atual: 2, atualizado_em: '2026-12-23T16:00:00Z' }])[0];
  assert.notEqual(novaRodada.chave, primeira.chave);
});
