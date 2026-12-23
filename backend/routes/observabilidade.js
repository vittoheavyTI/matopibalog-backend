'use strict';

// Painel Saúde da Operação (Observabilidade Fase 1) — EXCLUSIVO do
// super-admin (dono da plataforma), por decisão do Jordão (2026-12-13):
// gestor/administrador da empresa não vê no menu, não abre a rota e a API
// responde 403. Com impersonação de empresa, o escopo cai para ela.
// Resolver/reabrir passa pela auditoria global (§12) e notifica super-admins (§14).

const express = require('express');
const router = express.Router();
const { verifyToken } = require('../middlewares/auth');
const { verificarEmpresa } = require('../middlewares/tenant');
const supabase = require('../config/supabase');
const { registrarIncidente, destinatariosAlerta, agruparIncidentes, sugestaoDe, somenteSuperAdmin } = require('../services/observabilidadeService');
const { habilitado: emailHabilitado } = require('../services/emailService');
const { agruparEventosAuth, registrarEventoAuth, reenviarConfirmacaoPara, liberarConfirmacao } = require('../services/authMonitorService');
const { JANELAS_MS, normalizarJanela, agregarOfertas, agregarRotas } = require('../services/metricasService');

router.use(verifyToken, verificarEmpresa, somenteSuperAdmin);

function escopoEmpresa(req) {
  // Super-admin sem impersonação vê a plataforma inteira; impersonando uma
  // empresa (?empresa_id= resolvido por verificarEmpresa), vê só ela.
  if (req.user?.is_super_admin === true && !req.impersonating) return null;
  return req.empresa_id || null;
}

async function checarTabela(tabela, coluna = 'id') {
  try {
    const { error } = await supabase.from(tabela).select(coluna, { head: true, count: 'exact' }).limit(1);
    return error ? { status: 'erro', detalhe: error.message } : { status: 'ok' };
  } catch (err) {
    return { status: 'erro', detalhe: err.message };
  }
}

router.get('/resumo', async (req, res) => {
  try {
    const empresaId = escopoEmpresa(req);
    const desde24h = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

    let query = supabase
      .from('system_incidents')
      .select('id, severity, kind, status, created_at, alert_status')
      .gte('created_at', desde24h)
      .order('created_at', { ascending: false })
      .limit(500);
    if (empresaId) query = query.eq('empresa_id', empresaId);
    const { data: incidentes, error } = await query;

    const disponivel = !error;
    const lista = incidentes || [];
    const abertos = lista.filter((i) => i.status === 'aberto');
    const porSeveridade = { critica: 0, alta: 0, media: 0 };
    abertos.forEach((i) => { if (porSeveridade[i.severity] != null) porSeveridade[i.severity] += 1; });

    const [banco, notificacoes] = await Promise.all([
      checarTabela('empresas'),
      checarTabela('notificacoes'),
    ]);
    const alertaConfigurado = destinatariosAlerta().length > 0 && emailHabilitado();

    return res.json({
      disponivel,
      ...(disponivel ? {} : { aviso: 'Incidentes indisponíveis — migration 102 aplicada?' }),
      escopo: empresaId ? 'empresa' : 'plataforma',
      servicos: [
        { chave: 'api', rotulo: 'API', status: 'ok', detalhe: 'Respondendo' },
        { chave: 'banco', rotulo: 'Banco de dados', status: banco.status, detalhe: banco.detalhe || 'Consultas respondendo' },
        { chave: 'notificacoes', rotulo: 'Notificações', status: notificacoes.status, detalhe: notificacoes.detalhe || 'Tabela acessível' },
        {
          chave: 'alerta_email',
          rotulo: 'Alerta por e-mail',
          status: alertaConfigurado ? 'ok' : 'atencao',
          detalhe: alertaConfigurado
            ? 'Configurado (destinatários + envio habilitado)'
            : 'Não configurado: defina OBS_ALERT_EMAILS e habilite o envio de e-mail no servidor',
        },
        { chave: 'backup', rotulo: 'Backup', status: 'desconhecido', detalhe: 'Sem sinal automático nesta fase — conferir logs do serviço de backup' },
      ],
      ultimas24h: {
        total: lista.length,
        abertos: abertos.length,
        porSeveridade,
        alertasEnviados: lista.filter((i) => i.alert_status === 'enviado').length,
      },
      atualizadoEm: new Date().toISOString(),
    });
  } catch (err) {
    console.error('[observabilidade:resumo]', err.message || err);
    return res.status(500).json({ message: 'Erro ao carregar a saúde da operação.' });
  }
});

