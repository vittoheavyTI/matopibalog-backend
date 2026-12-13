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

module.exports = router;
