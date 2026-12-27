'use strict';

// Conector de monitoramento do Jack — chamados + incidentes + atuação
// auditada em algo quebrado. Ver services/jackMonitorService.js e
// docs/CONECTOR_JACK_MONITORAMENTO.md. Sem a migration 141, leitura segue
// (tabelas existentes) e POST /acoes responde 503 nomeando a 141.

const crypto = require('crypto');
const express = require('express');
const router = express.Router();
const supabase = require('../config/supabase');
const { verifyToken } = require('../middlewares/auth');
const { verificarEmpresa } = require('../middlewares/tenant');
const { ensureEffective } = require('../middlewares/requirePermission');
const { enviarEmail } = require('../services/emailService');
const {
  compensarIdentidade, camposCompensacaoIncompleta, mensagemComCompensacao,
} = require('../services/compensacaoCadastro');
const {
  tokenValido, resumirChamados, resumirIncidentes,
  chamadoMinimo, incidenteMinimo, validarAcao, ABERTOS,
} = require('../services/jackMonitorService');

const EMAIL_JACK_PADRAO = 'vittoheavymetal+jack-suporte@gmail.com';
const NOME_JACK = 'Jack — Analista de Suporte';

// Token de serviço OU usuário logado (super-admin/analista). O token nunca
// provisiona usuário nem assume chamado em nome de outra pessoa: assumir
// exige o usuário Jack logado (responsável real na fila).
async function autenticar(req, res, next) {
  const token = req.get('X-Jack-Monitor-Token');
  if (token) {
    if (!tokenValido(token)) return res.status(401).json({ message: 'Token de monitoramento inválido.' });
    req.jackVia = 'token';
    return next();
  }
  return verifyToken(req, res, () => verificarEmpresa(req, res, async () => {
    try {
      if (req.user?.is_super_admin === true) { req.jackVia = 'super_admin'; return next(); }
      const eff = await ensureEffective(req);
      if (eff?.permissions?.['tickets.view_all'] === true) { req.jackVia = 'analista'; return next(); }
      return res.status(403).json({ message: 'Monitoramento é da equipe de suporte.' });
    } catch {
      return res.status(403).json({ message: 'Monitoramento é da equipe de suporte.' });
    }
  }));
}

async function chamadosAbertos(limite = 300) {
  const { data, error } = await supabase.from('support_tickets')
    .select('id, numero, empresa_id, status, severidade, tipo, categoria, assunto, responsavel_id, criado_em, atualizado_em, resolucao_ate, pausado_em')
    .in('status', ABERTOS).order('criado_em', { ascending: true }).limit(limite);
  if (error) throw error;
  return data || [];
}

async function incidentesRecentes(horas = 24, limite = 500) {
  const desde = new Date(Date.now() - horas * 3600 * 1000).toISOString();
  const { data, error } = await supabase.from('system_incidents')
    .select('id, fingerprint, severity, kind, status, method, path, status_code, empresa_id, created_at')
    .gte('created_at', desde).order('created_at', { ascending: false }).limit(limite);
  if (error) return { disponivel: false, itens: [] };
  return { disponivel: true, itens: data || [] };
}

router.get('/resumo', autenticar, async (req, res) => {
  try {
    const [tickets, incidentes] = await Promise.all([chamadosAbertos(), incidentesRecentes(24)]);
    return res.json({
      via: req.jackVia,
      chamados: resumirChamados(tickets),
      incidentes_24h: { disponivel: incidentes.disponivel, ...resumirIncidentes(incidentes.itens) },
      atualizado_em: new Date().toISOString(),
    });
  } catch (err) {
    console.error('[monitoramento-jack/resumo]', err.message || err);
    return res.status(500).json({ message: 'Erro ao resumir chamados e incidentes.' });
  }
});

