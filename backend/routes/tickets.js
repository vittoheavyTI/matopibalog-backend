'use strict';

// Lote 7 (2026-12-14) — Tickets/SLA: cliente abre/acompanha pela sidebar,
// analista trabalha a fila com contexto, super-admin define SLA e pode
// assumir qualquer ticket (motivo + registro + notificação às partes).
// Elevação de permissão exige autorização do gestor por e-mail; analista
// não aprova a própria elevação nem tem poderes de dono.
// Sem a migration 109, responde 503 honesto.

const crypto = require('crypto');
const express = require('express');
const router = express.Router();
const multer = require('multer');
const supabase = require('../config/supabase');
const { verifyToken, isSuperAdmin } = require('../middlewares/auth');
const { verificarEmpresa } = require('../middlewares/tenant');
const { ensureEffective } = require('../middlewares/requirePermission');
const { criarParaUsuario, criarParaEmpresa } = require('../services/notificacaoService');
const { enviarEmail } = require('../services/emailService');
const emailTemplates = require('../services/ticketEmailTemplates');
const {
  SLA_PADRAO, severidadeDe, calcularPrazos, relogioSla, validarAnexo,
  ANEXO_MAX_BYTES, ANEXO_MAX_ARQUIVOS, validarAbertura, transicaoValida,
  gerarTokenAutorizacao, hashToken, redigirTokenAutorizacao, linksContato, contemSegredo, planoResolver,
  SETORES, etapaDe, setorDe, validarPausa, validarAgendamento, validarEmailTicket,
  configEncerramento, validarConfigEncerramento, estadoEncerramento,
  validarFeedback, rankingAnalistas, baseEncerramento,
} = require('../services/ticketService');

const uploadAnexos = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: ANEXO_MAX_BYTES, files: ANEXO_MAX_ARQUIVOS },
});

// Erro de upload vira resposta pt-BR do chamado (limite real: 10 MB, máx. 5),
// não a mensagem genérica do handler global.
function receberAnexos(req, res, next) {
  uploadAnexos.array('anexos', ANEXO_MAX_ARQUIVOS)(req, res, (err) => {
    if (!err) return next();
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({ message: 'Arquivo muito grande: limite de 10 MB por arquivo.' });
    }
    if (err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE') {
      return res.status(422).json({ message: 'Máximo de 5 arquivos por chamado.' });
    }
    return res.status(400).json({ message: 'Não foi possível receber os anexos.' });
  });
}

function tabelaAusente(error) {
  if (!error) return false;
  if (error.code === 'PGRST205' || error.code === '42P01') return true;
  return /support_ticket|support_sla/i.test(error.message || '') && /does not exist|schema cache|relation/i.test(error.message || '');
}

async function permissoes(req) {
  if (req.user.is_super_admin === true) return {
    super: true, fila: true, viewNew: true, viewTeam: true, assign: true, pause: true,
    ranking: true, validarFeedback: true, gestorEmpresa: true,
  };
  try {
    const eff = await ensureEffective(req);
    const p = eff?.permissions || {};
    return {
      super: false,
      // view_all = trabalha na fila; o ESCOPO vem do nível:
      // Júnior só os dele, Pleno dele+novos, Sênior todos (view_team).
      fila: p['tickets.view_all'] === true,
      viewNew: p['tickets.view_new'] === true || p['tickets.view_team'] === true,
      viewTeam: p['tickets.view_team'] === true,
      assign: p['tickets.assign'] === true,
      pause: p['tickets.pause_sla'] === true,
      ranking: p['support.ranking.view'] === true,
      validarFeedback: p['support.feedback.validate'] === true,
      gestorEmpresa: p['company.settings.manage'] === true,
    };
  } catch {
    return { super: false, fila: false, viewNew: false, viewTeam: false, assign: false, pause: false, ranking: false, validarFeedback: false, gestorEmpresa: false };
  }
}

async function definicoesSla() {
  const { data, error } = await supabase.from('support_sla_definitions')
    .select('definicoes').eq('id', 1).maybeSingle();
  if (error || !data) return SLA_PADRAO;
  return { ...SLA_PADRAO, ...(data.definicoes || {}) };
}

async function feedbackDoTicket(ticket) {
  const base = baseEncerramento(ticket);
  if (!base) return null;
  const { data, error } = await supabase.from('support_ticket_feedback')
    .select('*').eq('ticket_id', ticket.id).eq('resolucao_em', base).maybeSingle();
  if (error) return null; // migration 118 pendente: detalhe segue sem feedback
  return data || null;
}
function feedbackPublico(feedback, perm, uid) {
  if (!feedback) return null;
  if (perm.super || feedback.solicitante_id === uid) return feedback;
  // Analista nunca vê comentário sensível; só nota aprovada do próprio ciclo.
  if (feedback.status !== 'aprovado') return { status: feedback.status };
  return {
    status: feedback.status, nota_analista: feedback.nota_analista,
    nota_sistema: feedback.nota_sistema, resolveu: feedback.resolveu,
    criado_em: feedback.criado_em,
  };
}

async function registrarEvento(ticket, tipo, autorId, detalhe = null) {
  await supabase.from('support_ticket_events').insert({
    ticket_id: ticket.id, empresa_id: ticket.empresa_id, tipo,
    autor_id: autorId || null, detalhe,
  }).then(() => {}, () => {});
}

// Registro de e-mail no chamado (auditoria). Com corpo/cópia (migration
// 110); sem ela, repete sem as colunas novas para não perder o registro.
async function registrarEmailLog(dadosBrutos) {
  // Token de autorização nunca entra no log (quem lê o chamado aprovaria a
  // própria elevação).
  const dados = { ...dadosBrutos, corpo: redigirTokenAutorizacao(dadosBrutos.corpo) };
  const { error } = await supabase.from('support_ticket_email_log').insert(dados);
  if (!error) return;
  const { corpo, copia, ...semNovas } = dados;
  await supabase.from('support_ticket_email_log').insert(semNovas).then(() => {}, () => {});
}

// E-mail às duas partes (solicitante + responsável/fila), com registro.
// Fail-closed via emailService; o log guarda enviado/motivo sem spam.
async function emailPartes(ticket, evento, assunto, texto, excluirUsuarioId = null) {
  const ids = [ticket.solicitante_id, ticket.responsavel_id].filter(Boolean);
  const { data: usuarios } = await supabase.from('usuarios')
    .select('id, email').in('id', ids.length ? ids : ['00000000-0000-0000-0000-000000000000']);
  const destinos = (usuarios || []).filter((u) => u.email && u.id !== excluirUsuarioId);
  // Destinos independentes em paralelo: envio + log de cada um não espera o
  // outro (latência POST /tickets 2026-12-16); log/auditoria preservados.
  await Promise.all(destinos.map(async (destino) => {
    const r = await enviarEmail({ para: destino.email, assunto, texto });
    await registrarEmailLog({
      ticket_id: ticket.id, para: destino.email, assunto, evento, corpo: texto,
      enviado: r.enviado === true, motivo: r.motivo || null,
    });
  }));
  return destinos.length;
}

// Templates de e-mail editáveis pelo super-admin (jsonb em
// support_sla_definitions.definicoes.email_templates, sem migration).
async function configEmailSalva() {
  const definicoes = await definicoesSla();
  return definicoes?.email_templates || null;
}
function valoresEmail(ticket, extras = {}) {
  return {
    numero: ticket.numero, titulo: ticket.assunto, severidade: ticket.severidade,
    status: ticket.status, ...extras,
  };
}
// E-mail automático por template: desativado não envia; inválido cai no
// padrão (ticketEmailTemplates). Evento do log segue o nome histórico.
async function emailTemplatePartes(ticket, chave, evento, valores, excluirUsuarioId = null) {
  const renderizado = emailTemplates.renderizarEmail(await configEmailSalva(), chave, valoresEmail(ticket, valores));
  if (!renderizado) return 0;
  return emailPartes(ticket, evento, renderizado.assunto, renderizado.corpo, excluirUsuarioId);
}

async function notificarPartes(ticket, { titulo, mensagem, excluirUsuarioId = null }) {
  const dados = {
    tipo: 'ticket_atualizado', titulo, mensagem,
    entidade_tipo: 'ticket', entidade_id: ticket.id,
    severity: ticket.severidade, alert_key: `ticket:${ticket.id}`,
    // Suporte é da plataforma (§23): sem escopo plataforma, a caixa padrão
    // do super-admin esconderia o aviso; cliente segue vendo no escopo dele.
    metadata: { link: `/tickets/${ticket.id}`, modulo: 'tickets', escopo: 'plataforma', severidade: ticket.severidade },
    dedupe_key: `ticket:${ticket.id}:${titulo}:${Date.now()}`,
  };
  const ids = [...new Set([ticket.solicitante_id, ticket.responsavel_id].filter(Boolean))]
    .filter((id) => id !== excluirUsuarioId);
  await Promise.all(ids.map((id) =>
    criarParaUsuario(id, { ...dados, empresa_id: ticket.empresa_id }).catch(() => {})));
}

// Quem trabalha a fila: super-admins + analista (template/override view_all).
async function idsFila() {
  const [{ data: templates }, { data: overrides }] = await Promise.all([
    supabase.from('permission_templates').select('id')
      .in('stable_key', ['analista_suporte', 'analista_junior_suporte_ti', 'analista_pleno_suporte_ti', 'analista_senior_gerente_suporte_ti']),
    supabase.from('user_permission_overrides').select('usuario_id')
      .eq('permission_key', 'tickets.view_all').eq('effect', 'allow'),
  ]);
  const templateIds = (templates || []).map((t) => t.id);
  const overrideIds = (overrides || []).map((o) => o.usuario_id);
  const filtros = ['is_super_admin.eq.true'];
  if (templateIds.length) filtros.push(`permission_template_id.in.(${templateIds.join(',')})`);
  if (overrideIds.length) filtros.push(`id.in.(${overrideIds.join(',')})`);
  const { data } = await supabase.from('usuarios')
    .select('id').eq('status', 'ativo').or(filtros.join(','));
  return [...new Set((data || []).map((u) => u.id))];
}

