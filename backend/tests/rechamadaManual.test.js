'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  marcadorRechamada, marcadorInsercaoManual,
  parseMarcadorRechamada, parseMarcadorInsercaoManual, ligacaoDaChamada,
  estadoParaRechamada, cadeiaTentativas, contarExpiradasSemResposta, decidirReplayRechamada,
  detectarAlteracao, decidirRechamada, decidirInsercaoManual, agruparCadeiasChamadas,
} = require('../services/freightCalls/rechamadaManual');
const {
  mapearItemAprovacaoChamada, mapearItemAprovacaoFrete,
} = require('../services/freights/aprovacaoGestor');

const AGORA = new Date('2026-12-22T08:00:00Z').getTime();
const chamadaExpirada = (id, extra = {}) => ({
  id, origem: 'Luís Eduardo Magalhães, Bahia', destino: 'Salvador, Bahia',
  status: 'expirada', caminhoes_necessarios: 1, peso_total_kg: 50000,
  valor_por_caminhao: 14000, valor_unitario: 14000,
  expires_at: '2026-12-22T05:44:00Z', created_at: '2026-12-22T05:14:00Z',
  ...extra,
});

test('re-chamada idêntica já aprovada não exige nova aprovação do gestor', () => {
  const decisao = decidirRechamada({
    exige: true, criadorPodeAprovar: false, alterou: false, aprovacaoAnterior: 'aprovada',
  });
  assert.equal(decisao.aprovacao_status, 'aprovada');
  assert.equal(decisao.exige_nova_aprovacao, false);
  assert.equal(decisao.motivo, 'dados_inalterados_ja_aprovados');
});

test('re-chamada com valor/rota/peso alterados volta para aprovação', () => {
  const original = chamadaExpirada('c1');
  assert.equal(detectarAlteracao(original, {}).alterou, false);
  assert.deepEqual(detectarAlteracao(original, { valor_unitario: 15000 }).campos_alterados, ['valor_unitario']);
  assert.equal(detectarAlteracao(original, { destino: 'Feira de Santana, Bahia' }).alterou, true);
  assert.equal(detectarAlteracao(original, { peso_total_kg: 40000 }).alterou, true);
  const decisao = decidirRechamada({
    exige: true, criadorPodeAprovar: false, alterou: true, aprovacaoAnterior: 'aprovada',
  });
  assert.equal(decisao.aprovacao_status, 'aguardando');
  assert.equal(decisao.exige_nova_aprovacao, true);
});

test('re-chamada sem aprovação anterior (opção ligada depois) aguarda gestor', () => {
  const decisao = decidirRechamada({
    exige: true, criadorPodeAprovar: false, alterou: false, aprovacaoAnterior: null,
  });
  assert.equal(decisao.aprovacao_status, 'aguardando');
  assert.equal(decidirRechamada({ exige: false }).aprovacao_status, 'nao_exigida');
  assert.equal(decidirRechamada({
    exige: true, criadorPodeAprovar: true, alterou: true,
  }).aprovacao_status, 'aprovada');
});

test('inserção manual imediata exige gestor; após duas expiradas, direto com ciência', () => {
  const imediata = decidirInsercaoManual({
    exige: true, criadorPodeAprovar: false, tentativasExpiradasSemResposta: 1,
  });
  assert.equal(imediata.caminho, 'imediato_com_gestor');
  assert.equal(imediata.exige_gestor, true);
  assert.equal(imediata.aprovacao_status, 'aguardando');

  const aposDuas = decidirInsercaoManual({
    exige: true, criadorPodeAprovar: false, tentativasExpiradasSemResposta: 2,
  });
  assert.equal(aposDuas.caminho, 'apos_duas_expiradas');
  assert.equal(aposDuas.exige_gestor, false);
  assert.equal(aposDuas.notificar_gestor_ciencia, true);

  assert.equal(decidirInsercaoManual({
    exige: true, criadorPodeAprovar: true, tentativasExpiradasSemResposta: 0,
  }).caminho, 'imediato_autoaprovado');
  assert.equal(decidirInsercaoManual({
    exige: false, tentativasExpiradasSemResposta: 0,
  }).caminho, 'sem_aprovacao_empresa');
});

test('cadeia de tentativas conta expiradas sem resposta e liga anterior', () => {
  const c1 = chamadaExpirada('c1');
  const c2 = chamadaExpirada('c2', {
    observacao_lancamento: `${marcadorRechamada({ tentativa: 2, anteriorId: 'c1', resultadoAnterior: 'expirada' })} Re-chamada`,
  });
  const porId = {
    c1: { chamada: c1, ofertas: [{ status: 'expirada' }, { status: 'expirada' }] },
    c2: { chamada: c2, ofertas: [{ status: 'recusada' }] },
  };
  const cadeia = cadeiaTentativas('c2', porId, AGORA);
  assert.equal(cadeia.length, 2);
  assert.equal(cadeia[0].tentativa_numero, 1);
  assert.equal(cadeia[1].tentativa_numero, 2);
  assert.equal(cadeia[1].chamada_anterior_id, 'c1');
  assert.equal(contarExpiradasSemResposta(cadeia), 2);
  // Com duas expiradas, a manual já não exige gestor.
  assert.equal(decidirInsercaoManual({
    exige: true, tentativasExpiradasSemResposta: contarExpiradasSemResposta(cadeia),
  }).exige_gestor, false);
});

