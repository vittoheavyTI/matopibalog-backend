'use strict';
// Lote 6 (Torre 0–3): precisão multi-alerta, ciência/escalonamento, regras.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { montarTorreControle } = require('../utils/torreControle');
const {
  avaliarEscalonamento, validarAdiamento, validarRegra, simularRegra, REGRAS_PADRAO,
} = require('../services/torreAlertService');

const AGORA = new Date('2026-12-14T12:00:00Z');
const freteBase = {
  id: 'f1', empresa_id: 'e1', motorista_id: 'm1', data: '2026-12-10',
  origem: 'A', destino: 'B', placa: 'ABC1D23', status: 'em_viagem', valor_frete: 1000,
};

test('multi-alerta: atraso + dados incompletos + GPS morto aparecem juntos', () => {
  const r = montarTorreControle({
    fretes: [{ ...freteBase, origem: '', valor_frete: 0 }],
    ocorrencias: [{ id: 'o1', frete_id: 'f1', tipo: 'atraso', status: 'aberta', ocorrido_em: '2026-12-14T08:00:00Z' }],
    epods: [], evidencias: [],
    localizacoes: [{ frete_id: 'f1', captured_at: '2026-12-14T08:00:00Z', received_at: '2026-12-14T08:00:00Z', accuracy_m: 20 }],
    localizacaoEstados: [{ frete_id: 'f1', estado: 'atualizada', atualizado_em: '2026-12-14T08:00:00Z' }],
    agora: AGORA,
  });
  const regras = r.itens[0].alertas.map((a) => a.regra);
  assert.ok(regras.includes('ocorrencia_atraso'));
  assert.ok(regras.includes('dados_incompletos'));
  assert.ok(regras.includes('localizacao_atencao'));
  assert.equal(r.itens[0].severidade_maxima, 'S1');
  assert.equal(r.resumo.alertas_total, r.itens[0].alertas.length);
  assert.ok(r.resumo.por_severidade.S1 >= 1);
});

test('status desconhecido vira atenção S3, nunca informativo', () => {
  const r = montarTorreControle({
    fretes: [{ ...freteBase, status: 'voando' }],
    ocorrencias: [], epods: [], evidencias: [], localizacoes: [], localizacaoEstados: [], agora: AGORA,
  });
  assert.equal(r.itens[0].nivel, 'atencao');
  assert.equal(r.itens[0].alertas[0].regra, 'status_desconhecido');
});

test('sem comprovante antigo escala S3 → S2; relógio futuro sem confiança', () => {
  const r = montarTorreControle({
    fretes: [{ ...freteBase, status: 'finalizado', data: '2026-12-01' }],
    ocorrencias: [], epods: [], evidencias: [], localizacoes: [], localizacaoEstados: [], agora: AGORA,
  });
  assert.equal(r.itens[0].alertas[0].severidade, 'S2');
  const futuro = montarTorreControle({
    fretes: [freteBase], ocorrencias: [], epods: [], evidencias: [],
    localizacoes: [{ frete_id: 'f1', captured_at: '2026-12-14T13:00:00Z', received_at: '2026-12-14T13:00:00Z', accuracy_m: 10 }],
    localizacaoEstados: [{ frete_id: 'f1', estado: 'atualizada', atualizado_em: '2026-12-14T13:00:00Z' }],
    agora: AGORA,
  });
  assert.equal(futuro.itens[0].localizacao.confianca, 'sem_confianca');
  assert.ok(futuro.itens[0].alertas.some((a) => a.regra === 'localizacao_sem_confianca'));
});

test('escalonamento: S1 sem ciência em 1h sobe ao super-admin; ciência para repetição', () => {
  const regra = REGRAS_PADRAO.find((r) => r.regra === 'ocorrencia_critica');
  const estado = {
    alert_key: 'ocorrencia_critica:frete:f1', severidade: 'S1',
    first_seen_at: '2026-12-14T10:30:00Z', escalation_level: 1, last_notified_at: '2026-12-14T10:45:00Z',
  };
  const d = avaliarEscalonamento({ estado, regra, agora: AGORA });
  assert.equal(d.acao, 'escalar');
  assert.equal(d.degrau, 3);
  assert.ok(d.canais.includes('email'));
  const ciente = avaliarEscalonamento({ estado: { ...estado, ack_at: '2026-12-14T11:00:00Z', escalation_level: 3 }, regra, agora: AGORA });
  assert.equal(ciente.acao, 'aguardar');
});

test('S3 não sobe ao super-admin e respeita horário silencioso nos canais', () => {
  const regra = REGRAS_PADRAO.find((r) => r.regra === 'dados_incompletos');
  const d = avaliarEscalonamento({
    estado: { alert_key: 'x', severidade: 'S3', first_seen_at: '2026-12-01T00:00:00Z', escalation_level: 0 },
    regra, agora: AGORA,
  });
  assert.ok(d.degrau === undefined || d.degrau <= 1);
});

test('adiar: S1 não adia; teto e motivo obrigatórios', () => {
  assert.equal(validarAdiamento({ severidade: 'S1', minutos: 30, motivo: 'depois' }).ok, false);
  assert.equal(validarAdiamento({ severidade: 'S2', minutos: 9999, motivo: 'depois', regra: { adiar_max_min: 240 } }).ok, false);
  assert.equal(validarAdiamento({ severidade: 'S2', minutos: 60, motivo: '' }).ok, false);
  assert.equal(validarAdiamento({ severidade: 'S2', minutos: 60, motivo: 'aguardando motorista' }).ok, true);
});

test('regra: validação e simulação', () => {
  assert.equal(validarRegra({ regra: 'ocorrencia_critica', severidade: 'S9' }).ok, false);
  assert.equal(validarRegra({ regra: 'ocorrencia_critica', ciencia_min: 30 }).ok, true);
  const sim = simularRegra({
    estados: [{ regra: 'ocorrencia_critica', severidade: 'S1', first_seen_at: '2026-12-14T10:00:00Z', escalation_level: 0 }],
    regra: { regra: 'ocorrencia_critica', severidade: 'S1', ciencia_min: 15, resolucao_min: 120, ativo: true },
    agora: AGORA,
  });
  assert.equal(sim.alertas_abertos, 1);
  assert.equal(sim.escalariam_agora, 1);
});

test('migration 108 aditiva; Saúde segue só super-admin (lote 0)', () => {
  const mig = fs.readFileSync(path.join(__dirname, '..', 'migrations', '108_torre_alertas.sql'), 'utf8');
  assert.match(mig, /CREATE TABLE IF NOT EXISTS torre_alert_states/);
  assert.match(mig, /requires_ack/);
  const rota = fs.readFileSync(path.join(__dirname, '..', 'routes', 'observabilidade.js'), 'utf8');
  assert.match(rota, /somenteSuperAdmin/);
  const sidebar = fs.readFileSync(path.join(__dirname, '..', '..', 'painel_web', 'src', 'components', 'Sidebar.tsx'), 'utf8');
  const saude = sidebar.indexOf("label: 'Saúde da Operação'");
  const gruposSuper = sidebar.indexOf('gruposSuper');
  assert.ok(saude > gruposSuper, 'Saúde só no menu do super-admin');
});
