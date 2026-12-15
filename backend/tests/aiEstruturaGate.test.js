'use strict';

// Testes puros da estrutura IA (sem express/banco/rede): node --test
const test = require('node:test');
const assert = require('node:assert/strict');

const { avaliarGateIA, resumoEstruturaIA, lerConfigEstruturaIA } = require('../services/ai/estruturaConfig');
const { criarSessaoVoz, encerrarSessaoVoz, contarSessoesHoje } = require('../services/ai/voiceSessions');

const ABERTO = { AI_ENABLED: 'true', AI_MONTHLY_BUDGET_USD: '50' };
const VOZ_ABERTA = { ...ABERTO, AI_VOICE_ENABLED: 'true', AI_VOICE_WS_URL: 'wss://voz.exemplo.com/ws' };

test('gate fechado por padrão: sem env, chat e voz negados', () => {
  const chat = avaliarGateIA({ empresaId: 'emp-1', superficie: 'chat', env: {} });
  assert.equal(chat.permitido, false);
  assert.equal(chat.codigo, 'ia_desligada');
  assert.ok(chat.motivo.length > 0);
  const voz = avaliarGateIA({ empresaId: 'emp-1', superficie: 'voz', env: {} });
  assert.equal(voz.permitido, false);
});

test('kill-switch: AI_ENABLED=false fecha mesmo com teto e voz configurados', () => {
  const env = { ...VOZ_ABERTA, AI_ENABLED: 'false' };
  assert.equal(avaliarGateIA({ empresaId: 'emp-1', superficie: 'chat', env }).codigo, 'ia_desligada');
  assert.equal(avaliarGateIA({ empresaId: 'emp-1', superficie: 'voz', env }).codigo, 'ia_desligada');
  // Valor qualquer que não seja 'true' também fecha (fail-closed).
  assert.equal(avaliarGateIA({ empresaId: 'emp-1', env: { ...ABERTO, AI_ENABLED: 'talvez' } }).permitido, false);
});

test('teto zero/ausente/inválido fecha mesmo com AI_ENABLED=true', () => {
  for (const teto of ['0', '', 'abc', '-10']) {
    const gate = avaliarGateIA({ empresaId: 'emp-1', env: { AI_ENABLED: 'true', AI_MONTHLY_BUDGET_USD: teto } });
    assert.equal(gate.permitido, false, `teto=${teto}`);
    assert.equal(gate.codigo, 'orcamento_fechado');
  }
  assert.equal(avaliarGateIA({ empresaId: 'emp-1', env: ABERTO }).permitido, true);
});

test('piloto: só empresas da allowlist; lista vazia não restringe', () => {
  const env = { ...ABERTO, AI_PILOT_COMPANY_IDS: 'emp-1, emp-2' };
  assert.equal(avaliarGateIA({ empresaId: 'emp-1', env }).permitido, true);
  const fora = avaliarGateIA({ empresaId: 'emp-9', env });
  assert.equal(fora.permitido, false);
  assert.equal(fora.codigo, 'empresa_fora_do_piloto');
  assert.equal(avaliarGateIA({ empresaId: null, env }).permitido, false);
  assert.equal(avaliarGateIA({ empresaId: 'emp-9', env: ABERTO }).permitido, true);
});

test('super admin ignora o piloto, mas não kill-switch nem teto', () => {
  const env = { ...ABERTO, AI_PILOT_COMPANY_IDS: 'emp-1' };
  assert.equal(avaliarGateIA({ empresaId: 'emp-9', isSuperAdmin: true, env }).permitido, true);
  assert.equal(avaliarGateIA({ empresaId: 'emp-9', isSuperAdmin: true, env: { ...env, AI_ENABLED: 'false' } }).permitido, false);
  assert.equal(avaliarGateIA({ empresaId: 'emp-9', isSuperAdmin: true, env: { ...env, AI_MONTHLY_BUDGET_USD: '0' } }).permitido, false);
});

test('voz exige AI_VOICE_ENABLED e URL ws/wss válida, sem credencial embutida', () => {
  assert.equal(avaliarGateIA({ empresaId: 'emp-1', superficie: 'voz', env: ABERTO }).codigo, 'voz_desligada');
  assert.equal(
    avaliarGateIA({ empresaId: 'emp-1', superficie: 'voz', env: { ...ABERTO, AI_VOICE_ENABLED: 'true' } }).codigo,
    'voz_sem_url',
  );
  for (const url of ['https://voz.exemplo.com', 'wss://user:senha@voz.exemplo.com/ws', 'nao-e-url']) {
    const gate = avaliarGateIA({ empresaId: 'emp-1', superficie: 'voz', env: { ...ABERTO, AI_VOICE_ENABLED: 'true', AI_VOICE_WS_URL: url } });
    assert.equal(gate.permitido, false, url);
  }
  const ok = avaliarGateIA({ empresaId: 'emp-1', superficie: 'voz', env: VOZ_ABERTA });
  assert.equal(ok.permitido, true);
  assert.equal(ok.motivo, null);
});