async function notificarFila(ticket, excluirUsuarioId = null) {
  const ids = (await idsFila().catch(() => [])).filter((id) => id !== excluirUsuarioId);
  // Fan-out em paralelo: cada notificação é dedupe+insert; em série, o
  // POST /tickets pagava 2 round-trips por analista/super-admin da fila.
  await Promise.all(ids.map((id) => criarParaUsuario(id, {
    empresa_id: ticket.empresa_id, tipo: 'ticket_novo',
    titulo: `Novo chamado ML-${ticket.numero} na fila`,
    mensagem: `${ticket.assunto} (${ticket.severidade}) aguarda a fila de suporte.`,
    entidade_tipo: 'ticket', entidade_id: ticket.id, severity: ticket.severidade,
    metadata: { link: `/tickets/${ticket.id}`, modulo: 'tickets', escopo: 'plataforma', severidade: ticket.severidade },
    dedupe_key: `ticket-novo:${ticket.id}:${id}`,
  }).catch(() => {})));
  return ids.length;
}

function comRelogio(ticket) {
  const { autorizacao_token_hash, ...publico } = ticket || {};
  return {
    ...publico, codigo: `ML-${ticket.numero}`, sla: relogioSla(ticket),
    setor: setorDe(ticket), etapa: etapaDe(ticket.status),
  };
}

async function salvarAnexos(ticket, empresaId, autorId, arquivos) {
  // Arquivos independentes em paralelo (upload+registro de cada um);
  // ordem dos salvos e contagem de falhas preservadas.
  const resultados = await Promise.all((arquivos || []).map(async (arquivo, indice) => {
    const caminho = `${empresaId}/${ticket.id}/${Date.now()}-${indice}-${arquivo.originalname.replace(/[^\w.\- ]/g, '_')}`;
    const { error: upErr } = await supabase.storage.from('support-tickets')
      .upload(caminho, arquivo.buffer, { contentType: arquivo.mimetype });
    if (upErr) return null;
    const { data: reg, error: regErr } = await supabase.from('support_ticket_attachments').insert({
      ticket_id: ticket.id, empresa_id: empresaId, autor_id: autorId,
      nome: arquivo.originalname, mimetype: arquivo.mimetype,
      tamanho: arquivo.size, storage_path: caminho,
    }).select('id, nome, mimetype, tamanho, criado_em, autor_id').single();
    return regErr ? null : reg;
  }));
  const salvos = resultados.filter(Boolean);
  return { salvos, falhas: resultados.length - salvos.length };
}

function validarArquivos(arquivos) {
  for (const arquivo of arquivos || []) {
    const v = validarAnexo({ nome: arquivo.originalname, mimetype: arquivo.mimetype, tamanho: arquivo.size });
    if (!v.ok) return v.message;
  }
  return null;
}

async function carregarTicket(req, res, { somenteFila = false } = {}) {
  const perm = await permissoes(req);
  let query = supabase.from('support_tickets').select('*');
  const id = req.params.id;
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!/^\d+$/.test(String(id)) && !uuid.test(String(id))) {
    res.status(404).json({ message: 'Chamado não encontrado.' }); return null;
  }
  query = /^\d+$/.test(String(id)) ? query.eq('numero', Number(id)) : query.eq('id', id);
  const { data, error } = await query.maybeSingle();
  if (error) {
    if (tabelaAusente(error)) { res.status(503).json({ message: 'Tickets ainda não provisionados (migration 109 pendente).' }); return null; }
    throw error;
  }
  if (!data) { res.status(404).json({ message: 'Chamado não encontrado.' }); return null; }
  // Cliente: os próprios chamados; gestor/admin da empresa, os da empresa
  // (sempre empresa do token). Analista/super: fila completa.
  const clientePode = !perm.fila && !perm.super && data.empresa_id === req.empresa_id
    && (data.solicitante_id === req.user.uid || perm.gestorEmpresa);
  // Escopo por nível: Júnior só atribuídos a ele; Pleno dele + novos sem
  // responsável; Sênior todos. Ticket fora do escopo não vaza por API.
  const analistaPode = perm.fila && !perm.super
    && (perm.viewTeam || data.responsavel_id === req.user.uid
      || (!data.responsavel_id && perm.viewNew));
  if (!perm.super && !analistaPode && !clientePode) {
    res.status(403).json({ message: 'Chamado fora do seu escopo.' });
    return null;
  }
  if (somenteFila && !perm.super && !perm.fila) {
    res.status(403).json({ message: 'Ação da fila de suporte.' });
    return null;
  }
  return { ticket: data, perm };
}

// ── Abertura pelo cliente (sidebar, qualquer perfil) ───────────────────────
router.post('/', verifyToken, verificarEmpresa, receberAnexos, async (req, res) => {
  try {
    const body = req.body || {};
    const validacao = validarAbertura(body);
    if (!validacao.ok) return res.status(422).json({ message: validacao.erros[0], erros: validacao.erros });
    const arquivos = req.files || [];
    for (const arquivo of arquivos) {
      const v = validarAnexo({ nome: arquivo.originalname, mimetype: arquivo.mimetype, tamanho: arquivo.size });
      if (!v.ok) return res.status(422).json({ message: v.message });
    }
    const empresaId = req.user.is_super_admin === true && body.empresa_id ? body.empresa_id : req.empresa_id;
    if (!empresaId) return res.status(400).json({ message: 'Empresa não identificada.' });

    // Leituras independentes numa onda só (gestor, solicitante, SLA e
    // empresa/plano): em série eram 3–4 round-trips Railway↔Supabase antes
    // do insert (POST /tickets 3,4–3,7 s em 2026-12-16). Validações e
    // fallbacks idênticos; só a espera muda.
    const [gestorR, solicitanteR, definicoes, empresaR] = await Promise.all([
      body.tipo === 'acesso'
        ? supabase.from('usuarios')
          .select('id, nome, email, empresa_id').eq('id', body.gestor_id).maybeSingle()
        : Promise.resolve({ data: null }),
      supabase.from('usuarios')
        .select('id, nome, email').eq('id', req.user.uid).maybeSingle(),
      definicoesSla(),
      supabase.from('empresas')
        .select('id, nome, planos!empresas_plano_id_fkey(nome)').eq('id', empresaId).maybeSingle(),
    ]);
    let gestor = null;
    if (body.tipo === 'acesso') {
      const data = gestorR.data;
      if (!data || data.empresa_id !== empresaId) {
        return res.status(422).json({ message: 'Gestor autorizador precisa ser da mesma empresa.' });
      }
      if (data.id === req.user.uid) {
        return res.status(422).json({ message: 'Você não pode autorizar a própria elevação; escolha outro gestor.' });
      }
      gestor = data;
    }

    const solicitanteDb = solicitanteR.data;
    const solicitanteNome = solicitanteDb?.nome || req.user.nome || null;
    const solicitanteEmail = solicitanteDb?.email || req.user.email || null;
    const severidade = severidadeDe(body);
    const empresa = empresaR.data;
    const planoNome = Array.isArray(empresa?.planos) ? empresa.planos[0]?.nome : empresa?.planos?.nome;
    const prazos = calcularPrazos({ severidade, definicoes, planoNome });

    const token = body.tipo === 'acesso' ? gerarTokenAutorizacao() : null;
    const { data: ticket, error } = await supabase.from('support_tickets').insert({
      empresa_id: empresaId,
      solicitante_id: req.user.uid,
      tipo: body.tipo, categoria: body.categoria,
      parte_sistema: body.parte_sistema || null,
      assunto: String(body.assunto).trim(),
      descricao: String(body.descricao).trim(),
      urgencia: body.urgencia || 'normal',
      severidade,
      status: body.tipo === 'acesso' ? 'aguardando_gestor' : 'novo',
      // Aguardando o gestor: SLA pausado desde o nascimento (prévia aprovada).
      pausado_em: body.tipo === 'acesso' ? new Date().toISOString() : null,
      contexto: {
        tela: body.tela || null, empresa_nome: empresa?.nome || null,
        solicitante_nome: solicitanteNome, versao_painel: body.versao_painel || null,
        setor: setorDe({ categoria: body.categoria, parte_sistema: body.parte_sistema }),
        pausa: body.tipo === 'acesso'
          ? { motivo: 'Aguardando aprovação', aprovador: gestor ? gestor.nome : null, detalhe: body.justificativa || null }
          : null,
      },
      primeira_resposta_ate: prazos.primeira_resposta_ate,
      resolucao_ate: prazos.resolucao_ate,
      permissao_solicitada: body.permissao_solicitada || null,
      gestor_id: gestor ? gestor.id : null,
      justificativa: body.justificativa || null,
      autorizacao_status: body.tipo === 'acesso' ? 'pendente' : null,
      autorizacao_token_hash: token ? token.hash : null,
      autorizacao_expira_em: token ? new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString() : null,
    }).select('*').single();
    if (error) {
      if (tabelaAusente(error)) return res.status(503).json({ message: 'Tickets ainda não provisionados (migration 109 pendente).' });
      throw error;
    }

    const { falhas: anexosFalharam } = await salvarAnexos(ticket, empresaId, req.user.uid, arquivos);
    req.auditContext = { entityType: 'ticket', entityId: ticket.id, empresaId, action: 'create_or_action', after: { numero: ticket.numero, severidade, tipo: ticket.tipo } };

    // Efeitos pós-criação sobrepostos, nunca fire-and-forget: evento de
    // auditoria, notificação da fila e e-mails (com log) continuam
    // aguardados antes do 201 — só deixam de esperar um ao outro em série
    // (era a maior fatia dos 3,4–3,7 s). allSettled: falha de um efeito não
    // vira 500 com o ticket já criado (retry do cliente duplicaria o
    // chamado); a falha é logada com o ticket para reconciliação.
    const efeitos = [
      registrarEvento(ticket, 'criado', req.user.uid, { severidade }),
      notificarFila(ticket, req.user.uid),
      // Marco de abertura confirma ao solicitante (e-mail às duas partes).
      emailTemplatePartes(ticket, 'criado', 'criado',
        { primeira_resposta_min: prazos.primeira_resposta_min }),
    ];
    if (anexosFalharam > 0) {
      efeitos.push(registrarEvento(ticket, 'anexo_falhou', req.user.uid, { quantidade: anexosFalharam }));
    }
    if (gestor && token) {
      const base = process.env.FRONTEND_URL || 'https://matopibalog.com.br';
      const linkDecisao = (decisao) => {
        const qs = new URLSearchParams({ autorizar: '1', decisao });
        qs.set('token', token.token);
        return `${base}/tickets/${ticket.id}?${qs.toString()}`;
      };
      // Template editável, mas os links de decisão são variáveis
      // obrigatórias e o tipo não pode ser desativado (validação no
      // serviço); o token real só entra aqui, nunca na prévia/config.
      // NUNCA copiar o solicitante neste e-mail: os links decidem a elevação.
      efeitos.push((async () => {
        const renderizado = emailTemplates.renderizarEmail(
          await configEmailSalva(), 'autorizacao_gestor',
          valoresEmail(ticket, {
            solicitante: solicitanteNome || 'Um usuário',
            permissao: body.permissao_solicitada, justificativa: body.justificativa,
            link_autorizar: linkDecisao('autorizada'), link_recusar: linkDecisao('recusada'),
          }));
        if (!renderizado) return;
        const r = await enviarEmail({
          para: gestor.email, assunto: renderizado.assunto, texto: renderizado.corpo,
        });
        await registrarEmailLog({
          ticket_id: ticket.id, para: gestor.email, evento: 'autorizacao_gestor',
          assunto: renderizado.assunto, corpo: renderizado.corpo,
          copia: solicitanteEmail || null,
          enviado: r.enviado === true, motivo: r.motivo || null,
        });
      })());
      // Cópia ao solicitante SEM os links de decisão (contexto do banco:
      // JWT pode vir sem nome/e-mail).
      if (solicitanteEmail && solicitanteEmail !== gestor.email) {
        efeitos.push((async () => {
          const renderizado = emailTemplates.renderizarEmail(
            await configEmailSalva(), 'autorizacao_gestor_copia',
            valoresEmail(ticket, {
              solicitante: solicitanteNome || 'você',
              permissao: body.permissao_solicitada, justificativa: body.justificativa,
            }));
          if (!renderizado) return;
          const rc = await enviarEmail({
            para: solicitanteEmail, assunto: renderizado.assunto, texto: renderizado.corpo,
          });
          await registrarEmailLog({
            ticket_id: ticket.id, para: solicitanteEmail, evento: 'autorizacao_gestor_copia',
            assunto: renderizado.assunto, corpo: renderizado.corpo,
            copia: null, enviado: rc.enviado === true, motivo: rc.motivo || null,
          });
        })());
      }
      efeitos.push(criarParaUsuario(gestor.id, {
        empresa_id: empresaId, tipo: 'ticket_autorizacao',
        titulo: 'Autorização de acesso aguardando você',
        mensagem: `Chamado ML-${ticket.numero}: permissão "${body.permissao_solicitada}" aguarda sua decisão.`,
        entidade_tipo: 'ticket', entidade_id: ticket.id,
        metadata: { link: `/tickets/${ticket.id}`, modulo: 'tickets', escopo: 'plataforma' },
        dedupe_key: `ticket-autorizacao:${ticket.id}`,
      }));
    }
    const resultadosEfeitos = await Promise.allSettled(efeitos);
    for (const resultado of resultadosEfeitos) {
      if (resultado.status === 'rejected') {
        console.error('[tickets/criar] efeito pós-criação falhou', {
          ticket_id: ticket.id, numero: ticket.numero,
          erro: resultado.reason?.message || String(resultado.reason),
        });
      }
    }
    return res.status(201).json({ ...comRelogio(ticket), anexos_falharam: anexosFalharam });
  } catch (err) {
    console.error('[tickets/criar]', err.message || err);
    return res.status(500).json({ message: 'Erro ao abrir chamado.' });
  }
});