// Métricas reais mínimas (Frente C): agregados somente leitura sobre fontes
// existentes, sem migration nem coleta nova. Chamada/oferta (129), rotas de
// escrita auditadas (092 — só escritas, nunca leitura) e incidentes
// 5xx/lentidão (102 — rabo da distribuição), sempre separados e rotulados.
// Sem PII: colunas mínimas, saída só com contagens/tempos; empresa_id entra
// apenas como filtro quando o escopo é de uma empresa (impersonação).
// Tabela ausente degrada só a sua seção, no padrão de /resumo e /incidentes.
const LIMITES_METRICAS = { chamadas: 5000, ofertas: 5000, auditoria: 10000, incidentes: 2000 };

async function buscarMetricas(tabela, colunas, desde, empresaId, limite) {
  try {
    let query = supabase
      .from(tabela)
      .select(colunas)
      .gte('created_at', desde)
      .order('created_at', { ascending: false })
      .limit(limite);
    if (empresaId) query = query.eq('empresa_id', empresaId);
    const { data, error } = await query;
    if (error) return { data: null, error };
    const lista = data || [];
    // Teto atingido = agregado parcial declarado, nunca silencioso.
    return { data: lista, error: null, truncado: lista.length >= limite };
  } catch (err) {
    return { data: null, error: err };
  }
}

router.get('/metricas', async (req, res) => {
  try {
    const empresaId = escopoEmpresa(req);
    const janela = normalizarJanela(req.query.janela);
    const desde = new Date(Date.now() - JANELAS_MS[janela]).toISOString();

    const [chamadas, ofertas, auditoria, incidentes] = await Promise.all([
      buscarMetricas('freight_calls', 'id, status, created_at', desde, empresaId, LIMITES_METRICAS.chamadas),
      buscarMetricas('freight_call_offers', 'call_id, status, created_at, responded_at', desde, empresaId, LIMITES_METRICAS.ofertas),
      buscarMetricas('operator_audit_events', 'method, path, status_code, duration_ms, created_at', desde, empresaId, LIMITES_METRICAS.auditoria),
      buscarMetricas('system_incidents', 'kind, method, path, status_code, duration_ms, created_at', desde, empresaId, LIMITES_METRICAS.incidentes),
    ]);

    const avisos = [];
    let chamada;
    if (chamadas.error || ofertas.error) {
      const aviso = 'Métricas da chamada de frete indisponíveis — migration 129 aplicada?';
      avisos.push(aviso);
      chamada = { disponivel: false, aviso };
    } else {
      const truncado = chamadas.truncado || ofertas.truncado;
      if (truncado) avisos.push('Chamadas/ofertas acima do teto de leitura: agregado parcial da janela.');
      chamada = { disponivel: true, truncado, ...agregarOfertas(ofertas.data, chamadas.data) };
    }

    const rotasAgregadas = agregarRotas(
      auditoria.error ? [] : auditoria.data,
      incidentes.error ? [] : incidentes.data,
    );
    let escritas;
    if (auditoria.error) {
      const aviso = 'Métricas de rotas de escrita indisponíveis — migration 092 aplicada?';
      avisos.push(aviso);
      escritas = { disponivel: false, aviso, itens: [] };
    } else {
      if (auditoria.truncado) avisos.push('Auditoria de escritas acima do teto de leitura: agregado parcial da janela.');
      escritas = { disponivel: true, truncado: auditoria.truncado, itens: rotasAgregadas.escritas };
    }
    let incidentesSecao;
    if (incidentes.error) {
      const aviso = 'Incidentes por rota indisponíveis — migration 102 aplicada?';
      avisos.push(aviso);
      incidentesSecao = { disponivel: false, aviso, itens: [] };
    } else {
      if (incidentes.truncado) avisos.push('Incidentes acima do teto de leitura: agregado parcial da janela.');
      incidentesSecao = { disponivel: true, truncado: incidentes.truncado, itens: rotasAgregadas.incidentes };
    }

    return res.json({
      disponivel: chamada.disponivel || escritas.disponivel || incidentesSecao.disponivel,
      escopo: empresaId ? 'empresa' : 'plataforma',
      janela,
      desde,
      geradoEm: new Date().toISOString(),
      chamada,
      rotas: { escritas, incidentes: incidentesSecao },
      avisos,
    });
  } catch (err) {
    console.error('[observabilidade:metricas]', err.message || err);
    return res.status(500).json({ message: 'Erro ao carregar as métricas da operação.' });
  }
});

