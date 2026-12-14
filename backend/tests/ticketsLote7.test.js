'use strict';
// Lote 7: tickets/SLA — domínio, analista sem poderes de dono, migration.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  severidadeDe, calcularPrazos, relogioSla, validarAnexo, validarAbertura,
  contemSegredo, transicaoValida, gerarTokenAutorizacao, hashToken, linksContato,
} = require('../services/ticketService');
const registry = require('../services/permissions/permissionRegistry');

test('severidade e prazos SLA (Scale metade)', () => {
  assert.equal(severidadeDe({ urgencia: 'alta', tipo: 'problema', categoria: 'frete' }), 'S1');
  assert.equal(severidadeDe({ urgencia: 'normal', tipo: 'acesso', categoria: 'acesso' }), 'S2');
  assert.equal(severidadeDe({ urgencia: 'baixa', tipo: 'duvida', categoria: 'duvida' }), 'S4');
  const agora = new Date('2026-12-14T12:00:00Z');
  const normal = calcularPrazos({ severidade: 'S1', agora });
  assert.equal(normal.primeira_resposta_min, 15);
  assert.equal(normal.resolucao_min, 240);
  const scale = calcularPrazos({ severidade: 'S1', agora, planoNome: 'Scale' });
  assert.equal(scale.resolucao_min, 120);
});

test('relógio SLA: risco, estouro e pausa aguardando cliente', () => {
  const ticket = {
    status: 'em_atendimento', criado_em: '2026-12-14T08:00:00Z',
    resolucao_ate: '2026-12-14T12:00:00Z', pausa_acumulada_min: 0,
  };
  assert.equal(relogioSla(ticket, new Date('2026-12-14T11:30:00Z')).em_risco, true);
  assert.equal(relogioSla(ticket, new Date('2026-12-14T12:30:00Z')).estourado, true);
  const pausado = relogioSla({ ...ticket, status: 'aguardando_cliente', pausado_em: '2026-12-14T11:00:00Z' },
    new Date('2026-12-15T12:00:00Z'));
  assert.equal(pausado.pausado, true);
  assert.equal(pausado.estourado, false);
});

test('anexos validados: tipo, extensão e 10 MB', () => {
  assert.equal(validarAnexo({ nome: 'print.png', mimetype: 'image/png', tamanho: 1000 }).ok, true);
  assert.equal(validarAnexo({ nome: 'evil.exe', mimetype: 'application/octet-stream', tamanho: 1000 }).ok, false);
  assert.equal(validarAnexo({ nome: 'doc.pdf', mimetype: 'image/png', tamanho: 1000 }).ok, false);
  assert.equal(validarAnexo({ nome: 'grande.pdf', mimetype: 'application/pdf', tamanho: 11 * 1024 * 1024 }).ok, false);
});

test('abertura: elevação exige gestor/permissão/justificativa; segredo bloqueado', () => {
  const semGestor = validarAbertura({
    tipo: 'acesso', categoria: 'acesso', assunto: 'Acesso', descricao: 'Preciso ver o financeiro',
    permissao_solicitada: 'financeiro',
  });
  assert.equal(semGestor.ok, false);
  const comSegredo = validarAbertura({
    tipo: 'problema', categoria: 'outro', assunto: 'Erro', descricao: 'minha senha: abc123 nao entra',
  });
  assert.equal(comSegredo.ok, false);
  assert.equal(contemSegredo('token=xyz'), true);
  assert.equal(validarAbertura({
    tipo: 'problema', categoria: 'frete', assunto: 'Erro ao finalizar',
    descricao: 'O app trava ao finalizar o frete',
  }).ok, true);
});

test('transições e token de autorização hasheado', () => {
  assert.equal(transicaoValida('novo', 'em_atendimento'), true);
  assert.equal(transicaoValida('novo', 'resolvido'), false);
  const { token, hash } = gerarTokenAutorizacao();
  assert.notEqual(token, hash);
  assert.equal(hashToken(token), hash);
});

test('analista granular sem poderes de dono', () => {
  const baseline = registry.templateBaselineMap('analista_suporte');
  for (const k of ['tickets.view_all', 'tickets.assign', 'tickets.pause_sla', 'support.impersonate_audited']) {
    assert.equal(baseline[k], true, k);
  }
  for (const k of ['permissions.manage', 'fleet.delete', 'finance.saas.view', 'company.settings.manage', 'users.manage']) {
    assert.equal(baseline[k], undefined, k);
  }
});

test('contato WhatsApp/Teams do solicitante', () => {
  const links = linksContato({ telefone: '(77) 99999-0000', email: 'a@b.com', assunto: 'ML-1041' });
  assert.match(links.whatsapp, /^https:\/\/wa\.me\/5577999990000/);
  assert.match(links.teams, /teams\.microsoft\.com/);
  assert.equal(linksContato({}).whatsapp, null);
});

test('migration 109 aditiva com bucket privado; rotas com gates', () => {
  const mig = fs.readFileSync(path.join(__dirname, '..', 'migrations', '109_tickets_sla.sql'), 'utf8');
  assert.match(mig, /CREATE TABLE IF NOT EXISTS support_tickets/);
  assert.match(mig, /'support-tickets', 'support-tickets', false/);
  assert.doesNotMatch(mig, /DROP TABLE/i);
  const rota = fs.readFileSync(path.join(__dirname, '..', 'routes', 'tickets.js'), 'utf8');
  assert.match(rota, /assumir-super.*isSuperAdmin|isSuperAdmin.*assumir/s);
  assert.match(rota, /autorizacao_token_hash/);
  assert.match(rota, /não pode autorizar a própria elevação/);
});

test('reconciliação main: escopo plataforma, link do gestor e endpoints de apoio', () => {
  const rota = fs.readFileSync(path.join(__dirname, '..', 'routes', 'tickets.js'), 'utf8');
  // Notificação de ticket é plataforma (§23), senão some da caixa do super.
  assert.match(rota, /escopo: 'plataforma'/);
  // Link do e-mail usa FRONTEND_URL e rota real do painel com confirmação.
  assert.match(rota, /FRONTEND_URL/);
  assert.doesNotMatch(rota, /PAINEL_URL/);
  assert.match(rota, /\?autorizar=1&token=/);
  // Gestores/responsáveis/anexo assinado sem depender de tela administrativa.
  assert.match(rota, /router\.get\('\/gestores'/);
  assert.match(rota, /router\.get\('\/fila\/responsaveis'/);
  assert.match(rota, /createSignedUrl/);
  // Cliente comum não lista/vê chamado de colega; gestor da empresa vê.
  assert.match(rota, /perm\.gestorEmpresa/);
  assert.equal(validarAbertura({
    tipo: 'problema', categoria: 'frete', assunto: 'Erro', urgencia: 'urgentissima',
    descricao: 'O app trava ao finalizar o frete',
  }).ok, false);
  const sidebar = fs.readFileSync(
    path.join(__dirname, '..', '..', 'painel_web', 'src', 'components', 'Sidebar.tsx'), 'utf8');
  assert.equal((sidebar.match(/label: 'Fila de tickets'/g) || []).length, 2); // Suporte (analista) + super
  assert.match(sidebar, /label: 'Meus chamados'/);
  assert.match(sidebar, /label: 'Abrir chamado'/);
});