// ── Listas: meus chamados (cliente) × fila (analista/super) ────────────────
const listarTickets = async (req, res) => {
  try {
    const perm = await permissoes(req);
    const fila = String(req.query.fila || '') === '1' && (perm.super || perm.fila);
    let query = supabase.from('support_tickets').select('*')
      .order('criado_em', { ascending: false }).limit(300);
    if (!fila) {
      // Cliente acompanha os do próprio escopo: os seus; gestor/admin da
      // empresa vê os da empresa (company.settings.manage via fila=false).
      query = query.eq('empresa_id', req.empresa_id);
      const todosDaEmpresa = !req.meusChamados
        && String(req.query.todos_da_empresa || '') === '1' && perm.gestorEmpresa;
      if (!todosDaEmpresa) query = query.eq('solicitante_id', req.user.uid);
    } else if (!perm.super && !perm.viewTeam) {
      // Júnior: só os dele. Pleno: dele + novos sem responsável. Mesmo
      // pedindo outro responsável/empresa pela API.
      query = perm.viewNew
        ? query.or(`responsavel_id.is.null,responsavel_id.eq.${req.user.uid}`)
        : query.eq('responsavel_id', req.user.uid);
    } else if (req.query.empresa_id) {
      query = query.eq('empresa_id', req.query.empresa_id);
    }
    if (req.query.status) query = query.eq('status', req.query.status);
    if (req.query.severidade) query = query.eq('severidade', req.query.severidade);
    if (String(req.query.sem_responsavel || '') === '1') query = query.is('responsavel_id', null);
    if (String(req.query.meus || '') === '1') query = query.eq('responsavel_id', req.user.uid);
    const { data, error } = await query;
    if (error) {
      if (tabelaAusente(error)) return res.json({ disponivel: false, aviso: 'Tickets ainda não provisionados (migration 109 pendente).', tickets: [] });
      throw error;
    }
    let tickets = (data || []).map(comRelogio);
    // Nomes/contagens para os balões e a lista (uma ida por tabela).
    if (tickets.length) {
      const usuarioIds = [...new Set(tickets.flatMap((t) => [t.solicitante_id, t.responsavel_id]).filter(Boolean))];
      const ticketIds = tickets.map((t) => t.id);
      const [usuariosR, anexosR, mensagensR] = await Promise.all([
        supabase.from('usuarios').select('id, nome, email').in('id', usuarioIds),
        supabase.from('support_ticket_attachments').select('ticket_id').in('ticket_id', ticketIds),
        supabase.from('support_ticket_messages').select('ticket_id').in('ticket_id', ticketIds),
      ]);
      const nomes = new Map((usuariosR.data || []).map((u) => [u.id, u]));
      const contar = (rows) => (rows || []).reduce((m, r) => m.set(r.ticket_id, (m.get(r.ticket_id) || 0) + 1), new Map());
      const anexosQtd = contar(anexosR.data);
      const mensagensQtd = contar(mensagensR.data);
      tickets = tickets.map((t) => ({
        ...t,
        empresa_nome: t.contexto?.empresa_nome || null,
        solicitante_nome: nomes.get(t.solicitante_id)?.nome || t.contexto?.solicitante_nome || null,
        responsavel_nome: t.responsavel_id ? (nomes.get(t.responsavel_id)?.nome || null) : null,
        anexos_qtd: anexosQtd.get(t.id) || 0,
        mensagens_qtd: mensagensQtd.get(t.id) || 0,
      }));
    }
    if (String(req.query.vencendo || '') === '1') {
      tickets = tickets.filter((t) => t.sla && (t.sla.em_risco || t.sla.estourado));
    }
    tickets.sort((a, b) => {
      const peso = { S1: 0, S2: 1, S3: 2, S4: 3 };
      return (peso[a.severidade] - peso[b.severidade])
        || ((a.sla?.restante_min ?? 1e9) - (b.sla?.restante_min ?? 1e9));
    });
    const abertos = tickets.filter((t) => !['resolvido', 'fechado'].includes(t.status));
    return res.json({
      disponivel: true, fila, tickets,
      indicadores: {
        novos: tickets.filter((t) => t.etapa === 'novos').length,
        vencendo: abertos.filter((t) => t.sla && !t.sla.pausado && !t.sla.estourado
          && t.sla.restante_min !== null && t.sla.restante_min <= 120).length,
        vencidos: abertos.filter((t) => t.sla?.estourado).length,
        resolvidos: tickets.filter((t) => t.etapa === 'resolvidos').length,
        abertos: abertos.length,
        sem_responsavel: abertos.filter((t) => !t.responsavel_id).length,
        em_risco: abertos.filter((t) => t.sla?.em_risco).length,
        estourados: abertos.filter((t) => t.sla?.estourado).length,
        comigo: abertos.filter((t) => t.responsavel_id === req.user.uid).length,
      },
    });
  } catch (err) {
    console.error('[tickets/listar]', err.message || err);
    return res.status(500).json({ message: 'Erro ao listar chamados.' });
  }
};
router.get('/', verifyToken, verificarEmpresa, listarTickets);
// Alias explícito de Meus chamados (cliente): sem ele, /tickets/meus caía em
// GET /:id com id='meus' e o Postgres recusava o uuid (500).
router.get('/meus', verifyToken, verificarEmpresa, (req, res) => {
  req.query = { ...req.query, fila: '0', todos_da_empresa: '0' };
  req.meusChamados = true;
  return listarTickets(req, res);
});

// Gestores que podem autorizar elevação na empresa do token (qualquer perfil
// abre chamado de acesso; não depende de tela administrativa de usuários).
router.get('/gestores', verifyToken, verificarEmpresa, async (req, res) => {
  try {
    const { data, error } = await supabase.from('usuarios')
      .select('id, nome, email')
      .eq('empresa_id', req.empresa_id).eq('tipo', 'admin').eq('status', 'ativo')
      .neq('id', req.user.uid).order('nome');
    if (error) throw error;
    return res.json({ gestores: data || [] });
  } catch (err) {
    console.error('[tickets/gestores]', err.message || err);
    return res.status(500).json({ message: 'Erro ao listar gestores.' });
  }
});

// Quem pode receber transferência: analista (template/override) + super-admin.
router.get('/fila/responsaveis', verifyToken, verificarEmpresa, async (req, res) => {
  try {
    const perm = await permissoes(req);
    // Lista de responsáveis: quem atribui/transfere (Pleno/Sênior) ou super.
    // Júnior não transfere e não recebe a lista da equipe.
    if (!perm.super && !perm.assign) return res.status(403).json({ message: 'Ação da fila de suporte.' });
    const [{ data: templates }, { data: overrides }] = await Promise.all([
      supabase.from('permission_templates').select('id')
        .in('stable_key', ['analista_suporte', 'analista_junior_suporte_ti', 'analista_pleno_suporte_ti', 'analista_senior_gerente_suporte_ti']),
      supabase.from('user_permission_overrides').select('usuario_id')
        .eq('permission_key', 'tickets.view_all').eq('effect', 'allow'),
    ]);
    const templateIds = (templates || []).map((t) => t.id);
    const overrideIds = (overrides || []).map((o) => o.usuario_id);
    let query = supabase.from('usuarios')
      .select('id, nome, email, is_super_admin').eq('status', 'ativo').order('nome');
    const filtros = ['is_super_admin.eq.true'];
    if (templateIds.length) filtros.push(`permission_template_id.in.(${templateIds.join(',')})`);
    if (overrideIds.length) filtros.push(`id.in.(${overrideIds.join(',')})`);
    query = query.or(filtros.join(','));
    const { data, error } = await query;
    if (error) throw error;
    return res.json({ responsaveis: data || [] });
  } catch (err) {
    console.error('[tickets/responsaveis]', err.message || err);
    return res.status(500).json({ message: 'Erro ao listar responsáveis da fila.' });
  }
});

