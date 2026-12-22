'use strict';
const test = require('node:test');
const assert = require('node:assert');
const svc = require('../services/integridade/integridadeOperacional');
test('alteração pós-aprovação detecta campo sensível e ignora igual', () => {
  assert.deepStrictEqual(svc.camposAlteradosPosAprovacao({ aprovacao_status: 'aprovada', origem: 'A', valor_frete: 100 }, { origem: 'B', valor_frete: 100 }), ['origem']);
  assert.deepStrictEqual(svc.camposAlteradosPosAprovacao({ aprovacao_status: 'aguardando', origem: 'A' }, { origem: 'B' }), []);
});
test('comissão fora da regra e dentro da regra', () => {
  assert.ok(svc.comissaoForaDaRegra({ valorFrete: 1000, comissaoValor: 200, percentualRegra: 10, pagaComissao: true }));
  assert.strictEqual(svc.comissaoForaDaRegra({ valorFrete: 1000, comissaoValor: 100, percentualRegra: 10, pagaComissao: true }), null);
  assert.ok(svc.comissaoForaDaRegra({ valorFrete: 1000, comissaoValor: 50, percentualRegra: 10, pagaComissao: false }));
});
test('score explicável com teto e redutor, sem ranking', () => {
  const s = svc.scoreExplicavel([{ rotulo: 'a', pontos: 40 }, { rotulo: 'b', pontos: 40 }, { rotulo: 'c', pontos: -10 }]);
  assert.strictEqual(s.total, 70); assert.strictEqual(s.componentes.length, 3);
});
test('casos manual/comissão/documento com linguagem neutra', () => {
  const casos = [...svc.casosDeFretes([{ id: '1', origem: 'A', destino: 'B', insercao_manual: { caminho: 'apos_duas_expiradas' } }]),
    ...svc.casosDeDocumentos([{ id: 'd1', frete_id: '1', tipo: 'cte', status: 'cancelado' }])];
  assert.strictEqual(casos.length, 2);
  assert.ok(!/fraudador|culpado|suspeito/i.test(JSON.stringify(casos)));
});
test('desempenho: 10 mil fretes derivam casos sem bloquear', () => {
  const fretes = Array.from({ length: 10000 }, (_, i) => ({ id: String(i), valor_frete: 1000, comissao_calculada: 100, motoristas: { percentual_comissao: 10, paga_comissao: true } }));
  const t0 = Date.now(); const casos = svc.casosDeFretes(fretes); const ms = Date.now() - t0;
  assert.strictEqual(casos.length, 0); assert.ok(ms < 1000, `demorou ${ms}ms`);
});
