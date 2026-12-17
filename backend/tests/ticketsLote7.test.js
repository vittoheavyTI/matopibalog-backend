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
  assert.equal(links.whatsapp_disponivel, true);
  assert.equal(links.whatsapp_motivo, null);
  assert.equal(linksContato({}).whatsapp, null);
  assert.equal(linksContato({}).whatsapp_disponivel, false);
  assert.equal(linksContato({}).whatsapp_motivo, 'sem_telefone');
  assert.equal(linksContato({ telefone: '123' }).whatsapp_motivo, 'telefone_invalido');
  assert.equal(linksContato({ telefone: '(77) 89999-0000' }).whatsapp_disponivel, false);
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
  assert.match(rota, /linkDecisao\('autorizada'\)/);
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
  assert.match(sidebar, /label: 'Suporte Técnico'/);
  assert.doesNotMatch(sidebar, /label: 'Meus chamados'/);
  assert.match(sidebar, /label: 'Abrir chamado'/); // analista
});

test('evolução aprovada: setores, etapas, pausa, agendamento e e-mail', () => {
  const {
    setorDe, etapaDe, validarPausa, validarAgendamento, validarEmailTicket, SETORES,
  } = require('../services/ticketService');
  assert.equal(setorDe({ categoria: 'pagamento' }), 'Financeiro');
  assert.equal(setorDe({ categoria: 'acesso' }), 'Acesso/Permissões');
  assert.equal(setorDe({ categoria: 'documento' }), 'Fiscal');
  assert.equal(setorDe({ parte_sistema: 'App do motorista', categoria: 'frete' }), 'App do Motorista');
  assert.equal(setorDe({ contexto: { setor: 'Fiscal' }, categoria: 'frete' }), 'Fiscal');
  assert.equal(SETORES.length, 5);
  assert.equal(etapaDe('novo'), 'novos');
  assert.equal(etapaDe('escalado'), 'atendimento');
  assert.equal(etapaDe('aguardando_gestor'), 'aguardando');
  assert.equal(etapaDe('fechado'), 'resolvidos');
  assert.equal(validarPausa({ motivo: 'Aguardando aprovação' }).ok, false);
  assert.equal(validarPausa({ motivo: 'Aguardando aprovação', aprovador: 'Gestor' }).ok, true);
  assert.equal(validarPausa({ motivo: 'inventado' }).ok, false);
  assert.equal(validarAgendamento({ tipo: 'Ligação', data: '2026-12-15', hora: '09:00' }).ok, true);
  assert.equal(validarAgendamento({ tipo: 'Ligação', data: '15/12/2026', hora: '09:00' }).ok, false);
  assert.equal(validarEmailTicket({ assunto: 'Oi', corpo: 'Texto' }).ok, true);
  assert.equal(validarEmailTicket({ assunto: '', corpo: 'Texto' }).ok, false);
  // SLA pausado também aguardando gestor (fluxo de permissão).
  const pausado = relogioSla({
    status: 'aguardando_gestor', pausado_em: '2026-12-14T10:00:00Z',
    criado_em: '2026-12-14T08:00:00Z', resolucao_ate: '2026-12-14T12:00:00Z',
  }, new Date('2026-12-20T12:00:00Z'));
  assert.equal(pausado.pausado, true);
  assert.equal(pausado.estourado, false);
});

test('evolução aprovada: rotas de e-mail/anexos/mover e link do gestor com token real', () => {
  const rota = fs.readFileSync(path.join(__dirname, '..', 'routes', 'tickets.js'), 'utf8');
  assert.match(rota, /router\.post\('\/:id\/email'/);
  assert.match(rota, /router\.post\('\/:id\/anexos'/);
  assert.match(rota, /acao === 'mover'/);
  assert.match(rota, /Explique na observação por que está movendo/);
  assert.match(rota, /acao === 'agendar'/);
  assert.match(rota, /acao === 'prioridade'/);
  assert.match(rota, /acao === 'setor'/);
  // Link do gestor monta a query com o token gerado (não placeholder).
  assert.match(rota, /qs\.set\('token', token\.token\)/);
  assert.doesNotMatch(rota, /token=<redacted>/);
  // Analista não transfere para si ticket de outro; super assume qualquer um.
  assert.match(rota, /não pode ser assumido por si; transfira para outro analista/);
  assert.match(rota, /assumir-super/);
});

test('simulação suporte: token redigido, plataforma só super, aguardando gestor preservado', () => {
  const { redigirTokenAutorizacao } = require('../services/ticketService');
  const corpo = 'Autorizar: https://x/tickets/1?autorizar=1&decisao=autorizada&token=abc123def456 token: abc123def4567890';
  const redigido = redigirTokenAutorizacao(corpo);
  assert.doesNotMatch(redigido, /abc123/);
  assert.match(redigido, /\[redigido\]/);
  assert.deepEqual([...registry.PLATFORM_ONLY_KEYS].sort(),
    ['conversations.campaigns.manage', 'conversations.support', 'support.impersonate_audited', 'tickets.assign', 'tickets.pause_sla', 'tickets.view_all']);
  const rota = fs.readFileSync(path.join(__dirname, '..', 'routes', 'tickets.js'), 'utf8');
  // Solicitante nunca copiado no e-mail com links; recebe cópia sem links.
  assert.doesNotMatch(rota, /copia: copiaGestor/);
  assert.match(rota, /autorizacao_gestor_copia/);
  assert.match(rota, /notificarFila\(ticket, req\.user\.uid\)/);
  assert.match(rota, /autorizacao_status === 'pendente' \? 'aguardando_gestor'/);
  const ctrl = fs.readFileSync(path.join(__dirname, '..', 'controllers', 'permissionsController.js'), 'utf8');
  assert.match(ctrl, /PLATFORM_ONLY_KEYS\.includes\(permission_key\)/);
  assert.match(ctrl, /analista_suporte/);
  const atrib = fs.readFileSync(path.join(__dirname, '..', 'services', 'permissions', 'assignableTemplates.js'), 'utf8');
  assert.match(atrib, /PLATFORM_ONLY_KEYS\.some/);
});