router.get('/incidentes', async (req, res) => {
  try {
    const empresaId = escopoEmpresa(req);
    const status = ['aberto', 'resolvido'].includes(req.query.status) ? req.query.status : null;
    const limite = Math.min(500, Math.max(1, Number(req.query.limite) || 500));
    let query = supabase
      .from('system_incidents')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(limite);
    if (empresaId) query = query.eq('empresa_id', empresaId);
    if (status) query = query.eq('status', status);
    const { data, error } = await query;
    if (error) {
      return res.json({ disponivel: false, aviso: 'Incidentes indisponíveis — migration 102 aplicada?', incidentes: [] });
    }
    return res.json({ disponivel: true, incidentes: agruparIncidentes(data || []), total_bruto: (data || []).length });
  } catch (err) {
    console.error('[observabilidade:incidentes]', err.message || err);
    return res.status(500).json({ message: 'Erro ao listar incidentes.' });
  }
});


// Detalhe completo do incidente (clique na lista): empresa, usuário,
// correlação, ocorrências do mesmo fingerprint e sugestão de ação.
router.get('/incidentes/:id', async (req, res) => {
  try {
    const empresaId = escopoEmpresa(req);
    let busca = supabase.from('system_incidents').select('*').eq('id', req.params.id);
    if (empresaId) busca = busca.eq('empresa_id', empresaId);
    const { data: inc, error } = await busca.single();
    if (error || !inc) return res.status(404).json({ message: 'Incidente não encontrado.' });

    let ocorrenciasQuery = supabase.from('system_incidents').select('*')
      .eq('fingerprint', inc.fingerprint).order('created_at', { ascending: false }).limit(100);
    if (empresaId) ocorrenciasQuery = ocorrenciasQuery.eq('empresa_id', empresaId);
    const { data: ocorrencias } = await ocorrenciasQuery;

    let empresa = null;
    if (inc.empresa_id) {
      const { data } = await supabase.from('empresas').select('*').eq('id', inc.empresa_id).maybeSingle();
      if (data) empresa = { id: data.id, nome: data.nome || data.nome_fantasia || data.razao_social || null };
    }
    let usuario = null;
    if (inc.actor_user_id) {
      const { data } = await supabase.from('usuarios').select('*').eq('id', inc.actor_user_id).maybeSingle();
      if (data) usuario = { id: data.id, nome: data.nome || data.name || null, email: data.email || null, tipo: data.tipo || null };
    }
    const lista = ocorrencias || [inc];
    return res.json({
      incidente: inc,
      empresa,
      usuario,
      ocorrencias: lista,
      total_ocorrencias: lista.length,
      primeira_em: lista[lista.length - 1]?.created_at || inc.created_at,
      ultima_em: lista[0]?.created_at || inc.created_at,
      sugestao: sugestaoDe(inc, lista.length),
    });
  } catch (err) {
    console.error('[observabilidade:detalhe]', err.message || err);
    return res.status(500).json({ message: 'Erro ao carregar o detalhe do incidente.' });
  }
});

// Resolve/reabre o grupo inteiro (todas as ocorrências do fingerprint).
router.patch('/incidentes/grupo/:fingerprint', async (req, res) => {
  try {
    const novoStatus = req.body?.status;
    if (!['aberto', 'resolvido'].includes(novoStatus)) {
      return res.status(400).json({ message: 'Status inválido. Use aberto ou resolvido.' });
    }
    const empresaId = escopoEmpresa(req);
    const patch = novoStatus === 'resolvido'
      ? { status: 'resolvido', resolved_at: new Date().toISOString(), resolved_by: req.user?.uid || null }
      : { status: 'aberto', resolved_at: null, resolved_by: null };
    let query = supabase.from('system_incidents').update(patch)
      .eq('fingerprint', req.params.fingerprint)
      .eq('status', novoStatus === 'resolvido' ? 'aberto' : 'resolvido')
      .select('id, empresa_id');
    if (empresaId) query = query.eq('empresa_id', empresaId);
    const { data, error } = await query;
    if (error) throw error;
    req.auditContext = {
      entityType: 'system_incident', entityId: req.params.fingerprint,
      action: novoStatus === 'resolvido' ? 'incident_group_resolved' : 'incident_group_reopened',
      after: { status: novoStatus, afetados: (data || []).length },
      empresaId: empresaId || (data && data[0]?.empresa_id) || null,
    };
    return res.json({ afetados: (data || []).length, status: novoStatus });
  } catch (err) {
    console.error('[observabilidade:grupo]', err.message || err);
    return res.status(500).json({ message: 'Erro ao atualizar o grupo de incidentes.' });
  }
});