router.get('/:id', verifyToken, verificarEmpresa, async (req, res) => {
  try {
    const carregado = await carregarTicket(req, res);
    if (!carregado) return undefined;
    const { ticket, perm } = carregado;
    const [mensagensR, anexosR, eventosR, emailsR, solicitanteR, empresaR, responsavelR] = await Promise.all([
      supabase.from('support_ticket_messages').select('*').eq('ticket_id', ticket.id).order('criado_em'),
      supabase.from('support_ticket_attachments').select('id, nome, mimetype, tamanho, criado_em, autor_id').eq('ticket_id', ticket.id),
      supabase.from('support_ticket_events').select('*').eq('ticket_id', ticket.id).order('criado_em'),
      supabase.from('support_ticket_email_log').select('*').eq('ticket_id', ticket.id).order('criado_em'),
      (async () => { const q = (cols) => supabase.from('usuarios').select(cols).eq('id', ticket.solicitante_id).maybeSingle(); const r = await q('id, nome, email, telefone, celular, tipo, empresa_id, canal_preferido, whatsapp_confirmado, teams_upn'); return r.error ? q('id, nome, email, telefone, tipo, empresa_id, canal_preferido, whatsapp_confirmado, teams_upn') : r; })(),
      supabase.from('empresas').select('id, nome, tipo, planos!empresas_plano_id_fkey(nome)').eq('id', ticket.empresa_id).maybeSingle(),
      ticket.responsavel_id
        ? supabase.from('usuarios').select('id, nome, email').eq('id', ticket.responsavel_id).maybeSingle()
        : Promise.resolve({ data: null }),
    ]);
    const [definicoes, feedback] = await Promise.all([definicoesSla(), feedbackDoTicket(ticket)]);
    const mensagens = (mensagensR.data || []).filter(
      (m) => perm.super || perm.fila || m.visibilidade !== 'interna',
    );
    const solicitante = solicitanteR.data || null;
    // Nome de quem fez cada evento/mensagem: cliente vê quem assumiu
    // (confiabilidade), sem expor e-mail do analista.
    const autorIds = [...new Set([
      ...(eventosR.data || []).map((e) => e.autor_id),
      ...(mensagensR.data || []).map((m) => m.autor_id),
    ].filter(Boolean))];
    const nomesAutores = new Map();
    if (autorIds.length) {
      const { data: autores } = await supabase.from('usuarios')
        .select('id, nome').in('id', autorIds);
      (autores || []).forEach((u) => nomesAutores.set(u.id, u.nome));
    }
    const comAutor = (item) => ({ ...item, autor_nome: nomesAutores.get(item.autor_id) || null });
    return res.json({
      ...comRelogio(ticket),
      mensagens: mensagens.map(comAutor),
      anexos: anexosR.data || [],
      // Cliente nao ve nem o rastro de nota interna na timeline.
      eventos: (eventosR.data || []).filter(
        (e) => perm.super || perm.fila || e.tipo !== 'nota_interna',
      ).map(comAutor),
      emails: (emailsR.data || []).map((e) => ({ ...e, corpo: redigirTokenAutorizacao(e.corpo) })),
      solicitante: (perm.super || perm.fila) ? solicitante : { id: solicitante?.id, nome: solicitante?.nome },
      empresa: empresaR.data || null,
      responsavel: responsavelR.data
        ? ((perm.super || perm.fila) ? responsavelR.data : { id: responsavelR.data.id, nome: responsavelR.data.nome })
        : null,
      contato: (perm.super || perm.fila) && solicitante
        ? linksContato({ telefone: solicitante.telefone, celular: solicitante.celular, email: solicitante.email, teamsUpn: solicitante.teams_upn, canalPreferido: solicitante.canal_preferido, assunto: `ML-${ticket.numero}` })
        : { whatsapp: null, whatsapp_disponivel: false, whatsapp_motivo: 'sem_telefone', teams: null },
      permissoes: perm,
      encerramento: estadoEncerramento(ticket, definicoes),
      feedback: feedbackPublico(feedback, perm, req.user.uid),
    });
  } catch (err) {
    console.error('[tickets/detalhe]', err.message || err);
    return res.status(500).json({ message: 'Erro ao carregar chamado.' });
  }
});

// Mensagem cliente × nota interna (interna só fila/super; cliente nunca vê)
router.post('/:id/mensagens', verifyToken, verificarEmpresa, async (req, res) => {
  try {
    const carregado = await carregarTicket(req, res);
    if (!carregado) return undefined;
    const { ticket, perm } = carregado;
    const corpo = String(req.body?.corpo || '').trim();
    if (!corpo) return res.status(422).json({ message: 'Escreva a mensagem.' });
    if (contemSegredo(corpo)) return res.status(422).json({ message: 'Não envie senha, chave ou código de acesso no chamado.' });
    const interna = req.body?.visibilidade === 'interna';
    if (interna && !perm.super && !perm.fila) return res.status(403).json({ message: 'Nota interna é da equipe de suporte.' });
    const { data, error } = await supabase.from('support_ticket_messages').insert({
      ticket_id: ticket.id, autor_id: req.user.uid,
      visibilidade: interna ? 'interna' : 'cliente', corpo,
    }).select('*').single();
    if (error) throw error;
    const patch = { atualizado_em: new Date().toISOString() };
    if ((perm.super || perm.fila) && !ticket.primeira_resposta_em && !interna) {
      patch.primeira_resposta_em = patch.atualizado_em;
    }
    await supabase.from('support_tickets').update(patch).eq('id', ticket.id);
    await registrarEvento(ticket, interna ? 'nota_interna' : 'mensagem', req.user.uid);
    if (!interna) {
      await notificarPartes(ticket, {
        titulo: `Chamado ML-${ticket.numero} atualizado`,
        mensagem: 'Nova mensagem no chamado. Abra para acompanhar.',
        excluirUsuarioId: req.user.uid,
      });
      await emailTemplatePartes(ticket, 'mensagem', 'mensagem', {}, req.user.uid);
    }
    return res.status(201).json(data);
  } catch (err) {
    console.error('[tickets/mensagem]', err.message || err);
    return res.status(500).json({ message: 'Erro ao enviar mensagem.' });
  }
});

