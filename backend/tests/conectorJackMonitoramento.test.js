'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  tokenValido, resumirChamados, resumirIncidentes,
  chamadoMinimo, validarAcao,
} = require('../services/jackMonitorService');

test('token fail-closed: sem env, curto ou diferente não passa', () => {
  const bom = 'x'.repeat(40);
  assert.equal(tokenValido(bom, bom), true);
  assert.equal(tokenValido(bom, ''), false);
  assert.equal(tokenValido('curto', 'curto'), false);
  assert.equal(tokenValido('y'.repeat(40), bom), false);
  assert.equal(tokenValido('', bom), false);
});

test('resumo de chamados: abertos, sem responsável e SLA', () => {
  const agora = new Date('2026-12-21T20:00:00Z');
  const r = resumirChamados([
    { status: 'novo', severidade: 'S1', responsavel_id: null, resolucao_ate: '2026-12-21T19:00:00Z' },
    { status: 'em_atendimento', severidade: 'S3', responsavel_id: 'u1', resolucao_ate: '2026-12-21T21:00:00Z' },
    { status: 'resolvido', severidade: 'S1', responsavel_id: null, resolucao_ate: '2026-12-21T19:00:00Z' },
  ], agora);
  assert.equal(r.abertos, 2);
  assert.equal(r.sem_responsavel, 1);
  assert.equal(r.sla_estourado, 1);
  assert.equal(r.sla_vencendo_2h, 1);
  assert.equal(r.por_severidade.S1, 1);
});

test('resumo de incidentes agrupa por fingerprint', () => {
  const r = resumirIncidentes([
    { status: 'aberto', severity: 'alta', fingerprint: 'a' },
    { status: 'aberto', severity: 'alta', fingerprint: 'a' },
    { status: 'resolvido', severity: 'critica', fingerprint: 'b' },
  ]);
  assert.deepEqual(r, { abertos: 2, grupos: 1, por_severidade: { critica: 0, alta: 2, media: 0 } });
});

test('chamado mínimo não vaza descrição nem contato', () => {
  const m = chamadoMinimo({
    id: '1', numero: 1001, empresa_id: 'e', status: 'novo', severidade: 'S2',
    tipo: 'problema', categoria: 'frete', assunto: 'Erro', descricao: 'segredo',
    solicitante_id: 'u', responsavel_id: null, criado_em: 'x', atualizado_em: 'y',
  });
  assert.equal('descricao' in m, false);
  assert.equal('solicitante_id' in m, false);
});

test('validarAcao exige descrição e ticket quando aplica', () => {
  assert.ok(validarAcao({ tipo: 'observacao', descricao: 'curta' }).erros.length);
  assert.ok(validarAcao({ tipo: 'nota_interna', descricao: 'nota suficientemente longa' }).erros.length);
  assert.equal(validarAcao({
    tipo: 'relatorio_correcao', descricao: 'corrigido o botão quebrado, PR #000',
  }).erros.length, 0);
  assert.ok(validarAcao({ tipo: 'apagar_tudo', descricao: 'tentativa fora do escopo' }).erros.length);
});

test('migration 141 aditiva com RLS e rota com gates', () => {
  const mig = fs.readFileSync(path.join(__dirname, '..', 'migrations', '141_conector_jack_monitoramento.sql'), 'utf8');
  assert.match(mig, /CREATE TABLE IF NOT EXISTS public\.jack_monitor_acoes/);
  assert.match(mig, /ENABLE ROW LEVEL SECURITY/);
  assert.match(mig, /REVOKE ALL ON public\.jack_monitor_acoes FROM PUBLIC, anon, authenticated/);
  const rota = fs.readFileSync(path.join(__dirname, '..', 'routes', 'monitoramentoJack.js'), 'utf8');
  assert.match(rota, /X-Jack-Monitor-Token/);
  assert.match(rota, /Provisionar o usuário Jack é só do super-admin/);
  assert.match(rota, /analista_senior_gerente_suporte_ti/);
  assert.doesNotMatch(rota, /is_super_admin: true/);
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert.match(server, /\/monitoramento-jack/);
});