router.patch('/incidentes/:id', async (req, res) => {
  try {
    const novoStatus = req.body?.status;
    if (!['aberto', 'resolvido'].includes(novoStatus)) {
      return res.status(400).json({ message: 'Status inválido. Use aberto ou resolvido.' });
    }
    const empresaId = escopoEmpresa(req);
    let busca = supabase.from('system_incidents').select('*').eq('id', req.params.id);
    if (empresaId) busca = busca.eq('empresa_id', empresaId);
    const { data: atual, error: erroBusca } = await busca.single();
    if (erroBusca || !atual) return res.status(404).json({ message: 'Incidente não encontrado.' });

    const patch = novoStatus === 'resolvido'
      ? { status: 'resolvido', resolved_at: new Date().toISOString(), resolved_by: req.user?.uid || null }
      : { status: 'aberto', resolved_at: null, resolved_by: null };
    const { data, error } = await supabase
      .from('system_incidents')
      .update(patch)
      .eq('id', req.params.id)
      .select('*')
      .single();
    if (error) throw error;

    req.auditContext = {
      entityType: 'system_incident',
      entityId: req.params.id,
      action: novoStatus === 'resolvido' ? 'incident_resolved' : 'incident_reopened',
      before: { status: atual.status },
      after: { status: novoStatus },
      empresaId: atual.empresa_id,
    };

    try {
      // Só super-admins (a página é exclusiva deles), exceto quem resolveu.
      const { criarParaUsuario } = require('../services/notificacaoService');
      const { data: supers } = await supabase.from('usuarios').select('id')
        .eq('is_super_admin', true).eq('status', 'ativo').limit(20);
      for (const u of supers || []) {
        if (u.id === req.user?.uid) continue;
        await criarParaUsuario(u.id, {
          empresa_id: atual.empresa_id || null,
          titulo: novoStatus === 'resolvido' ? 'Incidente resolvido' : 'Incidente reaberto',
          mensagem: `${atual.method || ''} ${atual.path || atual.kind} — ${atual.message}`.slice(0, 300),
          tipo: 'sistema',
          entidade_tipo: 'system_incident', entidade_id: atual.id,
          metadata: { link: '/saude-operacao', modulo: 'observabilidade' },
        });
      }
    } catch (_) { /* notificação é best-effort */ }

    return res.json({ incidente: data });
  } catch (err) {
    console.error('[observabilidade:patch]', err.message || err);
    return res.status(500).json({ message: 'Erro ao atualizar o incidente.' });
  }
});

// Incidente de teste (só super-admin): prova coleta + painel + alerta com
// dados de teste, sem esperar um erro real. Critério de pronto da Fase 1.
router.post('/teste', async (req, res) => {
  if (req.user?.is_super_admin !== true) {
    return res.status(403).json({ message: 'Somente o super-admin pode gerar incidente de teste.' });
  }
  const resultado = await registrarIncidente({
    kind: 'teste',
    method: 'POST',
    path: '/observabilidade/teste',
    statusCode: 500,
    empresaId: req.impersonating ? req.empresa_id : null,
    actorUserId: req.user?.uid || null,
    message: 'Incidente de teste da observabilidade (Fase 1) — pode resolver.',
  });
  req.auditContext = { entityType: 'system_incident', entityId: resultado.id || null, action: 'incident_test_created' };
  return res.status(resultado.registrado ? 201 : 503).json({
    registrado: resultado.registrado,
    id: resultado.id || null,
    alert_status: resultado.incidente.alert_status,
    alert_detail: resultado.incidente.alert_detail || null,
    ...(resultado.registrado ? {} : { message: 'Incidente não registrado — migration 102 aplicada?' }),
  });
});

