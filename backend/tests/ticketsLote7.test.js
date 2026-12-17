'use strict';
// Lote 7: tickets/SLA — domínio, analista sem poderes de dono, migration.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  severidadeDe, calcularPrazos, relogioSla, validarAnexo, validarAbertura,
  contemSegredo, transicaoValida, gerarTokenAutorizacao, hashToken, linksContato,
  estadoEncerramento, validarFeedback, validarConfigEncerramento, rankingAnalistas, planoResolver,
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

test('hierarquia suporte TI: júnior própria fila, pleno novos, sênior equipe', () => {
  const junior = registry.templateBaselineMap('analista_junior_suporte_ti');
  assert.equal(junior['tickets.view_all'], true);
  for (const k of ['tickets.view_new', 'tickets.view_team', 'tickets.assign', 'support.ranking.view', 'support.feedback.validate', 'support.team.manage', 'users.manage', 'users.view']) {
    assert.equal(junior[k], undefined, `junior ${k}`);
  }
  const pleno = registry.templateBaselineMap('analista_pleno_suporte_ti');
  for (const k of ['tickets.view_new', 'tickets.assign', 'support.ranking.view']) assert.equal(pleno[k], true, k);
  for (const k of ['tickets.view_team', 'support.feedback.validate', 'support.team.manage', 'users.manage']) assert.equal(pleno[k], undefined, k);
  const senior = registry.templateBaselineMap('analista_senior_gerente_suporte_ti');
  for (const k of ['tickets.view_new', 'tickets.view_team', 'tickets.assign', 'support.ranking.view', 'support.feedback.validate', 'support.team.manage']) assert.equal(senior[k], true, k);
  for (const k of ['users.manage', 'permissions.manage', 'fleet.delete', 'finance.saas.view', 'company.settings.manage']) assert.equal(senior[k], undefined, k);
  assert.equal(registry.UI_ENABLED_TEMPLATE_KEYS.includes('analista_suporte'), false);
  const mig = fs.readFileSync(path.join(__dirname, '..', 'migrations', '120_hierarquia_suporte_ti.sql'), 'utf8');
  assert.match(mig, /analista_pleno_suporte_ti/);
  assert.match(mig, /legado\.stable_key = 'analista_suporte'/);
  assert.doesNotMatch(mig, /DROP TABLE|DELETE FROM/i);
  const rota = fs.readFileSync(path.join(__dirname, '..', 'routes', 'tickets.js'), 'utf8');
  assert.match(rota, /viewNew/); assert.match(rota, /viewTeam/);
  assert.match(rota, /Informe o motivo da transferência/);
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
    ['conversations.campaigns.manage', 'conversations.support', 'support.feedback.validate', 'support.impersonate_audited', 'support.ranking.view', 'support.team.manage', 'tickets.assign', 'tickets.pause_sla', 'tickets.view_all', 'tickets.view_new', 'tickets.view_team']);
  const rota = fs.readFileSync(path.join(__dirname, '..', 'routes', 'tickets.js'), 'utf8');
  // Solicitante nunca copiado no e-mail com links; recebe cópia sem links.
  assert.doesNotMatch(rota, /copia: copiaGestor/);
  assert.match(rota, /autorizacao_gestor_copia/);
  assert.match(rota, /notificarFila\(ticket, req\.user\.uid\)/);
  assert.match(rota, /autorizacao_status === 'pendente' \? 'aguardando_gestor'/);
  const ctrl = fs.readFileSync(path.join(__dirname, '..', 'controllers', 'permissionsController.js'), 'utf8');
  assert.match(ctrl, /PLATFORM_ONLY_KEYS\.includes\(permission_key\)/);
  assert.match(ctrl, /SUPPORT_TEMPLATE_KEYS/);
  const atrib = fs.readFileSync(path.join(__dirname, '..', 'services', 'permissions', 'assignableTemplates.js'), 'utf8');
  assert.match(atrib, /PLATFORM_ONLY_KEYS\.some/);
});

test('encerramento: prazos de reabrir/avaliar configuráveis', () => {
  const ticket = { status: 'resolvido', resolvido_em: '2026-12-10T12:00:00Z' };
  const dentro = estadoEncerramento(ticket, {}, new Date('2026-12-16T12:00:00Z'));
  assert.equal(dentro.pode_reabrir, true);
  assert.equal(dentro.pode_avaliar, true);
  assert.equal(dentro.reabertura_destino, 'mesmo_analista');
  const fora = estadoEncerramento(ticket, { reabertura_prazo_dias: 3, avaliacao_prazo_dias: 5, reabertura_destino: 'fila' }, new Date('2026-12-16T12:00:00Z'));
  assert.equal(fora.pode_reabrir, false);
  assert.equal(fora.pode_avaliar, false);
  assert.equal(fora.reabertura_destino, 'fila');
  assert.equal(validarConfigEncerramento({ reabertura_prazo_dias: 7, avaliacao_prazo_dias: 30, reabertura_destino: 'fila' }).ok, true);
  assert.equal(validarConfigEncerramento({ reabertura_prazo_dias: -1, avaliacao_prazo_dias: 30, reabertura_destino: 'x' }).ok, false);
});