test('estado: aberta vencida deriva expirada; preenchida não re-chama nem manual', () => {
  const vencida = estadoParaRechamada(
    { status: 'aberta', caminhoes_necessarios: 1, expires_at: '2026-12-22T05:44:00Z' },
    [{ status: 'pendente' }], AGORA,
  );
  assert.equal(vencida.status_efetivo, 'expirada');
  assert.equal(vencida.pode_rechamar, true);
  assert.equal(vencida.pode_inserir_manual, true);

  const preenchida = estadoParaRechamada(
    { status: 'preenchida', caminhoes_necessarios: 1 }, [{ status: 'aceita' }], AGORA,
  );
  assert.equal(preenchida.pode_rechamar, false);
  assert.equal(preenchida.pode_inserir_manual, false);

  const parcial = estadoParaRechamada(
    { status: 'expirada', caminhoes_necessarios: 2 },
    [{ status: 'aceita' }, { status: 'expirada' }], AGORA,
  );
  assert.equal(parcial.vagas_restantes, 1);
  assert.equal(parcial.pode_rechamar, true);
});

test('marcadores de auditoria ida e volta; coluna da 145 vence o marcador', () => {
  const obs = `${marcadorInsercaoManual({ chamadaId: 'c9', tentativasExpiradas: 2, caminho: 'apos_duas_expiradas' })} Motivo: já está na fazenda`;
  assert.deepEqual(parseMarcadorInsercaoManual(obs), {
    chamada_id: 'c9', tentativas_expiradas: 2, caminho: 'apos_duas_expiradas',
  });
  assert.deepEqual(parseMarcadorRechamada(marcadorRechamada({
    tentativa: 3, anteriorId: 'c8', resultadoAnterior: 'sem_motoristas',
  })), { tentativa_numero: 3, chamada_anterior_id: 'c8', resultado_anterior: 'sem_motoristas' });
  const ligacao = ligacaoDaChamada({
    tentativa_numero: 4, chamada_anterior_id: 'c3', resultado_anterior: 'expirada',
    observacao_lancamento: marcadorRechamada({ tentativa: 2, anteriorId: 'c1', resultadoAnterior: 'expirada' }),
  });
  assert.equal(ligacao.tentativa_numero, 4);
  assert.equal(ligacao.chamada_anterior_id, 'c3');
});

test('auditoria visível ao gestor: tentativa e inserção manual nos cards', () => {
  const itemChamada = mapearItemAprovacaoChamada({
    ...chamadaExpirada('c2'),
    observacao_lancamento: `${marcadorRechamada({ tentativa: 2, anteriorId: 'c1', resultadoAnterior: 'expirada' })} Re-chamada`,
  });
  assert.equal(itemChamada.tentativa_numero, 2);
  assert.equal(itemChamada.resultado_anterior, 'expirada');

  const itemFrete = mapearItemAprovacaoFrete({
    id: 'f1', origem: 'LEM', destino: 'Salvador', valor_frete: 14000, toneladas: 50,
    observacao_lancamento: `${marcadorInsercaoManual({ chamadaId: 'c2', tentativasExpiradas: 2, caminho: 'apos_duas_expiradas' })} Motivo: confirmado por telefone`,
  });
  assert.equal(itemFrete.insercao_manual.caminho, 'apos_duas_expiradas');
  assert.equal(itemFrete.insercao_manual.tentativas_expiradas_sem_resposta, 2);
});

