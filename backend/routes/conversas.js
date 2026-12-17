'use strict';
// Conversas (2026-12-16): suporte vinculado a ticket + servico extra por
// empresa + campanhas internas. QR Baileys embutido no backend somente para
// suporte no piloto; cliente/campanha bloqueados ate a VPS. Sessao fica
// criptografada no banco e nunca e exposta ao painel.
const crypto = require('crypto');
const express = require('express');
const router = express.Router();
const supabase = require('../config/supabase');
const { verifyToken } = require('../middlewares/auth');
const { verificarEmpresa } = require('../middlewares/tenant');
const { ensureEffective } = require('../middlewares/requirePermission');
const d = require('../services/conversasDomain');
const { runtime: qrRuntime, podeReenviar, LIMITE_REENVIO_MS } = require('../services/conversasQr');

const ausente = (e) => e && (e.code === 'PGRST205' || e.code === '42P01' || e.code === '42703' || /conversa|canal_preferido|schema cache/i.test(e.message || ''));
async function contexto(req) {
  const superAdmin = req.user?.is_super_admin === true;
  let p = {};
  if (!superAdmin) { try { p = (await ensureEffective(req))?.permissions || {}; } catch { p = {}; } }
  return { superAdmin, suporte: superAdmin || p['conversations.support'] === true || p['tickets.view_all'] === true,
    viewNew: superAdmin || p['tickets.view_new'] === true || p['tickets.view_team'] === true,
    viewTeam: superAdmin || p['tickets.view_team'] === true,
    empresa: superAdmin || p['conversations.view'] === true, gerenciar: superAdmin || p['conversations.manage'] === true,
    campanhas: superAdmin || p['conversations.campaigns.manage'] === true, empresaId: req.user?.empresa_id || null, uid: req.user?.uid || req.user?.id };
}
// Escopo da conversa segue o nível do ticket: Júnior só conversa do ticket
// dele, Pleno dele + novos sem responsável, Sênior/super todas. Conversa sem
// ticket (desconhecido/quarentena) é só Sênior/super.
async function podeConversaSuporte(c, conversa) {
  if (!c.suporte) return false;
  if (c.viewTeam) return true;
  if (!conversa?.ticket_id) return false;
  const { data: ticket } = await supabase.from('support_tickets')
    .select('responsavel_id').eq('id', conversa.ticket_id).maybeSingle();
  if (!ticket) return false;
  return ticket.responsavel_id === c.uid || (!ticket.responsavel_id && c.viewNew);
}
async function servico(empresaId) {
  if (!empresaId) return null;
  const { data, error } = await supabase.from('conversa_servico_empresa').select('*').eq('empresa_id', empresaId).maybeSingle();
  if (error) throw error; return data;
}
router.get('/capabilities', verifyToken, verificarEmpresa, async (req, res) => {
  const c = await contexto(req);
  try {
    const [{ data: canais, error }, srv] = await Promise.all([
      supabase.from('conversa_canais').select('id,escopo,empresa_id,nome,status,numero_mascarado,conectado_em').order('criado_em'),
      c.empresaId ? servico(c.empresaId) : Promise.resolve(null),
    ]);
    if (error) throw error;
    const visiveis = (canais || []).filter((x) => c.suporte ? x.escopo !== 'empresa' || x.empresa_id === c.empresaId : x.empresa_id === c.empresaId);
    return res.json({ disponivel: true, suporte: c.suporte, empresa: c.empresa, gerenciar: c.gerenciar, campanhas: c.campanhas,
      super_admin: c.superAdmin, servico_empresa: srv ? { status: srv.status, limite_usuarios: srv.limite_usuarios, limite_numeros: srv.limite_numeros } : { status: 'nao_contratado' },
      canais: visiveis, conector: await qrRuntime.statusPublico() });
  } catch (e) {
    if (ausente(e)) return res.json({ disponivel: false, codigo: 'migration_pendente', suporte: c.suporte, empresa: c.empresa, campanhas: c.campanhas, super_admin: c.superAdmin, canais: [], servico_empresa: { status: 'nao_contratado' }, conector: { configurado: false, conectado: false, migration_pendente: true, status: 'desconectado' } });
    console.error('[conversas/capabilities]', e.message || e); return res.status(500).json({ message: 'Erro ao carregar Conversas.' });
  }
});
router.get('/', verifyToken, verificarEmpresa, async (req, res) => {
  const c = await contexto(req); if (!c.suporte && !c.empresa) return res.status(403).json({ message: 'Permissão insuficiente.' });
  let q = supabase.from('conversas').select('*').order('atualizado_em', { ascending: false }).limit(100);
  if (!c.suporte) q = q.eq('empresa_id', c.empresaId).eq('escopo', 'empresa');
  else if (req.query.escopo === 'empresa') q = q.eq('empresa_id', c.empresaId).eq('escopo', 'empresa');
  else q = q.eq('escopo', 'suporte');
  const { data, error } = await q;
  if (error) return res.status(ausente(error) ? 503 : 500).json({ message: ausente(error) ? 'Conversas aguardando migration 116.' : 'Erro ao listar conversas.' });
  let conversas = data || [];
  if (c.suporte && !c.viewTeam && req.query.escopo !== 'empresa') {
    const ticketIds = [...new Set(conversas.map((x) => x.ticket_id).filter(Boolean))];
    const { data: tickets } = ticketIds.length
      ? await supabase.from('support_tickets').select('id, responsavel_id').in('id', ticketIds)
      : { data: [] };
    const resp = new Map((tickets || []).map((t) => [t.id, t.responsavel_id]));
    conversas = conversas.filter((x) => x.ticket_id
      && (resp.get(x.ticket_id) === c.uid || (!resp.get(x.ticket_id) && c.viewNew)));
  }
  return res.json({ conversas });
});
router.post('/abrir-ticket/:ticketId', verifyToken, verificarEmpresa, async (req, res) => {
  const c = await contexto(req); if (!c.suporte) return res.status(403).json({ message: 'Só a equipe de suporte inicia conversa pelo ticket.' });
  const { data: ticket, error: te } = await supabase.from('support_tickets').select('id,empresa_id,solicitante_id,numero,responsavel_id').eq('id', req.params.ticketId).maybeSingle();
  if (te || !ticket) return res.status(404).json({ message: 'Chamado não encontrado.' });
  if (!c.viewTeam && ticket.responsavel_id !== c.uid && !(!ticket.responsavel_id && c.viewNew)) {
    return res.status(403).json({ message: 'Chamado fora do seu escopo.' });
  }
  const { data: existente } = await supabase.from('conversas').select('*').eq('ticket_id', ticket.id).eq('escopo', 'suporte').maybeSingle();
  const [{ data: usuario }, { data: empresa }] = await Promise.all([
    (async () => { const q = (cols) => supabase.from('usuarios').select(cols).eq('id', ticket.solicitante_id).maybeSingle(); const r = await q('id,nome,email,telefone,celular,canal_preferido,whatsapp_confirmado,teams_upn'); return r.error ? q('id,nome,email,telefone,canal_preferido,whatsapp_confirmado,teams_upn') : r; })(),
    supabase.from('empresas').select('id,nome,canal_preferido').eq('id', ticket.empresa_id).maybeSingle(),
  ]);
  const numeroWhatsApp = require('../utils/perfilContato').telefoneWhatsApp(usuario || {});
  if (!numeroWhatsApp) {
    return res.status(422).json({ message: 'Solicitante sem telefone válido para WhatsApp. Atualize o cadastro antes de abrir a conversa.', codigo: 'telefone_invalido' });
  }
  if (existente) {
    // Cadastro pode ter mudado depois da conversa criada (ex.: celular
    // inserido para testar): a conversa acompanha o numero atual, sem
    // apagar historico nem duplicar conversa do ticket.
    const { data: atualizada } = await supabase.from('conversas').update({
      contato_nome: usuario?.nome || existente.contato_nome,
      telefone_mascarado: d.mascararTelefone(numeroWhatsApp),
      telefone_hash: d.hashTelefone(numeroWhatsApp),
      atualizado_em: new Date().toISOString(),
    }).eq('id', existente.id).select('*').maybeSingle();
    return res.json({ conversa: atualizada || existente, criada: false });
  }
  const canal = d.canalPreferido({ usuario, empresa });
  const { data, error } = await supabase.from('conversas').insert({ escopo: 'suporte', empresa_id: ticket.empresa_id, contato_usuario_id: ticket.solicitante_id,
    contato_nome: usuario?.nome || null, telefone_mascarado: d.mascararTelefone(numeroWhatsApp), telefone_hash: d.hashTelefone(numeroWhatsApp),
    ticket_id: ticket.id, responsavel_id: c.uid, canal_preferido: canal }).select('*').single();
  if (error) return res.status(ausente(error) ? 503 : 500).json({ message: ausente(error) ? 'Conversas aguardando migration 116.' : 'Erro ao abrir conversa.' });
  await supabase.from('conversa_eventos').insert({ empresa_id: ticket.empresa_id, conversa_id: data.id, tipo: 'aberta_pelo_ticket', ator_id: c.uid, detalhe: { ticket_numero: ticket.numero, canal } }).then(() => {}, () => {});
  return res.status(201).json({ conversa: data, criada: true, contato: { canal_preferido: canal, whatsapp_confirmado: usuario?.whatsapp_confirmado === true,
    links: d.linksContatoConversas({ telefone: numeroWhatsApp, email: usuario?.email, teamsUpn: usuario?.teams_upn, assunto: `ML-${ticket.numero}` }) } });
});
router.get('/:id', verifyToken, verificarEmpresa, async (req, res) => {
  const c = await contexto(req);
  const { data: conversa, error } = await supabase.from('conversas').select('*').eq('id', req.params.id).maybeSingle();
  if (error || !conversa) return res.status(404).json({ message: 'Conversa não encontrada.' });
  if (conversa.escopo === 'suporte' ? !(await podeConversaSuporte(c, conversa)) : (!c.empresa || conversa.empresa_id !== c.empresaId)) return res.status(403).json({ message: 'Sem acesso a esta conversa.' });
  const { data: mensagens } = await supabase.from('conversa_mensagens').select('*').eq('conversa_id', conversa.id).order('criado_em').limit(300);
  return res.json({ conversa, mensagens: mensagens || [] });
});
router.post('/:id/mensagens', verifyToken, verificarEmpresa, async (req, res) => {
  const c = await contexto(req); const corpo = String(req.body?.corpo || '').trim();
  if (!corpo) return res.status(422).json({ message: 'Escreva a mensagem.' });
  const { data: conversa } = await supabase.from('conversas').select('*').eq('id', req.params.id).maybeSingle();
  if (!conversa) return res.status(404).json({ message: 'Conversa não encontrada.' });
  if (conversa.escopo === 'suporte' ? !(await podeConversaSuporte(c, conversa)) : (!c.gerenciar || conversa.empresa_id !== c.empresaId)) return res.status(403).json({ message: 'Sem permissão para responder.' });
  const interna = req.body?.interna === true;
  if (!interna) {
    if (conversa.escopo !== 'suporte') {
      return res.status(409).json({ message: 'Conversas de empresa entram na VPS futura. Nenhuma mensagem foi enviada.', codigo: 'cliente_futuro_vps' });
    }
    const statusQr = await qrRuntime.statusPublico();
    if (!statusQr.conectado) return res.status(409).json({ message: 'Canal WhatsApp de suporte desconectado. Nenhuma mensagem foi enviada.', codigo: 'canal_desconectado' });
    const { data: optout } = conversa.contato_usuario_id
      ? await supabase.from('usuarios').select('conversas_optout_em').eq('id', conversa.contato_usuario_id).maybeSingle()
      : { data: null };
    if (optout?.conversas_optout_em) return res.status(409).json({ message: 'Contato pediu para sair. Nenhuma mensagem foi enviada.', codigo: 'optout' });
  }
  const { data, error } = await supabase.from('conversa_mensagens').insert({ conversa_id: conversa.id, empresa_id: conversa.empresa_id,
    direcao: interna ? 'interna' : 'saida', tipo: interna ? 'nota' : 'texto', corpo, status: interna ? 'registrada' : 'enfileirada', autor_id: c.uid,
    idempotency_key: String(req.body?.idempotency_key || '').slice(0, 120) || null }).select('*').single();
  if (error) {
    if (error.code === '23505' && req.body?.idempotency_key) {
      const { data: existente } = await supabase.from('conversa_mensagens').select('*')
        .eq('empresa_id', conversa.empresa_id).eq('idempotency_key', String(req.body.idempotency_key).slice(0, 120)).maybeSingle();
      if (existente) return res.json({ mensagem: existente, duplicada: true });
    }
    return res.status(500).json({ message: 'Erro ao registrar mensagem.' });
  }
  await supabase.from('conversas').update({ atualizado_em: new Date().toISOString(), ultima_mensagem_em: new Date().toISOString() }).eq('id', conversa.id);
  let notaTicket = null;
  if (interna && conversa.ticket_id) {
    // Nota interna da conversa vinculada aparece na timeline do ticket
    // (visibilidade interna: cliente nunca ve) com evento auditavel.
    // Antes gravava so em conversa_mensagens e o ticket nao mostrava nada.
    const { data: nota, error: notaErro } = await supabase.from('support_ticket_messages').insert({
      ticket_id: conversa.ticket_id, autor_id: c.uid, visibilidade: 'interna', corpo,
    }).select('*').single();
    if (notaErro) {
      console.error('[conversas/nota-ticket]', notaErro.message || notaErro);
      return res.status(500).json({ message: 'Nota salva na conversa, mas não foi registrada no ticket. Tente de novo.', codigo: 'nota_ticket_falhou', mensagem: data });
    }
    notaTicket = nota;
    await supabase.from('support_ticket_events').insert({
      ticket_id: conversa.ticket_id, empresa_id: conversa.empresa_id, tipo: 'nota_interna',
      autor_id: c.uid, detalhe: { origem: 'conversas', conversa_id: conversa.id, mensagem_id: data.id },
    }).then(() => {}, () => {});
    await supabase.from('support_tickets').update({ atualizado_em: new Date().toISOString() })
      .eq('id', conversa.ticket_id).then(() => {}, () => {});
  }
  if (!interna) qrRuntime.agendarFila(0);
  return res.status(201).json({ mensagem: data, nota_ticket: notaTicket });
});