router.get('/chamados', autenticar, async (req, res) => {
  try {
    const limite = Math.min(300, Math.max(1, Number(req.query.limite) || 100));
    const tickets = await chamadosAbertos(limite);
    return res.json({ chamados: tickets.map(chamadoMinimo), total: tickets.length });
  } catch (err) {
    console.error('[monitoramento-jack/chamados]', err.message || err);
    return res.status(500).json({ message: 'Erro ao listar chamados.' });
  }
});

router.get('/incidentes', autenticar, async (req, res) => {
  const horas = Math.min(168, Math.max(1, Number(req.query.horas) || 24));
  const incidentes = await incidentesRecentes(horas);
  return res.json({
    disponivel: incidentes.disponivel,
    incidentes: incidentes.itens.filter((i) => i.status === 'aberto').map(incidenteMinimo),
  });
});

// Atuação auditada. assumir_chamado/nota_interna aplicam no chamado e
// registram evento; observacao/relatorio_correcao só registram.
router.post('/acoes', autenticar, async (req, res) => {
  const { erros, tipo, descricao, ticketId, referencia } = validarAcao(req.body || {});
  if (erros.length) return res.status(422).json({ message: erros[0], erros });
  if (tipo === 'assumir_chamado' && req.jackVia === 'token') {
    return res.status(403).json({ message: 'Assumir chamado exige o usuário Jack logado (responsável real na fila).' });
  }
  try {
    let ticket = null;
    if (ticketId) {
      const { data, error } = await supabase.from('support_tickets')
        .select('id, numero, empresa_id, status, responsavel_id').eq('id', ticketId).maybeSingle();
      if (error) throw error;
      if (!data) return res.status(404).json({ message: 'Chamado não encontrado.' });
      ticket = data;
    }
    if (tipo === 'assumir_chamado') {
      if (['resolvido', 'fechado'].includes(ticket.status)) {
        return res.status(409).json({ message: 'Chamado já resolvido/fechado.' });
      }
      if (ticket.responsavel_id && ticket.responsavel_id !== req.user.uid) {
        return res.status(409).json({ message: 'Chamado já está com outro analista. Escale em vez de assumir por cima.' });
      }
      const { error } = await supabase.from('support_tickets')
        .update({ responsavel_id: req.user.uid, status: 'em_atendimento', atualizado_em: new Date().toISOString() })
        .eq('id', ticket.id);
      if (error) throw error;
    }
    if (tipo === 'nota_interna') {
      const { error } = await supabase.from('support_ticket_messages').insert({
        ticket_id: ticket.id, autor_id: req.user?.uid || null,
        visibilidade: 'interna', corpo: `[Jack/monitoramento] ${descricao}`,
      });
      if (error) throw error;
    }
    const { data: acao, error: erroAcao } = await supabase.from('jack_monitor_acoes').insert({
      tipo, descricao, referencia, ticket_id: ticketId,
      empresa_id: ticket?.empresa_id || null,
      autor_id: req.user?.uid || null, via: req.jackVia,
    }).select('*').single();
    if (erroAcao) {
      if (/jack_monitor_acoes/.test(erroAcao.message || '')) {
        return res.status(503).json({ message: 'Auditoria do conector indisponível — migration 141 aplicada?' });
      }
      throw erroAcao;
    }
    if (ticket) {
      await supabase.from('support_ticket_events').insert({
        ticket_id: ticket.id, empresa_id: ticket.empresa_id,
        tipo: `jack_${tipo}`, autor_id: req.user?.uid || null,
        detalhe: { acao_id: acao.id, referencia },
      }).then(() => {}, () => {});
    }
    return res.status(201).json({ acao });
  } catch (err) {
    console.error('[monitoramento-jack/acoes]', err.message || err);
    return res.status(500).json({ message: 'Erro ao registrar atuação.' });
  }
});

