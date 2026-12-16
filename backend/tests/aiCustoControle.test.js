'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const custo = require('../services/ai/custoControle');
const { configDeLinhaControle, avaliarGateIA } = require('../services/ai/estruturaConfig');

const cfg = configDeLinhaControle({
  habilitada: true, teto_mensal_usd: 50, voz_habilitada: true,
  voz_ws_url: 'wss://voz.exemplo.com.br', empresas_piloto: [],
  chat_mensagens_dia: 200, voz_minutos_mes: 120, voz_sessoes_dia: 30,
  voz_duracao_max_minutos: 10, preco_entrada_usd_1m: 3, preco_saida_usd_1m: 15,
  preco_voz_usd_minuto: 0.05, max_tokens_saida: 1000,
});

test('estimativa de custo usa pior caso de saída e margem de entrada', () => {
  const estimado = custo.estimarCustoChamadaUsd({
    system: 'x'.repeat(4000), messages: [{ role: 'user', content: 'oi' }], tools: [], cfg,
  });
  // entrada ~ (4002/4)*1.25+256 ≈ 1507 tokens; saída 1000
  assert.ok(estimado > (1500 * 3 + 1000 * 15) / 1e6);
  assert.equal(custo.custoTokensUsd({ tokensEntrada: 1_000_000, tokensSaida: 1_000_000, precos: cfg.precos }), 18);
});

test('preços zerados não liberam provedor pago', () => {
  assert.equal(custo.precosChatConfigurados(cfg), true);
  assert.equal(custo.precosChatConfigurados(configDeLinhaControle({ habilitada: true, teto_mensal_usd: 50 })), false);
});

test('config do painel inválida é fail-closed', () => {
  const ruim = configDeLinhaControle({ habilitada: 'sim', teto_mensal_usd: -5, voz_ws_url: 'https://x' });
  assert.equal(ruim.habilitada, false);
  assert.equal(ruim.tetoMensalUsd, 0);
  assert.equal(ruim.vozWsUrl, null);
  assert.equal(avaliarGateIA({ cfg: ruim }).permitido, false);
  assert.equal(avaliarGateIA({ cfg }).permitido, true);
});

function supabaseFake(respostasRpc) {
  const chamadas = [];
  return {
    chamadas,
    async rpc(nome, args) {
      chamadas.push({ nome, args });
      return respostasRpc[nome] || { data: { ok: true }, error: null };
    },
  };
}

test('guarda reserva antes e finaliza com usage real', async () => {
  const sb = supabaseFake({
    ai_reservar_uso: { data: { ok: true, reserva_id: 'r1' }, error: null },
    ai_finalizar_uso: { data: { ok: true }, error: null },
  });
  const guarda = custo.criarGuardaUso({ supabase: sb, cfg, empresaId: 'e1', usuarioId: 'u1', pago: true, modelo: 'm' });
  const reserva = await guarda.antesDaChamada({ system: 's', messages: [{ role: 'user', content: 'oi' }], tools: [] });
  assert.equal(reserva.ok, true);
  assert.ok(sb.chamadas[0].args.p_custo_estimado_usd > 0);
  assert.equal(sb.chamadas[0].args.p_teto_global_usd, 50);
  await guarda.depoisDaChamada(reserva, { prompt_tokens: 1000, completion_tokens: 500 });
  const fim = sb.chamadas[1].args;
  assert.equal(fim.p_custo_final_usd, (1000 * 3 + 500 * 15) / 1e6);
  assert.equal(fim.p_tokens_entrada, 1000);
});

test('sem usage cobra a estimativa reservada', async () => {
  const sb = supabaseFake({
    ai_reservar_uso: { data: { ok: true, reserva_id: 'r1' }, error: null },
    ai_finalizar_uso: { data: { ok: true }, error: null },
  });
  const guarda = custo.criarGuardaUso({ supabase: sb, cfg, empresaId: 'e1', pago: true });
  const reserva = await guarda.antesDaChamada({ system: 's', messages: [], tools: [] });
  await guarda.depoisDaChamada(reserva, null);
  assert.equal(sb.chamadas[1].args.p_custo_final_usd, reserva.estimadoUsd);
  assert.equal(sb.chamadas[1].args.p_detalhe, 'usage_ausente_cobrada_estimativa');
});

