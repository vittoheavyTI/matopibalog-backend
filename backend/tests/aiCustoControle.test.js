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