// Monitoramento de autenticação: cadastro pendente de confirmação, login
// barrado/falho e reenvios — fila do super-admin para contatar e liberar.
// Contato (nome/e-mail/telefone) vem de usuarios e só sai nesta rota
// somenteSuperAdmin; cliente/gestor nunca vê evento de outra conta.
router.get('/auth-monitoramento', async (req, res) => {
  try {
    if (req.user?.is_super_admin !== true) {
      return res.status(403).json({ message: 'Monitoramento de autenticação é exclusivo do super-admin.' });
    }
    const status = ['aberto', 'contatado', 'resolvido', 'todos'].includes(req.query.status) ? req.query.status : 'aberto';
    let query = supabase.from('auth_monitor_events').select('*')
      .order('created_at', { ascending: false }).limit(500);
    if (status !== 'todos') query = query.eq('status', status);
    const { data, error } = await query;
    if (error) {
      return res.json({ disponivel: false, aviso: 'Monitoramento de autenticação indisponível — migration 112 aplicada?', eventos: [], resumo: null });
    }
    const eventos = agruparEventosAuth(data || []);
    const usuarioIds = [...new Set(eventos.map((e) => e.usuario_id).filter(Boolean))];
    const contatos = new Map();
    if (usuarioIds.length) {
      const { data: usuarios } = await supabase.from('usuarios')
        .select('id, nome, email, telefone, tipo, empresa_id').in('id', usuarioIds);
      (usuarios || []).forEach((u) => contatos.set(u.id, u));
    }
    const empresaIds = [...new Set(eventos.map((e) => e.empresa_id).filter(Boolean))];
    const empresas = new Map();
    if (empresaIds.length) {
      const { data: rows } = await supabase.from('empresas').select('id, nome, tipo').in('id', empresaIds);
      (rows || []).forEach((e) => empresas.set(e.id, e));
    }
    const lista = eventos.map((e) => ({
      ...e,
      contato: e.usuario_id ? (contatos.get(e.usuario_id) || null) : null,
      empresa: e.empresa_id ? (empresas.get(e.empresa_id) || null) : null,
    }));
    const desde24h = Date.now() - 24 * 60 * 60 * 1000;
    const recentes = (data || []).filter((e) => new Date(e.created_at).getTime() >= desde24h);
    return res.json({
      disponivel: true,
      eventos: lista,
      total_bruto: (data || []).length,
      resumo: {
        pendentesConfirmacao: lista.filter((e) => e.status === 'aberto'
          && ['cadastro_pendente_confirmacao', 'login_email_nao_confirmado'].includes(e.tipo)).length,
        falhasLogin24h: recentes.filter((e) => e.tipo === 'login_falha').length,
        eventos24h: recentes.length,
      },
    });
  } catch (err) {
    console.error('[observabilidade:auth-monitoramento]', err.message || err);
    return res.status(500).json({ message: 'Erro ao carregar o monitoramento de autenticação.' });
  }
});

async function buscarEventoAuth(req, res) {
  if (req.user?.is_super_admin !== true) {
    res.status(403).json({ message: 'Monitoramento de autenticação é exclusivo do super-admin.' });
    return null;
  }
  const { data, error } = await supabase.from('auth_monitor_events')
    .select('*').eq('id', req.params.id).maybeSingle();
  if (error || !data) {
    res.status(404).json({ message: 'Evento não encontrado.' });
    return null;
  }
  return data;
}

// Marca o grupo inteiro (mesma pessoa/tipo) como contatado/resolvido/aberto.
router.patch('/auth-monitoramento/:id', async (req, res) => {
  try {
    const atual = await buscarEventoAuth(req, res);
    if (!atual) return;
    const novo = req.body?.status;
    if (!['aberto', 'contatado', 'resolvido'].includes(novo)) {
      return res.status(400).json({ message: 'Status inválido. Use aberto, contatado ou resolvido.' });
    }
    const patch = novo === 'resolvido'
      ? { status: novo, resolved_at: new Date().toISOString(), resolved_by: req.user?.uid || null }
      : { status: novo, resolved_at: null, resolved_by: null };
    let query = supabase.from('auth_monitor_events').update(patch).eq('tipo', atual.tipo);
    query = atual.email_hash ? query.eq('email_hash', atual.email_hash) : query.eq('id', atual.id);
    const { data, error } = await query.select('id');
    if (error) throw error;
    req.auditContext = {
      entityType: 'auth_monitor_event', entityId: atual.id,
      action: `auth_event_${novo}`, after: { status: novo, afetados: (data || []).length },
      empresaId: atual.empresa_id || null,
    };
    return res.json({ afetados: (data || []).length, status: novo });
  } catch (err) {
    console.error('[observabilidade:auth-patch]', err.message || err);
    return res.status(500).json({ message: 'Erro ao atualizar o evento.' });
  }
});

