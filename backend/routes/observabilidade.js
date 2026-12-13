'use strict';

// Painel Saúde da Operação (Observabilidade Fase 1).
// - Super-admin: vê todos os incidentes e o semáforo da plataforma.
// - Gestor (company.settings.manage): vê só os incidentes da própria empresa.
// Cliente final/operador comum não acessa (403 honesto).
// Resolver/reabrir passa pela auditoria global (§12) e notifica admins (§14).

const express = require('express');
const router = express.Router();
const { verifyToken } = require('../middlewares/auth');
const { verificarEmpresa } = require('../middlewares/tenant');
const { requirePermission } = require('../middlewares/requirePermission');
const supabase = require('../config/supabase');
const { registrarIncidente, destinatariosAlerta } = require('../services/observabilidadeService');
const { habilitado: emailHabilitado } = require('../services/emailService');

router.use(verifyToken, verificarEmpresa, requirePermission('company.settings.manage'));

function escopoEmpresa(req) {
  // Super-admin sem impersonação vê a plataforma inteira; com ?empresa_id=
  // (verificarEmpresa já resolveu) e gestor comum veem só a empresa.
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
    const limite = Math.min(200, Math.max(1, Number(req.query.limite) || 50));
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
    return res.json({ disponivel: true, incidentes: data || [] });
  } catch (err) {
    console.error('[observabilidade:incidentes]', err.message || err);
    return res.status(500).json({ message: 'Erro ao listar incidentes.' });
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

    if (atual.empresa_id) {
      try {
        const { criarParaEmpresa } = require('../services/notificacaoService');
        await criarParaEmpresa(atual.empresa_id, {
          titulo: novoStatus === 'resolvido' ? 'Incidente resolvido' : 'Incidente reaberto',
          mensagem: `${atual.method || ''} ${atual.path || atual.kind} — ${atual.message}`.slice(0, 300),
          tipo: 'sistema',
          metadata: { link: '/saude-operacao', modulo: 'observabilidade' },
        }, { somenteAdmins: true, excluir_usuario_id: req.user?.uid || null });
      } catch (_) { /* notificação é best-effort */ }
    }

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
