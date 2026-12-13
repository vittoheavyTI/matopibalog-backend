'use strict';

// Layout do Dashboard (pessoal + modelo da empresa, migration 095).
// Pessoal: o próprio usuário grava o seu. Modelo da empresa: só quem tem
// company.settings.manage (Administrador/Gestor/super-admin) — a rota impõe
// a permissão; aqui fica a auditoria (§12, via eventos + middleware global)
// e a notificação aos administradores (§14) quando o modelo muda.

const supabase = require('../config/supabase');
const layout = require('../services/dashboard/dashboardLayoutService');
const notificacaoService = require('../services/notificacaoService');

function responderErro(res, error) {
  if (error instanceof layout.DashboardLayoutError) {
    return res.status(error.status).json({ message: error.message, code: error.code });
  }
  console.error('[dashboardLayoutController] erro:', error?.message || error);
  return res.status(500).json({ message: 'Erro ao processar o layout do painel.' });
}

const contexto = (req) => ({
  empresaId: req.empresa_id,
  usuarioId: req.user?.uid || req.user?.id || null,
  actorId: req.user?.uid || req.user?.id || null,
});

function notificarModeloEmpresa(req, action) {
  notificacaoService.criarParaEmpresa(req.empresa_id, {
    tipo: 'dashboard_modelo_empresa',
    titulo: action === 'removed' ? 'Modelo de painel da empresa removido' : 'Modelo de painel da empresa atualizado',
    mensagem: action === 'removed'
      ? 'O modelo de painel da empresa foi removido; vale o layout pessoal ou o padrão do sistema.'
      : 'O modelo de painel da empresa foi atualizado e vale para quem não tem layout pessoal.',
    entidade_tipo: 'dashboard_layout',
    entidade_id: req.empresa_id,
    dedupe_key: `dashboard_modelo_empresa:${req.empresa_id}:${action}:${Date.now()}`,
    metadata: { link: '/', modulo: 'dashboard', auditoria: 'dashboard_layout_events' },
  }, { permissao: 'company.settings.manage', excluir_usuario_id: req.user?.uid || req.user?.id || null }).catch(() => {});
}

const obterLayout = async (req, res) => {
  try {
    if (!req.empresa_id) return res.json({ available: false, pessoal: null, empresa: null, efetivo: null, fonte: null });
    return res.json(await layout.obterLayout(supabase, contexto(req)));
  } catch (error) {
    return responderErro(res, error);
  }
};

const salvar = (escopo) => async (req, res) => {
  try {
    if (!req.empresa_id) {
      return res.status(422).json({ message: 'Usuário sem empresa vinculada.', code: 'sem_empresa' });
    }
    const salvo = await layout.salvarLayout(supabase, {
      ...contexto(req), escopo, widgets: req.body?.widgets ?? req.body,
    });
    if (escopo === 'empresa') notificarModeloEmpresa(req, 'saved');
    return res.json({ escopo, ...salvo });
  } catch (error) {
    return responderErro(res, error);
  }
};

const remover = (escopo) => async (req, res) => {
  try {
    if (!req.empresa_id) {
      return res.status(422).json({ message: 'Usuário sem empresa vinculada.', code: 'sem_empresa' });
    }
    const resultado = await layout.removerLayout(supabase, { ...contexto(req), escopo });
    if (escopo === 'empresa' && resultado.removed) notificarModeloEmpresa(req, 'removed');
    return res.json({ escopo, ...resultado });
  } catch (error) {
    return responderErro(res, error);
  }
};

module.exports = {
  obterLayout,
  salvarPessoal: salvar('pessoal'),
  salvarEmpresa: salvar('empresa'),
  removerPessoal: remover('pessoal'),
  removerEmpresa: remover('empresa'),
};