test('quotas: padrões e sobrescrita por env; quota zerada fecha a superfície', () => {
  const padrao = avaliarGateIA({ empresaId: 'emp-1', superficie: 'voz', env: VOZ_ABERTA });
  assert.deepEqual(padrao.quotas, {
    chat_mensagens_dia: 200,
    voz_minutos_mes: 120,
    voz_sessoes_dia: 30,
    voz_duracao_max_minutos: 10,
  });
  const env = { ...VOZ_ABERTA, AI_VOICE_QUOTA_MINUTES_MONTH: '60', AI_VOICE_QUOTA_SESSIONS_DAY: '5', AI_VOICE_SESSION_MAX_MINUTES: '8' };
  assert.equal(avaliarGateIA({ empresaId: 'emp-1', superficie: 'voz', env }).quotas.voz_minutos_mes, 60);
  assert.equal(
    avaliarGateIA({ empresaId: 'emp-1', superficie: 'voz', env: { ...VOZ_ABERTA, AI_VOICE_QUOTA_SESSIONS_DAY: '0' } }).codigo,
    'quota_zerada',
  );
});

test('resumo público não vaza teto, URL nem allowlist', () => {
  const env = { ...VOZ_ABERTA, AI_PILOT_COMPANY_IDS: 'emp-secreta-1' };
  const resumo = resumoEstruturaIA({ empresaId: 'emp-secreta-1', env });
  const texto = JSON.stringify(resumo);
  assert.equal(resumo.chat.permitido, true);
  assert.equal(resumo.voz.estado, 'disponivel');
  assert.equal(resumo.gate_motivo, null);
  assert.ok(!texto.includes('voz.exemplo.com'));
  assert.ok(!texto.includes('emp-secreta-1'));
  assert.ok(!texto.includes('50'));
  const fechado = resumoEstruturaIA({ empresaId: 'emp-1', env: {} });
  assert.equal(fechado.voz.estado, 'em_preparacao');
  assert.ok(fechado.gate_motivo.length > 0);
});

test('config: parse de teto com vírgula e allowlist com espaços/duplicados', () => {
  const cfg = lerConfigEstruturaIA({ AI_MONTHLY_BUDGET_USD: '12,50', AI_PILOT_COMPANY_IDS: ' a ,b, a ' });
  assert.equal(cfg.tetoMensalUsd, 12.5);
  assert.deepEqual(cfg.empresasPiloto, ['a', 'b']);
});

test('sessão de voz: criar, contar hoje e encerrar de forma idempotente', () => {
  const agora = new Date('2026-12-15T12:00:00Z');
  const antes = contarSessoesHoje('emp-teste', agora);
  const sessao = criarSessaoVoz({ empresaId: 'emp-teste', userId: 'user-1', duracaoMaxMinutos: 10, agora });
  assert.ok(sessao.session_id);
  assert.equal(sessao.expira_em.toISOString(), '2026-12-15T12:10:00.000Z');
  assert.equal(contarSessoesHoje('emp-teste', agora), antes + 1);

  const fim1 = encerrarSessaoVoz({ sessionId: sessao.session_id, empresaId: 'emp-teste', motivo: 'concluido', agora });
  assert.equal(fim1.ja_encerrada, false);
  const fim2 = encerrarSessaoVoz({ sessionId: sessao.session_id, empresaId: 'emp-teste', agora });
  assert.equal(fim2.ja_encerrada, true);
  // Id desconhecido também não é erro (retry após expiração/limpeza).
  assert.equal(encerrarSessaoVoz({ sessionId: 'inexistente', empresaId: 'emp-teste', agora }).ja_encerrada, true);
});

test('sessão de voz: outra empresa não encerra nem confirma existência', () => {
  const agora = new Date('2026-12-15T13:00:00Z');
  const sessao = criarSessaoVoz({ empresaId: 'emp-a', userId: 'user-1', duracaoMaxMinutos: 10, agora });
  const tentativa = encerrarSessaoVoz({ sessionId: sessao.session_id, empresaId: 'emp-b', agora });
  assert.equal(tentativa.outro_tenant, true);
  assert.equal(tentativa.registro, null);
  // A sessão continua aberta para a empresa dona.
  assert.equal(encerrarSessaoVoz({ sessionId: sessao.session_id, empresaId: 'emp-a', agora }).ja_encerrada, false);
});