// Reenvia o link de confirmação para o e-mail do cadastro (servidor decide
// o destino a partir do evento/conta; nada vem do cliente).
router.post('/auth-monitoramento/:id/reenviar-confirmacao', async (req, res) => {
  try {
    const atual = await buscarEventoAuth(req, res);
    if (!atual) return;
    if (!atual.usuario_id) {
      return res.status(422).json({ message: 'Evento sem conta vinculada: não há e-mail de cadastro para reenviar.' });
    }
    const { data: usuario } = await supabase.from('usuarios')
      .select('id, email, empresa_id, tipo, senha_temporaria').eq('id', atual.usuario_id).maybeSingle();
    if (!usuario?.email) return res.status(422).json({ message: 'Conta sem e-mail cadastrado.' });
    const r = await reenviarConfirmacaoPara(usuario.email, { supabase, usuario });
    req.auditContext = {
      entityType: 'auth_monitor_event', entityId: atual.id,
      action: 'auth_confirmacao_reenviada', after: { enviado: r.enviado },
      empresaId: atual.empresa_id || usuario.empresa_id || null,
    };
    if (!r.enviado) return res.status(502).json({ message: `Não foi possível reenviar: ${r.motivo || 'erro de envio'}` });
    return res.json({
      enviado: true,
      message: r.canal === 'codigo'
        ? 'Código de validação de 6 números reenviado para o e-mail do cadastro.'
        : 'Link de confirmação reenviado para o e-mail do cadastro.',
    });
  } catch (err) {
    console.error('[observabilidade:auth-reenviar]', err.message || err);
    return res.status(500).json({ message: 'Erro ao reenviar a confirmação.' });
  }
});

// Liberação manual: confirma o e-mail no Auth após contato/conferência.
// Exige motivo, resolve o grupo e fica auditada — nunca automática.
router.post('/auth-monitoramento/:id/liberar', async (req, res) => {
  try {
    const atual = await buscarEventoAuth(req, res);
    if (!atual) return;
    const motivo = String(req.body?.motivo || '').trim();
    if (motivo.length < 5) {
      return res.status(400).json({ message: 'Informe o motivo da liberação (contato e conferência realizados).' });
    }
    if (!atual.usuario_id) {
      return res.status(422).json({ message: 'Evento sem conta vinculada: não há conta para liberar.' });
    }
    const r = await liberarConfirmacao(atual.usuario_id, { supabase });
    if (!r.liberado) return res.status(502).json({ message: `Não foi possível liberar: ${r.motivo || 'erro no Auth'}` });
    let query = supabase.from('auth_monitor_events')
      .update({ status: 'resolvido', resolved_at: new Date().toISOString(), resolved_by: req.user?.uid || null })
      .eq('tipo', atual.tipo);
    query = atual.email_hash ? query.eq('email_hash', atual.email_hash) : query.eq('id', atual.id);
    await query;
    registrarEventoAuth({
      supabase,
      tipo: 'confirmacao_liberada_manual',
      usuarioId: atual.usuario_id,
      empresaId: atual.empresa_id,
      clientType: 'web',
      detalhe: `Liberação manual pelo super-admin: ${motivo.slice(0, 200)}`,
      req,
    }).catch(() => {});
    req.auditContext = {
      entityType: 'auth_monitor_event', entityId: atual.id,
      action: 'auth_confirmacao_liberada_manual',
      after: { usuario_id: atual.usuario_id, motivo: motivo.slice(0, 200) },
      empresaId: atual.empresa_id || null,
    };
    return res.json({ liberado: true, message: 'Conta liberada: e-mail confirmado manualmente.' });
  } catch (err) {
    console.error('[observabilidade:auth-liberar]', err.message || err);
    return res.status(500).json({ message: 'Erro ao liberar a conta.' });
  }
});

module.exports = router;