test('teto atingido e controle indisponível negam a reserva', async () => {
  const teto = supabaseFake({ ai_reservar_uso: { data: { ok: false, codigo: 'teto_mensal_atingido' }, error: null } });
  const g1 = custo.criarGuardaUso({ supabase: teto, cfg, empresaId: 'e1', pago: true });
  assert.deepEqual(await g1.antesDaChamada({ system: '', messages: [], tools: [] }),
    { ok: false, codigo: 'teto_mensal_atingido' });

  const erro = supabaseFake({ ai_reservar_uso: { data: null, error: new Error('sem tabela') } });
  const g2 = custo.criarGuardaUso({ supabase: erro, cfg, empresaId: 'e1', pago: true });
  assert.equal((await g2.antesDaChamada({ system: '', messages: [], tools: [] })).codigo,
    'controle_custos_indisponivel');
});

test('migration 113: lock atômico, quotas no ledger e RLS super-admin', () => {
  const sql = fs.readFileSync(path.join(__dirname, '..', 'migrations', '113_ai_custos_quotas.sql'), 'utf8');
  assert.match(sql, /pg_advisory_xact_lock\(hashtext\('ai_budget:'/);
  assert.match(sql, /pg_advisory_xact_lock\(hashtext\('ai_empresa:'/);
  assert.match(sql, /teto_mensal_atingido/);
  assert.match(sql, /quota_chat_atingida/);
  assert.match(sql, /quota_voz_minutos_atingida/);
  assert.match(sql, /quota_sessoes_atingida/);
  assert.match(sql, /ENABLE ROW LEVEL SECURITY/);
  assert.match(sql, /rls_is_super_admin\(\)/);
  assert.match(sql, /INSERT INTO public\.ai_controle \(id\) VALUES \(1\)/);
  assert.doesNotMatch(sql, /DROP TABLE|DELETE FROM|TRUNCATE/i);
});

test('falha de finalização após usage: retry, marca incerta e nunca libera', async () => {
  const sb = supabaseFake({
    ai_reservar_uso: { data: { ok: true, reserva_id: 'r-incerta' }, error: null },
    ai_finalizar_uso: { data: null, error: new Error('falha de gravação') },
    ai_marcar_reserva_incerta: { data: { ok: true, status: 'incerta' }, error: null },
  });
  const guarda = custo.criarGuardaUso({ supabase: sb, cfg, empresaId: 'e1', pago: true, atrasoRetryMs: 0 });
  const reserva = await guarda.antesDaChamada({ system: 's', messages: [], tools: [] });
  const resultado = await guarda.depoisDaChamada(reserva, { prompt_tokens: 100, completion_tokens: 50 });
  assert.equal(resultado.ok, false);
  assert.equal(resultado.incerta, true);
  assert.equal(resultado.marcada, true);
  const finalizacoes = sb.chamadas.filter((c) => c.nome === 'ai_finalizar_uso');
  assert.equal(finalizacoes.length, 3);
  assert.ok(finalizacoes.every((c) => c.args.p_status === 'consumida'));
  const marcacao = sb.chamadas.find((c) => c.nome === 'ai_marcar_reserva_incerta');
  assert.equal(marcacao.args.p_reserva_id, 'r-incerta');
});

test('finalização que falha uma vez e depois grava não vira incerta', async () => {
  let tentativas = 0;
  const sb = {
    chamadas: [],
    async rpc(nome, args) {
      this.chamadas.push({ nome, args });
      if (nome === 'ai_reservar_uso') return { data: { ok: true, reserva_id: 'r2' }, error: null };
      if (nome === 'ai_finalizar_uso') {
        tentativas += 1;
        return tentativas === 1
          ? { data: null, error: new Error('transitório') }
          : { data: { ok: true, status: 'consumida' }, error: null };
      }
      return { data: { ok: true }, error: null };
    },
  };
  const guarda = custo.criarGuardaUso({ supabase: sb, cfg, empresaId: 'e1', pago: true, atrasoRetryMs: 0 });
  const reserva = await guarda.antesDaChamada({ system: 's', messages: [], tools: [] });
  const resultado = await guarda.depoisDaChamada(reserva, { prompt_tokens: 10, completion_tokens: 5 });
  assert.equal(resultado.ok, true);
  assert.equal(sb.chamadas.some((c) => c.nome === 'ai_marcar_reserva_incerta'), false);
});

test('erro ambíguo do provedor não é pré-cobrança; rate limit é', () => {
  assert.equal(custo.erroPreCobrancaComprovado({ code: 'TIMEOUT' }), false);
  assert.equal(custo.erroPreCobrancaComprovado({ code: 'UPSTREAM_ERROR' }), false);
  assert.equal(custo.erroPreCobrancaComprovado({ code: 'INVALID_RESPONSE' }), false);
  assert.equal(custo.erroPreCobrancaComprovado({ code: 'RATE_LIMIT' }), true);
  assert.equal(custo.erroPreCobrancaComprovado({ code: 'NOT_CONFIGURED' }), true);
});

test('painel soma incerta e reservada expirada no comprometido e no restante', () => {
  const agora = Date.parse('2026-12-16T15:00:00Z');
  const { mes, porEmpresa } = custo.resumirLinhasIA([
    { empresa_id: 'e1', tipo: 'chat_chamada', status: 'consumida', custo_estimado_usd: 2, custo_final_usd: 1.5, criada_em: '2026-12-16T12:00:00Z', expira_em: '2026-12-16T12:10:00Z' },
    { empresa_id: 'e1', tipo: 'chat_chamada', status: 'incerta', custo_estimado_usd: 3, custo_final_usd: null, criada_em: '2026-12-16T12:00:00Z', expira_em: '2026-12-16T12:10:00Z' },
    { empresa_id: 'e1', tipo: 'voz_sessao', status: 'reservada', custo_estimado_usd: 4, voz_minutos_reservados: 10, criada_em: '2026-12-16T12:00:00Z', expira_em: '2026-12-16T12:10:00Z' },
    { empresa_id: 'e1', tipo: 'chat_chamada', status: 'reservada', custo_estimado_usd: 1, criada_em: '2026-12-16T14:55:00Z', expira_em: '2026-12-16T15:05:00Z' },
    { empresa_id: 'e1', tipo: 'chat_chamada', status: 'liberada', custo_estimado_usd: 99, criada_em: '2026-12-16T12:00:00Z', expira_em: '2026-12-16T12:10:00Z' },
  ], { tetoMensalUsd: 20, agora });
  assert.equal(mes.consumido_usd, 1.5);
  assert.equal(mes.reservado_usd, 1);
  assert.equal(mes.incerto_usd, 7);
  assert.equal(mes.incertas, 2);
  assert.equal(mes.comprometido_usd, 9.5);
  assert.equal(mes.restante_usd, 10.5);
  assert.equal(mes.minutos_voz_mes, 10);
  assert.equal(porEmpresa[0].incerto_usd, 7);
});

test('migration 115: incerta compromete teto/quotas e reconciliação é auditável', () => {
  const sql = fs.readFileSync(path.join(__dirname, '..', 'migrations', '115_ai_reserva_incerta_reconciliacao.sql'), 'utf8');
  assert.match(sql, /'incerta'/);
  assert.match(sql, /status IN \('consumida', 'reservada', 'incerta'\)/);
  assert.doesNotMatch(sql, /status = 'reservada' AND expira_em > v_agora/);
  assert.match(sql, /ai_marcar_reserva_incerta/);
  assert.match(sql, /ai_reconciliar_reserva/);
  assert.match(sql, /reserva_incerta_requer_reconciliacao/);
  assert.match(sql, /reconciliada_por/);
  assert.match(sql, /ai_controle_auditoria/);
  assert.doesNotMatch(sql, /DROP TABLE|DELETE FROM|TRUNCATE/i);
  const livro = fs.readFileSync(path.join(__dirname, '..', '..', 'docs', 'MIGRATIONS_APLICADAS.md'), 'utf8');
  assert.match(livro, /113 `ai_custos_quotas` \| Aplicada, fora do histórico padrão/);
  assert.match(livro, /115 `ai_reserva_incerta_reconciliacao` \| Aplicada, fora do histórico padrão/);
});

test('voz por componente: soma modelo/STT/TTS/telefonia/infra e zero exige confirmação', () => {
  const comComponentes = configDeLinhaControle({
    habilitada: true, teto_mensal_usd: 50, teto_mensal_empresa_usd: 10,
    preco_voz_usd_minuto: 9,
    preco_voz_modelo_usd_minuto: 0.01, preco_voz_stt_usd_minuto: 0.02,
    preco_voz_tts_usd_minuto: 0.03, preco_voz_telefonia_usd_minuto: 0.04,
    preco_voz_infraestrutura_usd_minuto: 0.05,
  });
  assert.equal(comComponentes.tetoMensalEmpresaUsd, 10);
  assert.ok(Math.abs(comComponentes.precos.vozUsdMinuto - 0.15) < 1e-9);
  assert.equal(custo.precosVozConfigurados(comComponentes), true);
  const breakdown = custo.custoVozComponentesUsd(comComponentes, 10);
  assert.ok(Math.abs(breakdown.infraestrutura - 0.5) < 1e-9);
  assert.ok(Math.abs(Object.values(breakdown).reduce((a, b) => a + b, 0) - 1.5) < 1e-9);

  const semPreco = configDeLinhaControle({ habilitada: true, teto_mensal_usd: 50 });
  assert.equal(custo.precosVozConfigurados(semPreco), false);
  const zeroConfirmado = configDeLinhaControle({
    habilitada: true, teto_mensal_usd: 50, voz_custo_zero_confirmado: true,
  });
  assert.equal(custo.precosVozConfigurados(zeroConfirmado), true);
  // Legado sem componentes não inventa rateio.
  assert.equal(custo.custoVozComponentesUsd(cfg, 10), null);
});

test('resumo por componente separa discriminado de não discriminado', () => {
  const agora = Date.parse('2026-12-16T15:00:00Z');
  const { mes } = custo.resumirLinhasIA([
    { empresa_id: 'e1', tipo: 'voz_sessao', status: 'consumida', custo_estimado_usd: 2, custo_final_usd: 1.5, voz_minutos_reservados: 10, voz_minutos_reais: 10, componentes_finais: { modelo: 0.5, stt: 0.4, tts: 0.3, telefonia: 0, infraestrutura: 0.3 }, criada_em: '2026-12-16T12:00:00Z', expira_em: '2026-12-16T12:10:00Z' },
    { empresa_id: 'e1', tipo: 'chat_chamada', status: 'incerta', custo_estimado_usd: 1, criada_em: '2026-12-16T12:00:00Z', expira_em: '2026-12-16T12:10:00Z' },
  ], { tetoMensalUsd: 20, agora });
  assert.equal(mes.componentes.modelo, 0.5);
  assert.equal(mes.componentes.infraestrutura, 0.3);
  assert.equal(mes.componentes.nao_discriminado, 1);
});

test('migration 115: teto por empresa e preços de voz por componente', () => {
  const sql = fs.readFileSync(path.join(__dirname, '..', 'migrations', '115_ai_reserva_incerta_reconciliacao.sql'), 'utf8');
  assert.match(sql, /teto_empresa_atingido/);
  assert.match(sql, /ai_empresa_controle/);
  assert.match(sql, /teto_mensal_empresa_usd/);
  assert.match(sql, /preco_voz_modelo_usd_minuto/);
  assert.match(sql, /preco_voz_stt_usd_minuto/);
  assert.match(sql, /preco_voz_tts_usd_minuto/);
  assert.match(sql, /preco_voz_telefonia_usd_minuto/);
  assert.match(sql, /preco_voz_infraestrutura_usd_minuto/);
  assert.match(sql, /voz_custo_zero_confirmado/);
  assert.match(sql, /componentes_estimados/);
  assert.match(sql, /componentes_finais/);
});