test('satisfação validada e ranking só com aprovado, sem comentário', () => {
  assert.equal(validarFeedback({ nota_analista: 5, nota_sistema: 4, resolveu: true, comentario: 'ótimo' }).ok, true);
  assert.equal(validarFeedback({ nota_analista: 6, nota_sistema: 4, resolveu: true }).ok, false);
  assert.equal(validarFeedback({ nota_analista: 5, nota_sistema: 4 }).ok, false);
  const ranking = rankingAnalistas({
    feedbacks: [
      { analista_id: 'a1', nota_analista: 5, nota_sistema: 4, resolveu: true, status: 'aprovado', comentario: 'sensível' },
      { analista_id: 'a1', nota_analista: 1, nota_sistema: 1, resolveu: false, status: 'pendente', comentario: 'não conta' },
      { analista_id: 'a2', nota_analista: 3, nota_sistema: 3, resolveu: true, status: 'aprovado' },
    ],
    tickets: [
      { responsavel_id: 'a1', status: 'resolvido', ultima_resolucao_em: '2026-12-15T10:00:00Z', resolucao_ate: '2026-12-15T12:00:00Z', reaberturas_qtd: 1 },
      { responsavel_id: 'a2', status: 'resolvido', ultima_resolucao_em: '2026-12-15T13:00:00Z', resolucao_ate: '2026-12-15T12:00:00Z', reaberturas_qtd: 0 },
    ],
    nomes: new Map([['a1', 'Ana'], ['a2', 'Bruno']]),
  });
  assert.equal(ranking[0].nome, 'Ana');
  assert.equal(ranking[0].media_analista, 5);
  assert.equal(ranking[0].avaliacoes, 1);
  assert.equal(ranking[0].sla_pct, 100);
  assert.equal(JSON.stringify(ranking).includes('sensível'), false);
});

test('migration 118 e rotas de satisfação/reabertura com gates', () => {
  const sql = fs.readFileSync(path.join(__dirname, '../migrations/118_tickets_satisfacao_reabertura.sql'), 'utf8');
  assert.match(sql, /support_ticket_feedback/);
  assert.match(sql, /UNIQUE \(ticket_id, resolucao_em\)/);
  assert.match(sql, /ENABLE ROW LEVEL SECURITY/);
  const rotas = fs.readFileSync(path.join(__dirname, '../routes/tickets.js'), 'utf8');
  assert.match(rotas, /router\.post\('\/:id\/feedback'/);
  assert.match(rotas, /Só quem abriu o chamado avalia/);
  assert.match(rotas, /router\.get\('\/feedback\/fila', verifyToken, verificarEmpresa/);
  assert.match(rotas, /validarFeedback/);
  assert.match(rotas, /router\.get\('\/ranking\/analistas'/);
  assert.match(rotas, /Prazo de reabertura encerrado/);
  assert.match(rotas, /Informe o motivo da reabertura/);
});

test('resolver sem assumir: plano avisa e assumir_e_resolver preserva a trava', () => {
  const novo = { status: 'novo', responsavel_id: null };
  assert.equal(planoResolver(novo, { uid: 'u1' }).precisa_assumir, true);
  assert.equal(planoResolver(novo, { uid: 'u1' }).pode_assumir_e_resolver, true);
  assert.equal(planoResolver(novo, { uid: 'u1' }).pode_resolver_direto, false);
  const meu = { status: 'em_atendimento', responsavel_id: 'u1' };
  assert.equal(planoResolver(meu, { uid: 'u1' }).pode_resolver_direto, true);
  const outro = { status: 'em_atendimento', responsavel_id: 'u2' };
  assert.equal(planoResolver(outro, { uid: 'u1' }).bloqueado_outro_analista, true);
  assert.equal(planoResolver(outro, { uid: 'u1', superAdmin: true }).exige_motivo_assumir, true);
  const gestor = { status: 'aguardando_gestor', responsavel_id: null, autorizacao_status: 'pendente' };
  assert.equal(planoResolver(gestor, { uid: 'u1', superAdmin: true }).pode_assumir_e_resolver, false);
  const rota = fs.readFileSync(path.join(__dirname, '..', 'routes', 'tickets.js'), 'utf8');
  assert.match(rota, /assumir_e_resolver/);
  assert.match(rota, /precisa_assumir/);
  assert.match(rota, /Assumir e resolver/);
});

test('abertura sem cadeia sequencial: leituras e efeitos em paralelo, sem fire-and-forget', () => {
  const rota = fs.readFileSync(path.join(__dirname, '..', 'routes', 'tickets.js'), 'utf8');
  // Pré-insert: gestor/solicitante/SLA/empresa numa onda só.
  assert.match(rota, /const \[gestorR, solicitanteR, definicoes, empresaR\] = await Promise\.all\(\[/);
  // Pós-criação: evento + fila + e-mails sobrepostos e aguardados
  // (allSettled), nunca soltos sem await nem em série um atrás do outro.
  assert.match(rota, /const resultadosEfeitos = await Promise\.allSettled\(efeitos\)/);
  assert.doesNotMatch(rota, /await registrarEvento\(ticket, 'criado'[\s\S]{0,200}await notificarFila/);
  assert.doesNotMatch(rota, /await notificarFila\(ticket, req\.user\.uid\);\s*\n\s*req\.auditContext/);
  // Fan-outs por destinatário/arquivo em paralelo.
  assert.match(rota, /await Promise\.all\(ids\.map\(\(id\) => criarParaUsuario/);
  assert.match(rota, /await Promise\.all\(destinos\.map\(async \(destino\)/);
  assert.match(rota, /const resultados = await Promise\.all\(\(arquivos \|\| \[\]\)\.map\(async \(arquivo, indice\)/);
  // Auditoria/notificação/e-mail continuam existindo no caminho.
  assert.match(rota, /registrarEvento\(ticket, 'criado'/);
  assert.match(rota, /notificarFila\(ticket, req\.user\.uid\)/);
  assert.match(rota, /emailTemplatePartes\(ticket, 'criado', 'criado'/);
  assert.match(rota, /autorizacao_gestor_copia/);
});