// Ações da fila: assumir/transferir/escalar/pausar/resolver/reabrir
router.post('/:id/acoes', verifyToken, verificarEmpresa, async (req, res) => {
  try {
    const acao = String(req.body?.acao || '');
    const carregado = await carregarTicket(req, res, { somenteFila: acao !== 'reabrir' });
    if (!carregado) return undefined;
    const { ticket, perm } = carregado;
    const motivo = String(req.body?.motivo || '').trim();
    const agora = new Date().toISOString();
    const patch = { atualizado_em: agora };
    let evento = acao;

    if (acao === 'assumir') {
      // Analista não assume por cima de outro; super-admin assume qualquer
      // um (ação própria abaixo, com motivo obrigatório).
      if (ticket.responsavel_id && ticket.responsavel_id !== req.user.uid && !perm.super) {
        return res.status(409).json({ message: 'Chamado já está com outro analista. Escale em vez de assumir por cima.' });
      }
      if (['resolvido', 'fechado'].includes(ticket.status)) {
        return res.status(409).json({ message: 'Chamado encerrado: reabra antes de assumir.' });
      }
      patch.responsavel_id = req.user.uid;
      // Aguardando gestor: assumir só troca o dono; estado e SLA pausado
      // ficam até a decisão pelo link.
      patch.status = ticket.autorizacao_status === 'pendente' ? 'aguardando_gestor' : 'em_atendimento';
      if (!ticket.primeira_resposta_em && ticket.autorizacao_status !== 'pendente') patch.primeira_resposta_em = agora;
    } else if (acao === 'transferir') {
      if (!perm.assign && !perm.super) return res.status(403).json({ message: 'Sem permissão para transferir tickets.' });
      if (!req.body?.responsavel_id) return res.status(422).json({ message: 'Informe o novo responsável.' });
      if (motivo.length < 5) return res.status(422).json({ message: 'Informe o motivo da transferência.' });
      if (contemSegredo(motivo)) return res.status(422).json({ message: 'Não envie senha, chave ou código de acesso no chamado.' });
      if (['resolvido', 'fechado'].includes(ticket.status)) {
        return res.status(409).json({ message: 'Chamado encerrado não transfere: reabra antes.' });
      }
      if (!perm.super && ticket.responsavel_id && ticket.responsavel_id !== req.user.uid
        && req.body.responsavel_id === req.user.uid) {
        return res.status(409).json({ message: 'Ticket de outro analista não pode ser assumido por si; transfira para outro analista.' });
      }
      const { data: novoResp } = await supabase.from('usuarios')
        .select('id').eq('id', req.body.responsavel_id).eq('status', 'ativo').maybeSingle();
      if (!novoResp) return res.status(422).json({ message: 'Novo responsável não encontrado ou inativo.' });
      const equipe = await idsFila().catch(() => []);
      if (!equipe.includes(req.body.responsavel_id)) {
        return res.status(422).json({ message: 'Novo responsável não é da equipe de suporte.' });
      }
      patch.responsavel_id = req.body.responsavel_id;
      patch.status = ticket.autorizacao_status === 'pendente' ? 'aguardando_gestor' : 'em_atendimento';
    } else if (acao === 'escalar') {
      if (ticket.autorizacao_status === 'pendente') {
        return res.status(409).json({ message: 'Aguardando a decisão do gestor: estado e SLA pausado preservados.' });
      }
      if (!transicaoValida(ticket.status, 'escalado')) return res.status(409).json({ message: 'Não dá para escalar neste status.' });
      patch.status = 'escalado';
      patch.urgencia = 'alta';
      patch.contexto = { ...(ticket.contexto || {}), escalado: true };
    } else if (acao === 'pausar') {
      if (!perm.pause && !perm.super) return res.status(403).json({ message: 'Sem permissão para pausar SLA.' });
      const pausa = req.body?.pausa || { motivo: 'Aguardando cliente', detalhe: motivo || null };
      const v = validarPausa(pausa);
      if (!v.ok) return res.status(422).json({ message: v.erros[0], erros: v.erros });
      const destino = pausa.motivo === 'Aguardando aprovação' ? 'aguardando_gestor' : 'aguardando_cliente';
      if (!transicaoValida(ticket.status, destino) && ticket.status !== destino
        && !['aguardando_cliente', 'aguardando_gestor'].includes(ticket.status)) {
        return res.status(409).json({ message: 'Não dá para pausar neste status.' });
      }
      patch.status = destino;
      patch.pausado_em = ticket.pausado_em || agora;
      patch.contexto = { ...(ticket.contexto || {}), pausa };
    } else if (acao === 'retomar' || acao === 'aprovacao_pausa') {
      if (!['aguardando_cliente', 'aguardando_gestor'].includes(ticket.status)) {
        return res.status(409).json({ message: 'Só retoma chamado pausado.' });
      }
      if (ticket.autorizacao_status === 'pendente') {
        return res.status(409).json({ message: 'Aguardando a decisão do gestor pelo e-mail; a fila não registra por ele.' });
      }
      if (acao === 'aprovacao_pausa' && !['aprovado', 'reprovado'].includes(req.body?.decisao)) {
        return res.status(422).json({ message: 'Informe a decisão: aprovado ou reprovado.' });
      }
      const pausaMin = ticket.pausado_em ? Math.round((Date.now() - new Date(ticket.pausado_em).getTime()) / 60000) : 0;
      patch.status = 'em_atendimento';
      patch.pausado_em = null;
      patch.contexto = { ...(ticket.contexto || {}), pausa: null };
      patch.pausa_acumulada_min = (ticket.pausa_acumulada_min || 0) + Math.max(0, pausaMin);
      if (ticket.resolucao_ate) {
        patch.resolucao_ate = new Date(new Date(ticket.resolucao_ate).getTime() + Math.max(0, pausaMin) * 60000).toISOString();
      }
    } else if (acao === 'resolver' || acao === 'assumir_e_resolver') {
      if (ticket.autorizacao_status === 'pendente') {
        return res.status(409).json({ message: 'Aguardando a decisão do gestor: não resolve antes da decisão.', codigo: 'aguardando_gestor' });
      }
      const resolucao = String(req.body?.resolucao || '').trim();
      if (resolucao.length < 5) return res.status(422).json({ message: 'Registre a resolução antes de resolver.' });
      if (contemSegredo(resolucao)) return res.status(422).json({ message: 'Não envie senha, chave ou código de acesso no chamado.' });
      const plano = planoResolver(ticket, { uid: req.user.uid, superAdmin: perm.super || perm.viewTeam });
      if (plano.encerrado) return res.status(409).json({ message: 'Chamado já encerrado: reabra antes de resolver de novo.', codigo: 'ja_encerrado' });
      if (plano.bloqueado_outro_analista) {
        return res.status(409).json({
          message: 'Este chamado é de outro analista. Transfira ou escale em vez de resolver por cima.',
          codigo: 'outro_analista', precisa_assumir: true,
        });
      }
      if (acao === 'resolver' && plano.precisa_assumir) {
        return res.status(409).json({
          message: 'Assuma o chamado antes de resolver. Use “Assumir e resolver” para fazer os dois sem perder a resolução digitada.',
          codigo: 'precisa_assumir', precisa_assumir: true,
          pode_assumir_e_resolver: plano.pode_assumir_e_resolver,
        });
      }
      if (acao === 'assumir_e_resolver' && plano.precisa_assumir) {
        if (!plano.pode_assumir_e_resolver) {
          return res.status(409).json({ message: 'Não dá para assumir e resolver neste status.', codigo: 'nao_pode_assumir' });
        }
        const motivoAssumir = String(req.body?.motivo_assumir || motivo || '').trim();
        if (plano.exige_motivo_assumir && motivoAssumir.length < 5) {
          return res.status(422).json({
            message: 'Informe o motivo para assumir o chamado de outro analista e resolver.',
            codigo: 'motivo_assumir_obrigatorio',
          });
        }
        patch.responsavel_id = req.user.uid;
        if (!ticket.primeira_resposta_em) patch.primeira_resposta_em = agora;
        patch.contexto = {
          ...(ticket.contexto || {}),
          assumiu_e_resolveu: {
            em: agora, por: req.user.uid,
            responsavel_anterior: ticket.responsavel_id || null,
            motivo: plano.exige_motivo_assumir ? motivoAssumir : null,
          },
        };
        evento = 'resolver';
      } else if (!transicaoValida(ticket.status, 'resolvido')) {
        return res.status(409).json({ message: 'Não dá para resolver neste status.', codigo: 'status_invalido' });
      }
      patch.status = 'resolvido';
      patch.resolucao = resolucao;
      patch.resolvido_em = agora;
      patch.ultima_resolucao_em = agora;
    } else if (acao === 'reabrir') {
      if (!transicaoValida(ticket.status, 'reaberto')) return res.status(409).json({ message: 'Só chamado resolvido/fechado pode ser reaberto.' });
      if (motivo.length < 5) return res.status(422).json({ message: 'Informe o motivo da reabertura.' });
      if (contemSegredo(motivo)) return res.status(422).json({ message: 'Não envie senha, chave ou código de acesso no chamado.' });
      const definicoes = await definicoesSla();
      const estado = estadoEncerramento(ticket, definicoes);
      // Prazo vale para o usuário; fila/super-admin reabre fora do prazo
      // com motivo registrado (auditoria), sem apagar o histórico.
      if (!perm.super && !perm.fila && !estado.pode_reabrir) {
        return res.status(409).json({
          message: `Prazo de reabertura encerrado em ${estado.reabrir_ate ? new Date(estado.reabrir_ate).toLocaleDateString('pt-BR') : 'data não registrada'}. Abra um novo chamado citando ${'ML-' + ticket.numero}.`,
          reabrir_ate: estado.reabrir_ate,
        });
      }
      patch.ultima_resolucao_em = baseEncerramento(ticket);
      patch.reaberto_em = agora;
      patch.reaberturas_qtd = Number(ticket.reaberturas_qtd || 0) + 1;
      patch.resolvido_em = null;
      patch.fechado_em = null;
      if (estado.reabertura_destino === 'mesmo_analista' && ticket.responsavel_id) {
        patch.status = 'em_atendimento';
      } else {
        patch.status = 'reaberto';
        patch.responsavel_id = null;
      }
      patch.contexto = { ...(ticket.contexto || {}), ultima_reabertura: { motivo, em: agora, por: req.user.uid } };
    } else if (acao === 'prioridade') {
      if (!['baixa', 'normal', 'alta'].includes(req.body?.urgencia)) {
        return res.status(422).json({ message: 'Prioridade inválida.' });
      }
      patch.urgencia = req.body.urgencia;
    } else if (acao === 'setor') {
      if (!SETORES.includes(req.body?.setor)) return res.status(422).json({ message: 'Setor inválido.' });
      patch.contexto = { ...(ticket.contexto || {}), setor: req.body.setor };
    } else if (acao === 'agendar') {
      const agendamento = req.body?.agendamento || {};
      const v = validarAgendamento(agendamento);
      if (!v.ok) return res.status(422).json({ message: v.erros[0], erros: v.erros });
      patch.contexto = { ...(ticket.contexto || {}), agendamento };
    } else if (acao === 'cancelar_agendamento') {
      patch.contexto = { ...(ticket.contexto || {}), agendamento: null };
    } else if (acao === 'mover') {
      // Arrastar para outra seção: observação obrigatória explicando o porquê.
      const etapa = String(req.body?.etapa || '');
      const observacao = String(req.body?.observacao || '').trim();
      if (!observacao) return res.status(422).json({ message: 'Explique na observação por que está movendo o chamado.' });
      if (contemSegredo(observacao)) return res.status(422).json({ message: 'Não envie senha, chave ou código de acesso no chamado.' });
      if (ticket.autorizacao_status === 'pendente' && etapa !== 'aguardando') {
        return res.status(409).json({ message: 'Aguardando a decisão do gestor: o chamado só sai desta etapa quando ele decidir pelo e-mail.' });
      }
      if (etapa === 'novos') {
        if (['resolvido', 'fechado'].includes(ticket.status)) { patch.ultima_resolucao_em = baseEncerramento(ticket); patch.resolvido_em = null; patch.reaberto_em = agora; patch.reaberturas_qtd = Number(ticket.reaberturas_qtd || 0) + 1; }
        patch.status = ['resolvido', 'fechado'].includes(ticket.status) ? 'reaberto' : 'novo';
        patch.responsavel_id = null;
      } else if (etapa === 'atendimento') {
        if (ticket.responsavel_id && ticket.responsavel_id !== req.user.uid && !perm.super) {
          return res.status(409).json({ message: 'Ticket de outro analista não pode ser assumido por si; transfira para outro analista.' });
        }
        if (!ticket.responsavel_id) patch.responsavel_id = req.user.uid;
        patch.status = 'em_atendimento';
        if (!ticket.primeira_resposta_em) patch.primeira_resposta_em = agora;
      } else if (etapa === 'aguardando') {
        return res.status(422).json({ message: 'Para aguardando, use Pausar chamado e escolha o motivo.' });
      } else if (etapa === 'resolvidos') {
        if (!transicaoValida(ticket.status, 'resolvido')
          || planoResolver(ticket, { uid: req.user.uid, superAdmin: perm.super || perm.viewTeam }).precisa_assumir) {
          return res.status(409).json({
            message: 'Assuma o chamado antes de resolver. Abra o chamado e use “Assumir e resolver” sem perder a resolução.',
            codigo: 'precisa_assumir', precisa_assumir: true,
          });
        }
        patch.status = 'resolvido';
        patch.resolucao = observacao;
        patch.resolvido_em = agora;
        patch.ultima_resolucao_em = agora;
      } else {
        return res.status(422).json({ message: 'Etapa inválida.' });
      }
      patch.contexto = { ...(ticket.contexto || {}), ultima_observacao: observacao };
    } else {
      return res.status(422).json({ message: 'Ação inválida.' });
    }

    const { data, error } = await supabase.from('support_tickets')
      .update(patch).eq('id', ticket.id).select('*').single();
    if (error) throw error;
    await registrarEvento(ticket, evento, req.user.uid, {
      motivo: motivo || req.body?.observacao || req.body?.pausa?.detalhe || null,
      pausa: req.body?.pausa || null,
      agendamento: req.body?.agendamento || null,
      decisao: req.body?.decisao || null,
      setor: req.body?.setor || null,
      urgencia: req.body?.urgencia || null,
      responsavel_anterior: ticket.responsavel_id,
      responsavel_novo: patch.responsavel_id ?? ticket.responsavel_id,
      status_anterior: ticket.status, status_novo: patch.status || ticket.status,
    });
    req.auditContext = {
      entityType: 'ticket', entityId: ticket.id, empresaId: ticket.empresa_id,
      action: 'update', reason: motivo || null,
      before: { status: ticket.status, responsavel_id: ticket.responsavel_id },
      after: { status: data.status, responsavel_id: data.responsavel_id, acao },
    };
    await notificarPartes(data, {
      titulo: `Chamado ML-${ticket.numero}: ${acao}`,
      mensagem: `O chamado mudou para ${data.status}. Abra para acompanhar.`,
      excluirUsuarioId: req.user.uid,
    });
    await emailTemplatePartes(data, `acao_${acao}`, acao, {
      acao, motivo: motivo || req.body?.observacao || '',
      resolucao: data.resolucao || '',
    }, req.user.uid);
    if (acao === 'transferir' && ticket.responsavel_id && ticket.responsavel_id !== req.user.uid) {
      await notificarPartes({ ...data, solicitante_id: null, responsavel_id: ticket.responsavel_id }, {
        titulo: `Chamado ML-${ticket.numero} transferido`,
        mensagem: 'O chamado saiu da sua fila com motivo registrado na linha do tempo.',
        excluirUsuarioId: req.user.uid,
      });
    }
    return res.json(comRelogio(data));
  } catch (err) {
    console.error('[tickets/acoes]', err.message || err);
    return res.status(500).json({ message: 'Erro ao executar ação no chamado.' });
  }
});