test('sequência 2026-12-22: expirada → re-chamada → recusa/cancelada → re-chama de novo', () => {
  // Tentativa 1 expirou; tentativa 2 foi recusada no app e consta
  // cancelada. A cancelada TEM que oferecer re-chamada/manual (antes
  // ficava sem botões e o clique na tentativa 1 devolvia a morta).
  const c2 = estadoParaRechamada(
    { status: 'cancelada', caminhoes_necessarios: 1 },
    [{ status: 'recusada' }, { status: 'cancelada' }], AGORA,
  );
  assert.equal(c2.status_efetivo, 'cancelada');
  assert.equal(c2.pode_rechamar, true);
  assert.equal(c2.pode_inserir_manual, true);
  // Cancelamento não conta como expirada para a regra das duas.
  assert.equal(c2.expirada_sem_resposta, false);

  // Recusa do gestor continua bloqueada: re-chamar não contorna o gestor.
  const recusadaGestor = estadoParaRechamada(
    { status: 'recusada', caminhoes_necessarios: 1 }, [], AGORA,
  );
  assert.equal(recusadaGestor.pode_rechamar, false);
  assert.equal(recusadaGestor.pode_inserir_manual, false);

  // Cadeia completa conta só a expirada de verdade.
  const c1 = chamadaExpirada('c1');
  const chamada2 = {
    ...chamadaExpirada('c2'), status: 'cancelada',
    observacao_lancamento: `${marcadorRechamada({ tentativa: 2, anteriorId: 'c1', resultadoAnterior: 'expirada' })} Re-chamada`,
  };
  const cadeia = cadeiaTentativas('c2', {
    c1: { chamada: c1, ofertas: [{ status: 'expirada' }] },
    c2: { chamada: chamada2, ofertas: [{ status: 'recusada' }] },
  }, AGORA);
  assert.equal(cadeia.length, 2);
  assert.equal(cadeia[1].pode_rechamar, true);
  assert.equal(contarExpiradasSemResposta(cadeia), 1);
});

test('replay de tentativa morta avança a cadeia; filha viva é replay', () => {
  const morta = estadoParaRechamada(
    { status: 'cancelada', caminhoes_necessarios: 1 }, [{ status: 'recusada' }], AGORA,
  );
  assert.equal(decidirReplayRechamada(morta), 'avancar_cadeia');
  const viva = estadoParaRechamada(
    { status: 'aberta', caminhoes_necessarios: 1, expires_at: '2026-12-22T09:00:00Z' },
    [{ status: 'pendente' }], AGORA,
  );
  assert.equal(decidirReplayRechamada(viva), 'replay');
  const aguardando = estadoParaRechamada(
    { status: 'aguardando_aprovacao', caminhoes_necessarios: 1 }, [], AGORA,
  );
  assert.equal(decidirReplayRechamada(aguardando), 'replay');
});

test('agruparCadeiasChamadas: tentativas separadas viram um card da vigente', () => {
  const tentativa = (n, status) => ({
    id: `c${n}`, status, status_efetivo: status, caminhoes_necessarios: 1,
    confirmados: 0, pendentes: status === 'aberta' ? 2 : 0,
    recusadas: status === 'cancelada' ? 1 : 0,
    created_at: `2026-12-22T0${n}:00:00Z`, pode_rechamar: status !== 'aberta',
    ...(n > 1 ? {
      observacao_lancamento:
        `[rechamada tentativa:${n} anterior:c${n - 1} resultado_anterior:${n === 4 ? 'cancelada' : 'expirada'}] Re-chamada`,
    } : {}),
  });
  const cards = agruparCadeiasChamadas([
    tentativa(4, 'aberta'), tentativa(3, 'cancelada'),
    tentativa(2, 'expirada'), tentativa(1, 'expirada'),
  ]);
  assert.equal(cards.length, 1);
  assert.equal(cards[0].id, 'c4');
  assert.equal(cards[0].status_efetivo, 'aberta');
  assert.equal(cards[0].total_tentativas, 4);
  assert.deepEqual(cards[0].historico_tentativas.map((t) => t.tentativa_numero), [1, 2, 3, 4]);
  assert.equal(cards[0].tentativas_expiradas_sem_resposta, 2);
  // Ação é a da vigente (aberta), não a das anteriores encerradas.
  assert.equal(cards[0].pode_rechamar, false);
  // Reagrupar (defesa do cliente / chamada dupla) não perde a contagem.
  const reagrupados = agruparCadeiasChamadas(cards);
  assert.equal(reagrupados.length, 1);
  assert.equal(reagrupados[0].total_tentativas, 4);
  assert.equal(reagrupados[0].historico_tentativas.length, 4);
});

test('agruparCadeiasChamadas: ehChamada protege frete de inserção manual', () => {
  const cards = agruparCadeiasChamadas([
    { tipo: 'chamada', id: 'c2', status: 'aberta', status_efetivo: 'aberta',
      caminhoes_necessarios: 1, confirmados: 0, tentativa_numero: 2,
      chamada_anterior_id: 'c1', created_at: '2026-12-22T02:00:00Z' },
    { tipo: 'chamada', id: 'c1', status: 'expirada', status_efetivo: 'expirada',
      caminhoes_necessarios: 1, confirmados: 0, tentativa_numero: 1,
      created_at: '2026-12-22T01:00:00Z' },
    { tipo: 'frete', id: 'f1', status_efetivo: 'ativo', caminhoes_necessarios: 1,
      confirmados: 1, created_at: '2026-12-22T03:00:00Z' },
  ], { ehChamada: (item) => item.tipo === 'chamada' });
  assert.equal(cards.length, 2);
  assert.equal(cards[0].id, 'c2');
  assert.equal(cards[0].total_tentativas, 2);
  assert.equal(cards[1].id, 'f1');
  assert.equal(cards[1].total_tentativas, undefined);
});