// Provisiona o usuário analista do Jack (super-admin logado, nunca token).
// Idempotente por e-mail: se já existe, só garante template/status e NÃO
// troca a senha. Senha inicial aleatória nunca é exibida: vai link de
// definição por e-mail para o endereço do Jack.
router.post('/provisionar-usuario-jack', autenticar, async (req, res) => {
  if (req.jackVia !== 'super_admin') {
    return res.status(403).json({ message: 'Provisionar o usuário Jack é só do super-admin logado.' });
  }
  const empresaId = String(req.body?.empresa_id || req.empresa_id || '');
  const email = String(req.body?.email || EMAIL_JACK_PADRAO).trim().toLowerCase();
  if (!empresaId) return res.status(422).json({ message: 'Informe a empresa-âncora do usuário de suporte.' });
  let uidCriado = null;
  let provisionado = false;
  try {
    const { data: template, error: erroTemplate } = await supabase.from('permission_templates')
      .select('id').eq('empresa_id', empresaId)
      .eq('stable_key', 'analista_senior_gerente_suporte_ti').maybeSingle();
    if (erroTemplate) throw erroTemplate;
    if (!template) {
      return res.status(503).json({ message: 'Template Analista Sênior ausente nesta empresa — migration 120 aplicada?' });
    }
    const { data: existente } = await supabase.from('usuarios')
      .select('id, nome, email, status').eq('email', email).maybeSingle();
    if (existente) {
      const { error } = await supabase.from('usuarios')
        .update({ permission_template_id: template.id, status: 'ativo', is_super_admin: false })
        .eq('id', existente.id);
      if (error) throw error;
      return res.json({ criado: false, usuario: { ...existente, status: 'ativo' }, perfil: 'analista_senior_gerente_suporte_ti' });
    }
    const senhaAleatoria = crypto.randomBytes(24).toString('base64url');
    const { data: authData, error: authError } = await supabase.auth.admin.createUser({
      email, password: senhaAleatoria, email_confirm: true,
      user_metadata: { nome: NOME_JACK, origem: 'conector_jack_monitoramento' },
    });
    if (authError) throw authError;
    const uid = authData.user.id;
    uidCriado = uid;
    const { error: erroUsuario } = await supabase.from('usuarios').insert({
      id: uid, nome: NOME_JACK, email, tipo: 'admin', status: 'ativo',
      empresa_id: empresaId, permission_template_id: template.id,
      is_super_admin: false, senha_temporaria: true,
    });
    if (erroUsuario) throw erroUsuario;
    provisionado = true;
    // Link de definição de senha só por e-mail, nunca na resposta.
    let emailEnviado = false;
    try {
      const { data: linkData } = await supabase.auth.admin.generateLink({ type: 'recovery', email });
      const link = linkData?.properties?.action_link;
      if (link) {
        const r = await enviarEmail({
          para: email,
          assunto: 'Matopiba Log — defina a senha do usuário Jack (Suporte)',
          texto: `O usuário analista de suporte do Jack foi criado.\nDefina a senha neste link (uso único):\n${link}\nSe não foi você, ignore.`,
        });
        emailEnviado = r?.enviado === true;
      }
    } catch { /* usuário criado; super-admin reenvia pela tela de usuários */ }
    return res.status(201).json({
      criado: true, email_definicao_senha_enviado: emailEnviado,
      usuario: { id: uid, nome: NOME_JACK, email, status: 'ativo' },
      perfil: 'analista_senior_gerente_suporte_ti',
    });
  } catch (err) {
    console.error('[monitoramento-jack/provisionar]', err.message || err);
    // Identidade criada mas linha não gravada (erro ou exceção):
    // compensa verificando { error } e exceção; falha informa
    // compensacao_incompleta com o id p/ recuperação (super-admin).
    const comp = uidCriado && !provisionado
      ? await compensarIdentidade(supabase, {
        contexto: 'monitoramentoJack-provisionar', uid: uidCriado, tabelas: ['usuarios'],
      })
      : null;
    return res.status(500).json({
      message: mensagemComCompensacao('Erro ao provisionar o usuário Jack.', comp),
      ...camposCompensacaoIncompleta(comp, { incluirIds: true }),
    });
  }
});

module.exports = router;