// E-mail DENTRO do chamado (fila): De = analista logado, Para = solicitante,
// já configurados; analista edita texto/modelo, anexa e envia. O envio real
// segue o gate existente (fail-closed) e o resultado fica registrado.
router.post('/:id/email', verifyToken, verificarEmpresa, receberAnexos, async (req, res) => {
  try {
    const carregado = await carregarTicket(req, res, { somenteFila: true });
    if (!carregado) return undefined;
    const { ticket } = carregado;
    const assunto = String(req.body?.assunto || '').trim();
    const corpo = String(req.body?.corpo || '').trim();
    const v = validarEmailTicket({ assunto, corpo });
    if (!v.ok) return res.status(422).json({ message: v.erros[0], erros: v.erros });
    const arquivos = req.files || [];
    const erroArquivo = validarArquivos(arquivos);
    if (erroArquivo) return res.status(422).json({ message: erroArquivo });
    const { data: solicitante } = await supabase.from('usuarios')
      .select('id, nome, email').eq('id', ticket.solicitante_id).maybeSingle();
    if (!solicitante?.email) return res.status(422).json({ message: 'Solicitante sem e-mail cadastrado.' });
    const { data: analista } = await supabase.from('usuarios')
      .select('id, nome, email').eq('id', req.user.uid).maybeSingle();
    const { salvos, falhas } = await salvarAnexos(ticket, ticket.empresa_id, req.user.uid, arquivos);
    const r = await enviarEmail({
      para: solicitante.email,
      assunto,
      texto: corpo,
      responderPara: analista?.email || null,
      copia: analista?.email && analista.email !== solicitante.email ? [analista.email] : [],
      anexos: arquivos.map((a) => ({ filename: a.originalname, content: a.buffer.toString('base64') })),
    });
    await registrarEmailLog({
      ticket_id: ticket.id, para: solicitante.email, assunto, corpo,
      copia: analista?.email || null,
      evento: 'email_analista', enviado: r.enviado === true, motivo: r.motivo || null,
    });
    const nomesAnexos = salvos.map((a) => a.nome).join(', ');
    await supabase.from('support_ticket_messages').insert({
      ticket_id: ticket.id, autor_id: req.user.uid, visibilidade: 'cliente',
      corpo: `E-mail ${r.enviado ? 'enviado' : 'registrado (envio desligado no gate)'} para ${solicitante.email} — Assunto: ${assunto}`
        + (nomesAnexos ? `\nAnexos: ${nomesAnexos}` : '') + `\n\n${corpo}`,
    });
    const patch = { atualizado_em: new Date().toISOString() };
    if (!ticket.primeira_resposta_em) patch.primeira_resposta_em = patch.atualizado_em;
    await supabase.from('support_tickets').update(patch).eq('id', ticket.id);
    await registrarEvento(ticket, 'email_analista', req.user.uid, {
      assunto, enviado: r.enviado === true, motivo: r.motivo || null,
      anexos: salvos.map((a) => a.nome),
    });
    req.auditContext = {
      entityType: 'ticket', entityId: ticket.id, empresaId: ticket.empresa_id,
      action: 'update', after: { email_assunto: assunto, enviado: r.enviado === true },
    };
    await notificarPartes(ticket, {
      titulo: `Chamado ML-${ticket.numero} atualizado`,
      mensagem: 'A equipe de suporte respondeu no chamado. Abra para acompanhar.',
      excluirUsuarioId: req.user.uid,
    });
    return res.json({
      ok: true, enviado: r.enviado === true, motivo: r.motivo || null,
      anexos: salvos, anexos_falharam: falhas,
      de: { nome: analista?.nome || req.user.nome || null, email: analista?.email || null },
      para: { nome: solicitante.nome, email: solicitante.email },
    });
  } catch (err) {
    console.error('[tickets/email]', err.message || err);
    return res.status(500).json({ message: 'Erro ao enviar e-mail do chamado.' });
  }
});

// Adicionar imagens/documentos dentro do chamado aberto (cliente ou fila).
router.post('/:id/anexos', verifyToken, verificarEmpresa, receberAnexos, async (req, res) => {
  try {
    const carregado = await carregarTicket(req, res);
    if (!carregado) return undefined;
    const { ticket } = carregado;
    const arquivos = req.files || [];
    if (!arquivos.length) return res.status(422).json({ message: 'Selecione ao menos um arquivo.' });
    const erroArquivo = validarArquivos(arquivos);
    if (erroArquivo) return res.status(422).json({ message: erroArquivo });
    const { salvos, falhas } = await salvarAnexos(ticket, ticket.empresa_id, req.user.uid, arquivos);
    if (!salvos.length) return res.status(503).json({ message: 'Não foi possível guardar os anexos agora.' });
    await registrarEvento(ticket, 'anexo_adicionado', req.user.uid, { anexos: salvos.map((a) => a.nome) });
    await supabase.from('support_tickets')
      .update({ atualizado_em: new Date().toISOString() }).eq('id', ticket.id);
    return res.status(201).json({ anexos: salvos, anexos_falharam: falhas });
  } catch (err) {
    console.error('[tickets/anexos]', err.message || err);
    return res.status(500).json({ message: 'Erro ao adicionar anexos.' });
  }
});

// Super-admin assume qualquer ticket (motivo obrigatório, SLA preservado)
router.post('/:id/assumir-super', verifyToken, isSuperAdmin, async (req, res) => {
  try {
    const motivo = String(req.body?.motivo || '').trim();
    if (motivo.length < 5) return res.status(422).json({ message: 'Assumir como super-admin exige motivo.' });
    const { data: ticket, error } = await supabase.from('support_tickets')
      .select('*').eq('id', req.params.id).maybeSingle();
    if (error) {
      if (tabelaAusente(error)) return res.status(503).json({ message: 'Tickets ainda não provisionados (migration 109 pendente).' });
      throw error;
    }
    if (!ticket) return res.status(404).json({ message: 'Chamado não encontrado.' });
    const anterior = ticket.responsavel_id;
    const { data, error: updErr } = await supabase.from('support_tickets').update({
      responsavel_id: req.user.uid,
      status: ticket.autorizacao_status === 'pendente' ? 'aguardando_gestor' : 'em_atendimento',
      atualizado_em: new Date().toISOString(),
    }).eq('id', ticket.id).select('*').single();
    if (updErr) throw updErr;
    await registrarEvento(ticket, 'assumido_super_admin', req.user.uid, {
      motivo, responsavel_anterior: anterior,
    });
    req.auditContext = {
      entityType: 'ticket', entityId: ticket.id, empresaId: ticket.empresa_id,
      action: 'update', reason: motivo,
      before: { responsavel_id: anterior, status: ticket.status },
      after: { responsavel_id: req.user.uid, status: data.status },
    };
    // Notifica solicitante/empresa, analista anterior e fila (autor fora).
    await notificarPartes({ ...data, responsavel_id: anterior }, {
      titulo: `Chamado ML-${ticket.numero} assumido pela administração`,
      mensagem: 'A administração da plataforma assumiu o chamado para resolver. SLA e histórico preservados.',
      excluirUsuarioId: req.user.uid,
    });
    await criarParaEmpresa(ticket.empresa_id, {
      tipo: 'ticket_atualizado', titulo: `Chamado ML-${ticket.numero} assumido`,
      mensagem: 'A administração da plataforma assumiu um chamado da sua empresa.',
      entidade_tipo: 'ticket', entidade_id: ticket.id,
      metadata: { link: `/tickets/${ticket.id}`, modulo: 'tickets', escopo: 'plataforma' },
      dedupe_key: `ticket-super:${ticket.id}:${Date.now()}`,
    }, { permissao: 'company.settings.manage', excluir_usuario_id: req.user.uid }).catch(() => {});
    await emailTemplatePartes(data, 'assumido_super_admin', 'assumido_super_admin', {}, req.user.uid);
    return res.json(comRelogio(data));
  } catch (err) {
    console.error('[tickets/assumir-super]', err.message || err);
    return res.status(500).json({ message: 'Erro ao assumir chamado.' });
  }
});