router.post('/:id/mensagens/:mensagemId/reenfileirar', verifyToken, verificarEmpresa, async (req, res) => {
  const c = await contexto(req);
  if (!c.suporte) return res.status(403).json({ message: 'Só a equipe de suporte reenvia mensagem.' });
  const { data: conversa } = await supabase.from('conversas').select('*').eq('id', req.params.id).maybeSingle();
  if (!conversa || conversa.escopo !== 'suporte') return res.status(404).json({ message: 'Conversa não encontrada.' });
  if (!(await podeConversaSuporte(c, conversa))) return res.status(403).json({ message: 'Conversa fora do seu escopo.' });
  const statusQr = await qrRuntime.statusPublico();
  if (!statusQr.conectado) return res.status(409).json({ message: 'Canal WhatsApp de suporte desconectado. Nenhuma mensagem foi enviada.', codigo: 'canal_desconectado' });
  const { data: mensagem } = await supabase.from('conversa_mensagens').select('*')
    .eq('id', req.params.mensagemId).eq('conversa_id', conversa.id).eq('direcao', 'saida').maybeSingle();
  if (!mensagem) return res.status(404).json({ message: 'Mensagem não encontrada.' });
  if (['entregue', 'lida'].includes(mensagem.status)) {
    return res.status(409).json({ message: 'Mensagem já entregue ao contato; não foi duplicada.', codigo: 'ja_entregue', mensagem });
  }
  if (!podeReenviar(mensagem)) {
    return res.status(409).json({
      message: `Mensagem ainda aguardando confirmação. O reenvio libera após ${Math.round(LIMITE_REENVIO_MS / 60000)} minutos sem entrega confirmada.`,
      codigo: 'aguardando_confirmacao', mensagem,
    });
  }
  // Concorrencia otimista: status + atualizado_em exatos da leitura. Se o
  // ack de entrega chegar entre a leitura e este update, ele muda os dois
  // e nada e reenfileirado. external_id e preservado: o ack tardio da
  // tentativa anterior continua casando com esta mensagem (e a fila
  // confere entregue/lida antes de enviar), sem duplicar para o contato.
  const { data, error } = await supabase.from('conversa_mensagens')
    .update({ status: 'enfileirada', tentativas: 0, erro: null, processando_por: null, processando_ate: null, atualizado_em: new Date().toISOString() })
    .eq('id', mensagem.id).eq('conversa_id', conversa.id).eq('direcao', 'saida')
    .eq('status', mensagem.status).eq('atualizado_em', mensagem.atualizado_em)
    .select('*').maybeSingle();
  if (error) return res.status(500).json({ message: 'Erro ao reenfileirar mensagem.' });
  if (!data) {
    const { data: atual } = await supabase.from('conversa_mensagens').select('*').eq('id', mensagem.id).maybeSingle();
    if (atual && ['entregue', 'lida'].includes(atual.status)) {
      return res.status(409).json({ message: 'A confirmação de entrega chegou agora; a mensagem não foi duplicada.', codigo: 'ja_entregue', mensagem: atual });
    }
    return res.status(409).json({ message: 'O estado da mensagem mudou agora; confira o status antes de reenviar.', codigo: 'estado_mudou', mensagem: atual || mensagem });
  }
  qrRuntime.agendarFila(0);
  return res.json({ mensagem: data });
});
router.get('/qr/status', verifyToken, verificarEmpresa, async (req, res) => {
  const c = await contexto(req);
  if (!c.suporte) return res.status(403).json({ message: 'Permissão insuficiente.' });
  return res.json({ conector: await qrRuntime.statusPublico({ incluirQr: c.superAdmin }) });
});
router.post('/qr/conectar', verifyToken, verificarEmpresa, async (req, res) => {
  const c = await contexto(req);
  if (!c.superAdmin) return res.status(403).json({ message: 'Só o super-admin conecta o número de suporte.' });
  try {
    const conector = await qrRuntime.conectar();
    return res.json({ conector: await qrRuntime.statusPublico({ incluirQr: true }), iniciado: true, status: conector.status });
  } catch (e) {
    const codigo = e.codigo || 'erro_conector';
    return res.status(codigo === 'kill_switch' ? 409 : 503).json({
      message: codigo === 'kill_switch' ? 'Conversas QR está desligado pelo kill-switch.' : 'Não foi possível iniciar a conexão QR.',
      codigo,
      conector: await qrRuntime.statusPublico({ incluirQr: true }),
    });
  }
});
router.post('/qr/desconectar', verifyToken, verificarEmpresa, async (req, res) => {
  const c = await contexto(req);
  if (!c.superAdmin) return res.status(403).json({ message: 'Só o super-admin desconecta o número de suporte.' });
  const apagarSessao = req.body?.apagar_sessao !== false;
  try { return res.json({ conector: await qrRuntime.desconectar({ apagarSessao }) }); }
  catch (e) { return res.status(e.codigo === 'outra_instancia' ? 409 : 503).json({ message: 'Não foi possível desconectar agora.', codigo: e.codigo || 'erro_conector' }); }
});
router.put('/qr/habilitado', verifyToken, verificarEmpresa, async (req, res) => {
  const c = await contexto(req);
  if (!c.superAdmin) return res.status(403).json({ message: 'Só o super-admin altera o kill-switch.' });
  try {
    return res.json({ conector: await qrRuntime.definirHabilitado(req.body?.habilitado === true, c.uid) });
  } catch {
    return res.status(503).json({ message: 'Kill-switch indisponível. Confira a migration 117.' });
  }
});
router.get('/qr/quarentena', verifyToken, verificarEmpresa, async (req, res) => {
  const c = await contexto(req);
  if (!c.superAdmin) return res.status(403).json({ message: 'Permissão insuficiente.' });
  const { data, error } = await supabase.from('conversa_quarentena')
    .select('id,empresa_id,contato_usuario_id,telefone_mascarado,corpo,tipo,status,motivo,recebido_em')
    .eq('status', 'quarentena').order('recebido_em', { ascending: false }).limit(100);
  if (error) return res.status(ausente(error) ? 503 : 500).json({ message: 'Quarentena indisponível.' });
  return res.json({ quarentena: data || [] });
});
router.put('/admin/servico/:empresaId', verifyToken, verificarEmpresa, async (req, res) => {
  const c = await contexto(req); if (!c.superAdmin) return res.status(403).json({ message: 'Só o super-admin ativa o serviço.' });
  if (String(req.body?.status || '') !== 'nao_contratado') return res.status(409).json({ message: 'Conversas de empresa entram na VPS futura.', codigo: 'cliente_futuro_vps' });
  const status = String(req.body?.status || '');
  if (!['nao_contratado', 'teste', 'ativo', 'suspenso'].includes(status)) return res.status(422).json({ message: 'Status inválido.' });
  const payload = { empresa_id: req.params.empresaId, status, limite_usuarios: Math.max(0, Number(req.body?.limite_usuarios) || 0),
    limite_numeros: Math.max(0, Number(req.body?.limite_numeros) || 0), limite_mensagens_dia: Math.max(0, Number(req.body?.limite_mensagens_dia) || 0),
    motivo: String(req.body?.motivo || '').slice(0, 500) || null, ativado_por: c.uid, atualizado_em: new Date().toISOString() };
  const { data, error } = await supabase.from('conversa_servico_empresa').upsert(payload, { onConflict: 'empresa_id' }).select('*').single();
  if (error) return res.status(ausente(error) ? 503 : 500).json({ message: ausente(error) ? 'Conversas aguardando migration 116.' : 'Erro ao atualizar serviço.' });
  await supabase.from('conversa_eventos').insert({ empresa_id: req.params.empresaId, tipo: 'servico_atualizado', ator_id: c.uid, detalhe: { status, motivo: payload.motivo } }).then(() => {}, () => {});
  return res.json({ servico: data });
});
router.get('/admin/campanhas', verifyToken, verificarEmpresa, async (req, res) => {
  const c = await contexto(req); if (!c.campanhas) return res.status(403).json({ message: 'Permissão insuficiente.' });
  const { data, error } = await supabase.from('conversa_campanhas').select('*').order('criado_em', { ascending: false }).limit(100);
  if (error) return res.status(ausente(error) ? 503 : 500).json({ message: 'Campanhas indisponíveis.' });
  return res.json({ campanhas: data || [] });
});
router.post('/admin/campanhas', verifyToken, verificarEmpresa, async (req, res) => {
  const c = await contexto(req); if (!c.campanhas) return res.status(403).json({ message: 'Permissão insuficiente.' });
  return res.status(409).json({ message: 'Campanhas entram na VPS futura.', codigo: 'campanha_futura_vps' });
  const nome = String(req.body?.nome || '').trim(); const corpo = String(req.body?.corpo || '').trim();
  if (!nome || !corpo) return res.status(422).json({ message: 'Informe nome e texto da campanha.' });
  const { data, error } = await supabase.from('conversa_campanhas').insert({ nome, titulo: String(req.body?.titulo || '').slice(0, 160) || null, corpo,
    card: req.body?.card || {}, segmento: req.body?.segmento || {}, status: 'rascunho',
    limite_dia: Math.min(500, Math.max(0, Number(req.body?.limite_dia) || 0)), intervalo_segundos: Math.max(10, Number(req.body?.intervalo_segundos) || 60),
    agendada_para: req.body?.agendada_para || null, criada_por: c.uid }).select('*').single();
  if (error) return res.status(ausente(error) ? 503 : 500).json({ message: 'Erro ao criar campanha.' });
  return res.status(201).json({ campanha: data, aviso: 'Rascunho criado. Nenhum disparo foi feito.' });
});
router.post('/admin/campanhas/:id/:acao', verifyToken, verificarEmpresa, async (req, res) => {
  const c = await contexto(req); if (!c.campanhas) return res.status(403).json({ message: 'Permissão insuficiente.' });
  if (req.params.acao !== 'cancelar') return res.status(409).json({ message: 'Campanhas entram na VPS futura.', codigo: 'campanha_futura_vps' });
  const mapa = { aprovar: 'aprovada', agendar: 'agendada', pausar: 'pausada', cancelar: 'cancelada' };
  const status = mapa[req.params.acao]; if (!status) return res.status(422).json({ message: 'Ação inválida.' });
  const patch = { status, atualizado_em: new Date().toISOString() };
  if (status === 'aprovada') { patch.aprovada_por = c.uid; patch.aprovada_em = new Date().toISOString(); }
  if (status === 'agendada' && req.body?.agendada_para) patch.agendada_para = req.body.agendada_para;
  const { data, error } = await supabase.from('conversa_campanhas').update(patch).eq('id', req.params.id).select('*').single();
  if (error) return res.status(500).json({ message: 'Erro ao atualizar campanha.' });
  return res.json({ campanha: data, aviso: 'Estado atualizado. Disparo real exige conector conectado e fila aprovada.' });
});
// Webhook externo legado/futuro (VPS): HMAC obrigatorio, fail-closed.
// No piloto embutido, recebimento entra direto pelo runtime Baileys.
router.post('/connector/webhook', async (req, res) => {
  const segredo = process.env.CONVERSAS_CONNECTOR_SECRET || '';
  const assinatura = String(req.headers['x-conversas-signature'] || '');
  const esperado = segredo ? crypto.createHmac('sha256', segredo).update(JSON.stringify(req.body || {})).digest('hex') : '';
  if (!segredo || assinatura.length !== esperado.length || !crypto.timingSafeEqual(Buffer.from(assinatura), Buffer.from(esperado))) return res.status(401).json({ message: 'Assinatura inválida.' });
  return res.status(202).json({ recebido: true, processado: false, codigo: 'conector_em_preparacao' });
});
module.exports = router;