// Autorização do gestor pelo link do e-mail (token hasheado, expira em 7d)
router.post('/:id/autorizar', async (req, res) => {
  try {
    const { token, decisao } = req.body || {};
    if (!['autorizada', 'recusada'].includes(decisao)) return res.status(422).json({ message: 'Decisão inválida.' });
    const { data: ticket, error } = await supabase.from('support_tickets')
      .select('*').eq('id', req.params.id).maybeSingle();
    if (error) {
      if (tabelaAusente(error)) return res.status(503).json({ message: 'Tickets ainda não provisionados (migration 109 pendente).' });
      throw error;
    }
    if (!ticket || ticket.autorizacao_status !== 'pendente') {
      return res.status(409).json({ message: 'Autorização já decidida ou inexistente.' });
    }
    const hashRecebido = Buffer.from(hashToken(token || ''));
    const hashGuardado = Buffer.from(String(ticket.autorizacao_token_hash || ''));
    if (!token || hashRecebido.length !== hashGuardado.length
      || !crypto.timingSafeEqual(hashRecebido, hashGuardado)) {
      return res.status(403).json({ message: 'Link de autorização inválido.' });
    }
    if (ticket.autorizacao_expira_em && new Date(ticket.autorizacao_expira_em) < new Date()) {
      return res.status(410).json({ message: 'Link de autorização expirado. Peça um novo pelo chamado.' });
    }
    const pausaMin = ticket.pausado_em
      ? Math.max(0, Math.round((Date.now() - new Date(ticket.pausado_em).getTime()) / 60000)) : 0;
    const { data, error: updErr } = await supabase.from('support_tickets').update({
      autorizacao_status: decisao,
      autorizacao_decidida_em: new Date().toISOString(),
      autorizacao_token_hash: null,
      status: decisao === 'autorizada' ? 'novo' : 'em_atendimento',
      pausado_em: null,
      pausa_acumulada_min: (ticket.pausa_acumulada_min || 0) + pausaMin,
      resolucao_ate: ticket.resolucao_ate
        ? new Date(new Date(ticket.resolucao_ate).getTime() + pausaMin * 60000).toISOString()
        : ticket.resolucao_ate,
      contexto: { ...(ticket.contexto || {}), pausa: null },
      atualizado_em: new Date().toISOString(),
    }).eq('id', ticket.id).eq('autorizacao_status', 'pendente').select('*').maybeSingle();
    if (updErr) throw updErr;
    if (!data) return res.status(409).json({ message: 'Autorização já decidida.' });
    await registrarEvento(ticket, `autorizacao_${decisao}`, ticket.gestor_id, {
      permissao_solicitada: ticket.permissao_solicitada,
    });
    await supabase.from('support_ticket_messages').insert({
      ticket_id: ticket.id, autor_id: ticket.gestor_id, visibilidade: 'sistema',
      corpo: decisao === 'autorizada'
        ? `Gestor autorizou a elevação "${ticket.permissao_solicitada}". A equipe de suporte aplica e confirma aqui.`
        : `Gestor recusou a elevação "${ticket.permissao_solicitada}". Nenhuma permissão foi alterada.`,
    });
    await notificarPartes(data, {
      titulo: `Chamado ML-${ticket.numero}: autorização ${decisao}`,
      mensagem: decisao === 'autorizada'
        ? 'O gestor autorizou a elevação. A equipe de suporte vai aplicar.'
        : 'O gestor recusou a elevação. Nenhuma permissão foi alterada.',
    });
    await emailTemplatePartes(data, `autorizacao_${decisao}`, `autorizacao_${decisao}`, { decisao });
    return res.json({ ok: true, autorizacao_status: decisao, numero: ticket.numero });
  } catch (err) {
    console.error('[tickets/autorizar]', err.message || err);
    return res.status(500).json({ message: 'Erro ao registrar autorização.' });
  }
});

// Download de anexo: bucket privado, URL assinada curta, escopo do chamado.
router.get('/:id/anexos/:anexoId/url', verifyToken, verificarEmpresa, async (req, res) => {
  try {
    const carregado = await carregarTicket(req, res);
    if (!carregado) return undefined;
    const { data: anexo } = await supabase.from('support_ticket_attachments')
      .select('id, nome, storage_path').eq('id', req.params.anexoId)
      .eq('ticket_id', carregado.ticket.id).maybeSingle();
    if (!anexo) return res.status(404).json({ message: 'Anexo não encontrado.' });
    const { data: assinada, error } = await supabase.storage
      .from('support-tickets').createSignedUrl(anexo.storage_path, 300);
    if (error || !assinada?.signedUrl) {
      return res.status(503).json({ message: 'Anexo indisponível no momento.' });
    }
    return res.json({ url: assinada.signedUrl, nome: anexo.nome });
  } catch (err) {
    console.error('[tickets/anexo]', err.message || err);
    return res.status(500).json({ message: 'Erro ao abrir anexo.' });
  }
});

// Configurações de e-mail: só super-admin. Gate honesto (sem segredos) +
// templates editáveis de todos os e-mails automáticos do chamado e dos
// modelos do analista. Salvar/restaurar fica auditado; prévia usa valores
// de exemplo, nunca token real nem envio de verdade.
router.get('/email/configuracao', verifyToken, isSuperAdmin, async (req, res) => {
  const efetiva = emailTemplates.configEfetiva(await configEmailSalva());
  return res.json({
    envio_habilitado: process.env.EMAIL_ENVIO_HABILITADO === 'true',
    provedor_configurado: Boolean(String(process.env.RESEND_API_KEY || '').trim()),
    remetente: process.env.EMAIL_REMETENTE || null,
    templates: efetiva.templates,
    modelos: efetiva.modelos,
    automatico: [
      'E-mail de registro ao solicitante na abertura',
      'E-mail ao gestor somente em solicitação de permissão, com solicitante em cópia sem links',
      'Registro de cada e-mail dentro do chamado, com corpo e cópias',
      'Analista em cópia nos e-mails que envia pelo chamado',
      'Resposta do gestor registrada no chamado e avisada às partes',
    ],
  });
});

router.put('/email/configuracao', verifyToken, isSuperAdmin, async (req, res) => {
  try {
    const entradaTemplates = req.body?.templates || {};
    const entradaModelos = req.body?.modelos || {};
    if (typeof entradaTemplates !== 'object' || typeof entradaModelos !== 'object') {
      return res.status(422).json({ message: 'Informe templates/modelos para salvar.' });
    }
    const antesDefinicoes = await definicoesSla();
    const antes = antesDefinicoes?.email_templates || { templates: {}, modelos: {} };
    const depois = {
      templates: { ...(antes.templates || {}) },
      modelos: { ...(antes.modelos || {}) },
    };
    // null restaura o padrão do código (remove a personalização).
    for (const [chave, tpl] of Object.entries(entradaTemplates)) {
      if (tpl === null) { delete depois.templates[chave]; continue; }
      const v = emailTemplates.validarTemplate(chave, tpl);
      if (!v.ok) return res.status(422).json({ message: v.erro });
      depois.templates[chave] = v.template;
    }
    for (const [chave, modelo] of Object.entries(entradaModelos)) {
      if (modelo === null) { delete depois.modelos[chave]; continue; }
      const v = emailTemplates.validarModelo(chave, modelo);
      if (!v.ok) return res.status(422).json({ message: v.erro });
      depois.modelos[chave] = v.modelo;
    }
    const { error } = await supabase.from('support_sla_definitions').upsert({
      id: 1, definicoes: { ...antesDefinicoes, email_templates: depois },
      atualizado_por: req.user.uid, atualizado_em: new Date().toISOString(),
    }, { onConflict: 'id' });
    if (error) {
      if (tabelaAusente(error)) return res.status(503).json({ message: 'Configuração ainda não provisionada (migration 109 pendente).' });
      throw error;
    }
    req.auditContext = {
      entityType: 'ticket_email_templates', entityId: '1', action: 'update',
      before: antes, after: depois,
    };
    const efetiva = emailTemplates.configEfetiva(depois);
    return res.json({ ok: true, templates: efetiva.templates, modelos: efetiva.modelos });
  } catch (err) {
    console.error('[tickets/email-config/put]', err.message || err);
    return res.status(500).json({ message: 'Erro ao salvar configurações de e-mail.' });
  }
});

router.post('/email/previa', verifyToken, isSuperAdmin, async (req, res) => {
  const v = emailTemplates.previa(String(req.body?.chave || ''), req.body || {});
  if (!v.ok) return res.status(422).json({ message: v.erro });
  return res.json({ assunto: v.assunto, corpo: v.corpo, aviso: 'Prévia com valores de exemplo. Nada foi enviado.' });
});

// Modelos do analista para a fila (super-admin edita em Configurações de
// e-mail; analista só usa). Sem modelo salvo, vale o padrão do código.
router.get('/email/modelos', verifyToken, verificarEmpresa, async (req, res) => {
  const perm = await permissoes(req);
  if (!perm.super && !perm.fila) return res.status(403).json({ message: 'Modelos de e-mail são da equipe de suporte.' });
  const efetiva = emailTemplates.configEfetiva(await configEmailSalva());
  const modelos = {};
  for (const [chave, modelo] of Object.entries(efetiva.modelos)) {
    modelos[chave] = { rotulo: modelo.rotulo.replace('Modelo do analista: ', ''), ...modelo.atual };
  }
  return res.json({ modelos });
});

// ── Definições SLA: só super-admin; valem para tickets novos ───────────────
router.get('/sla/definicoes', verifyToken, isSuperAdmin, async (req, res) => {
  try {
    return res.json({ definicoes: await definicoesSla() });
  } catch (err) {
    console.error('[tickets/sla]', err.message || err);
    return res.status(500).json({ message: 'Erro ao carregar definições de SLA.' });
  }
});

router.put('/sla/definicoes', verifyToken, isSuperAdmin, async (req, res) => {
  try {
    const novas = req.body?.definicoes;
    if (!novas || typeof novas !== 'object') return res.status(422).json({ message: 'Informe as definições de SLA.' });
    for (const sev of ['S1', 'S2', 'S3', 'S4']) {
      const d = novas[sev];
      if (!d || !Number.isInteger(d.primeira_resposta_min) || !Number.isInteger(d.resolucao_min)
        || d.primeira_resposta_min < 1 || d.resolucao_min < d.primeira_resposta_min) {
        return res.status(422).json({ message: `Definição ${sev} inválida: prazos inteiros e resolução ≥ primeira resposta.` });
      }
    }
    const antes = await definicoesSla();
    const { error } = await supabase.from('support_sla_definitions').upsert({
      id: 1, definicoes: { ...antes, ...novas },
      atualizado_por: req.user.uid, atualizado_em: new Date().toISOString(),
    }, { onConflict: 'id' });
    if (error) {
      if (tabelaAusente(error)) return res.status(503).json({ message: 'SLA ainda não provisionado (migration 109 pendente).' });
      throw error;
    }
    req.auditContext = { entityType: 'sla_definicoes', entityId: '1', action: 'update', before: antes, after: novas };
    return res.json({ ok: true, definicoes: { ...antes, ...novas }, aviso: 'Vale para tickets novos; abertos mantêm a regra com que nasceram.' });
  } catch (err) {
    console.error('[tickets/sla/put]', err.message || err);
    return res.status(500).json({ message: 'Erro ao salvar definições de SLA.' });
  }
});

// ── Encerramento: config (super), satisfação, validação e ranking ─────────
router.get('/encerramento/configuracao', verifyToken, verificarEmpresa, async (req, res) => {
  return res.json({ configuracao: configEncerramento(await definicoesSla()) });
});
router.put('/encerramento/configuracao', verifyToken, isSuperAdmin, async (req, res) => {
  try {
    const v = validarConfigEncerramento(req.body || {});
    if (!v.ok) return res.status(422).json({ message: v.erros[0], erros: v.erros });
    const antes = await definicoesSla();
    const configuracao = configEncerramento(req.body);
    const { error } = await supabase.from('support_sla_definitions').upsert({
      id: 1, definicoes: { ...antes, ...configuracao },
      atualizado_por: req.user.uid, atualizado_em: new Date().toISOString(),
    }, { onConflict: 'id' });
    if (error) throw error;
    req.auditContext = { entityType: 'ticket_encerramento_config', entityId: '1', action: 'update', before: configEncerramento(antes), after: configuracao };
    return res.json({ ok: true, configuracao });
  } catch (err) {
    console.error('[tickets/encerramento-config]', err.message || err);
    return res.status(500).json({ message: 'Erro ao salvar prazos de reabertura/avaliação.' });
  }
});

// Satisfação: só o solicitante avalia o próprio chamado encerrado, uma vez
// por ciclo de resolução, dentro do prazo. Nasce pendente de validação.
router.post('/:id/feedback', verifyToken, verificarEmpresa, async (req, res) => {
  try {
    const carregado = await carregarTicket(req, res);
    if (!carregado) return undefined;
    const { ticket } = carregado;
    if (ticket.solicitante_id !== req.user.uid) {
      return res.status(403).json({ message: 'Só quem abriu o chamado avalia o atendimento.' });
    }
    const v = validarFeedback(req.body || {});
    if (!v.ok) return res.status(422).json({ message: v.erros[0], erros: v.erros });
    const estado = estadoEncerramento(ticket, await definicoesSla());
    if (!estado.encerrado) return res.status(409).json({ message: 'Avalie depois que o chamado for resolvido.' });
    if (!estado.pode_avaliar) {
      return res.status(409).json({ message: 'Prazo de avaliação encerrado para este chamado.', avaliar_ate: estado.avaliar_ate });
    }
    const { data, error } = await supabase.from('support_ticket_feedback').insert({
      ticket_id: ticket.id, empresa_id: ticket.empresa_id,
      solicitante_id: req.user.uid, analista_id: ticket.responsavel_id || null,
      resolucao_em: estado.base_encerramento,
      nota_analista: req.body.nota_analista, nota_sistema: req.body.nota_sistema,
      resolveu: req.body.resolveu, comentario: v.comentario, status: 'pendente',
    }).select('*').single();
    if (error) {
      if (tabelaAusente(error)) return res.status(503).json({ message: 'Satisfação ainda não provisionada (migration 118 pendente).' });
      if (error.code === '23505') return res.status(409).json({ message: 'Este atendimento já foi avaliado.' });
      throw error;
    }
    await registrarEvento(ticket, 'feedback_registrado', req.user.uid, {
      nota_analista: data.nota_analista, nota_sistema: data.nota_sistema, resolveu: data.resolveu,
    });
    req.auditContext = { entityType: 'ticket_feedback', entityId: data.id, empresaId: ticket.empresa_id, action: 'create_or_action', after: { ticket_id: ticket.id, status: 'pendente' } };
    return res.status(201).json({ feedback: data, aviso: 'Avaliação registrada. Ela entra no ranking após validação da administração.' });
  } catch (err) {
    console.error('[tickets/feedback]', err.message || err);
    return res.status(500).json({ message: 'Erro ao registrar avaliação.' });
  }
});

// Validação de feedback: Analista Sênior ou super-admin; nada é apagado, status muda com
// motivo e auditoria. Só aprovado conta no ranking.
router.get('/feedback/fila', verifyToken, verificarEmpresa, async (req, res) => {
  try {
    const permFb = await permissoes(req);
    if (!permFb.super && !permFb.validarFeedback) return res.status(403).json({ message: 'Validação de feedbacks é do Analista Sênior ou super-admin.' });
    // Uma onda só: nomes e ticket vêm embutidos pelas FKs e o select é
    // estreito (antes: select * + segunda onda usuarios/tickets — a
    // latência que o super-admin sentia ao abrir Validar feedbacks).
    let query = supabase.from('support_ticket_feedback')
      .select('id, ticket_id, solicitante_id, analista_id, nota_analista, nota_sistema, resolveu, comentario, status, motivo_validacao, criado_em, '
        + 'solicitante:usuarios!support_ticket_feedback_solicitante_id_fkey(nome), '
        + 'analista:usuarios!support_ticket_feedback_analista_id_fkey(nome), '
        + 'ticket:support_tickets(numero, assunto)')
      .order('criado_em', { ascending: false }).limit(300);
    if (req.query.status) query = query.eq('status', req.query.status);
    const { data, error } = await query;
    if (error) {
      if (tabelaAusente(error)) return res.json({ disponivel: false, aviso: 'Satisfação ainda não provisionada (migration 118 pendente).', feedbacks: [] });
      throw error;
    }
    return res.json({
      disponivel: true,
      feedbacks: (data || []).map((f) => {
        const { solicitante, analista, ticket, ...resto } = f;
        return {
          ...resto,
          solicitante_nome: solicitante?.nome || null,
          analista_nome: analista?.nome || null,
          ticket_codigo: ticket ? `ML-${ticket.numero}` : null,
          ticket_assunto: ticket?.assunto || null,
        };
      }),
    });
  } catch (err) {
    console.error('[tickets/feedback-fila]', err.message || err);
    return res.status(500).json({ message: 'Erro ao listar feedbacks.' });
  }
});
router.post('/feedback/:feedbackId/validar', verifyToken, verificarEmpresa, async (req, res) => {
  try {
    const permFb = await permissoes(req);
    if (!permFb.super && !permFb.validarFeedback) return res.status(403).json({ message: 'Validação de feedbacks é do Analista Sênior ou super-admin.' });
    const status = String(req.body?.status || '');
    if (!['aprovado', 'oculto', 'invalido', 'pendente'].includes(status)) {
      return res.status(422).json({ message: 'Status de validação inválido.' });
    }
    const motivo = String(req.body?.motivo || '').trim() || null;
    if (status !== 'aprovado' && (!motivo || motivo.length < 5)) {
      return res.status(422).json({ message: 'Informe o motivo para ocultar/invalidar o feedback.' });
    }
    const { data: antes } = await supabase.from('support_ticket_feedback')
      .select('*').eq('id', req.params.feedbackId).maybeSingle();
    if (!antes) return res.status(404).json({ message: 'Feedback não encontrado.' });
    const { data, error } = await supabase.from('support_ticket_feedback').update({
      status, validado_por: req.user.uid, validado_em: new Date().toISOString(),
      motivo_validacao: motivo, atualizado_em: new Date().toISOString(),
    }).eq('id', antes.id).select('*').single();
    if (error) throw error;
    const { data: ticket } = await supabase.from('support_tickets')
      .select('*').eq('id', antes.ticket_id).maybeSingle();
    if (ticket) await registrarEvento(ticket, 'feedback_validado', req.user.uid, { status, motivo });
    req.auditContext = { entityType: 'ticket_feedback', entityId: antes.id, empresaId: antes.empresa_id, action: 'update', reason: motivo, before: { status: antes.status }, after: { status } };
    return res.json({ feedback: data });
  } catch (err) {
    console.error('[tickets/feedback-validar]', err.message || err);
    return res.status(500).json({ message: 'Erro ao validar feedback.' });
  }
});

// Ranking de atendimentos: fila/super-admin veem médias e indicadores,
// nunca comentário do usuário. Só feedback aprovado entra.
router.get('/ranking/analistas', verifyToken, verificarEmpresa, async (req, res) => {
  try {
    const perm = await permissoes(req);
    if (!perm.super && !perm.ranking) return res.status(403).json({ message: 'Ranking é do Analista Pleno, Sênior ou super-admin.' });
    // Uma onda só em paralelo, com o nome do analista embutido pelas
    // FKs (antes: segunda onda em usuarios só para os nomes).
    const [feedbacksR, ticketsR] = await Promise.all([
      supabase.from('support_ticket_feedback')
        .select('analista_id, nota_analista, nota_sistema, resolveu, status, analista:usuarios!support_ticket_feedback_analista_id_fkey(nome)')
        .eq('status', 'aprovado').limit(5000),
      supabase.from('support_tickets')
        .select('responsavel_id, status, resolvido_em, ultima_resolucao_em, fechado_em, reaberturas_qtd, resolucao_ate, responsavel:usuarios!support_tickets_responsavel_id_fkey(nome)')
        .not('responsavel_id', 'is', null).limit(5000),
    ]);
    if (feedbacksR.error) {
      if (tabelaAusente(feedbacksR.error)) return res.json({ disponivel: false, aviso: 'Satisfação ainda não provisionada (migration 118 pendente).', ranking: [] });
      throw feedbacksR.error;
    }
    if (ticketsR.error) throw ticketsR.error;
    const nomes = new Map();
    for (const f of feedbacksR.data || []) {
      if (f.analista_id && f.analista?.nome) nomes.set(f.analista_id, f.analista.nome);
    }
    for (const t of ticketsR.data || []) {
      if (t.responsavel_id && t.responsavel?.nome) nomes.set(t.responsavel_id, t.responsavel.nome);
    }
    return res.json({
      disponivel: true,
      ranking: rankingAnalistas({ feedbacks: feedbacksR.data || [], tickets: ticketsR.data || [], nomes }),
      regra: 'Médias só de feedback aprovado pela administração; comentários não são exibidos.',
    });
  } catch (err) {
    console.error('[tickets/ranking]', err.message || err);
    return res.status(500).json({ message: 'Erro ao carregar ranking.' });
  }
});


module.exports = router;
