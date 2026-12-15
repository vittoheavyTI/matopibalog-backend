const supabase = require('../config/supabase');
const { filtrarNotificacoesVisiveis } = require('../services/observabilidadeService');
const {
  resolverEscopoFiltro, filtrarNotificacoes, agruparNotificacoes, contarGruposNaoLidos,
} = require('../services/notificacaoEscopo');

const COLUNAS = 'id, usuario_id, empresa_id, tipo, titulo, mensagem, referencia_tipo, referencia_id, lida, metadata, created_at, read_at';

async function resolverEscopoNotificacoes(req) {
  if (req.user?.is_super_admin === true && req.impersonating && req.empresa_id) {
    const { data: admins, error } = await supabase
      .from('usuarios')
      .select('id')
      .eq('empresa_id', req.empresa_id)
      .eq('tipo', 'admin')
      .eq('status', 'ativo');

    if (error) throw error;

    return {
      tipo: 'empresa_admins',
      empresaId: req.empresa_id,
      usuarioIds: (admins || []).map((admin) => admin.id).filter(Boolean),
    };
  }

  return {
    tipo: 'usuario',
    usuarioId: req.user.uid,
  };
}

function aplicarEscopoNotificacoes(query, escopo) {
  if (escopo.tipo === 'empresa_admins') {
    return query
      .eq('empresa_id', escopo.empresaId)
      .in('usuario_id', escopo.usuarioIds);
  }

  return query.eq('usuario_id', escopo.usuarioId);
}

function parseFiltroLida(valor) {
  if (valor === undefined) return null;
  if (valor === 'true' || valor === true) return true;
  if (valor === 'false' || valor === false) return false;
  return undefined;
}

exports.getAll = async (req, res) => {
  const filtroLida = parseFiltroLida(req.query.lida);
  if (filtroLida === undefined) {
    return res.status(400).json({ message: 'Filtro lida deve ser true ou false.' });
  }

  const limiteInformado = Number.parseInt(req.query.limite, 10);
  const limite = Number.isFinite(limiteInformado)
    ? Math.min(Math.max(limiteInformado, 1), 100)
    : 50;

  try {
    const escopo = await resolverEscopoNotificacoes(req);
    if (escopo.tipo === 'empresa_admins' && escopo.usuarioIds.length === 0) {
      return res.status(200).json([]);
    }

    // Escopo da caixa (2026-12-14): super-admin na própria conta vê só
    // plataforma/escalonado/SLA por padrão (?escopo=operacional|todos
    // resgata o resto, nada é apagado); impersonando, vê o feed agrupado da
    // empresa; cliente/motorista vê só o dele. Incidente de Saúde nunca
    // aparece para cliente/gestor nem no feed impersonado.
    const impersonando = escopo.tipo === 'empresa_admins';
    const escopoFiltro = resolverEscopoFiltro({
      isSuperAdmin: req.user?.is_super_admin === true,
      impersonando,
      escopoInformado: req.query.escopo,
    });
    if (escopoFiltro === null) {
      return res.status(400).json({ message: 'Filtro escopo deve ser plataforma, operacional, empresa ou todos.' });
    }
    const veIncidente = req.user?.is_super_admin === true && !impersonando;
    // Janela maior que o limite: filtro/agrupamento acontecem antes do corte,
    // senão operacional legado ocuparia a página e esconderia a plataforma.
    const janela = Math.min(500, Math.max(limite * 5, 100));
    let query = aplicarEscopoNotificacoes(supabase
      .from('notificacoes')
      .select(COLUNAS), escopo)
      .order('created_at', { ascending: false })
      .limit(janela);

    if (filtroLida !== null) query = query.eq('lida', filtroLida);

    const { data, error } = await query;
    if (error) throw error;
    const visiveis = filtrarNotificacoesVisiveis(data || [], { isSuperAdmin: veIncidente });
    const filtradas = filtrarNotificacoes(visiveis, {
      escopo: escopoFiltro, tipo: req.query.tipo || null, q: req.query.q || null,
    });
    return res.status(200).json(agruparNotificacoes(filtradas).slice(0, limite));
  } catch (error) {
    console.error('[notificacoesController.getAll] Falha', { erro: error?.message || String(error) });
    return res.status(500).json({ message: 'Erro ao buscar notificacoes.' });
  }
};

exports.contarNaoLidas = async (req, res) => {
  try {
    const escopo = await resolverEscopoNotificacoes(req);
    if (escopo.tipo === 'empresa_admins' && escopo.usuarioIds.length === 0) {
      return res.status(200).json({ count: 0 });
    }

    // Mesmo escopo da listagem: o sino do super-admin não infla com
    // operacional de cliente nem com o mesmo evento repetido por admin.
    const impersonando = escopo.tipo === 'empresa_admins';
    const escopoFiltro = resolverEscopoFiltro({
      isSuperAdmin: req.user?.is_super_admin === true,
      impersonando,
      escopoInformado: req.query.escopo,
    });
    if (escopoFiltro === null) {
      return res.status(400).json({ message: 'Filtro escopo deve ser plataforma, operacional, empresa ou todos.' });
    }
    const veIncidente = req.user?.is_super_admin === true && !impersonando;
    const { data, error } = await aplicarEscopoNotificacoes(supabase
      .from('notificacoes')
      .select('id, empresa_id, tipo, titulo, mensagem, referencia_tipo, referencia_id, lida, metadata, created_at'), escopo)
      .eq('lida', false)
      .limit(1000);
    if (error) throw error;
    const visiveis = filtrarNotificacoesVisiveis(data || [], { isSuperAdmin: veIncidente });
    const filtradas = filtrarNotificacoes(visiveis, {
      escopo: escopoFiltro, tipo: req.query.tipo || null, q: req.query.q || null,
    });
    return res.status(200).json({ count: contarGruposNaoLidos(filtradas) });
  } catch (error) {
    console.error('[notificacoesController.contarNaoLidas] Falha', { erro: error?.message || String(error) });
    return res.status(500).json({ message: 'Erro ao contar notificacoes.' });
  }
};

exports.marcarLida = async (req, res) => {
  try {
    const agora = new Date().toISOString();
    // Lê primeiro (só do próprio usuário) para saber se é um grupo de
    // observabilidade: marcar o representante marca o grupo inteiro do
    // mesmo fingerprint, senão as janelas antigas nunca zeram no sino.
    const { data: alvo, error: erroBusca } = await supabase
      .from('notificacoes')
      .select('id, metadata')
      .eq('id', req.params.id)
      .eq('usuario_id', req.user.uid)
      .maybeSingle();
    if (erroBusca) throw erroBusca;
    if (!alvo) return res.status(404).json({ message: 'Notificação não encontrada.' });

    const meta = alvo.metadata && typeof alvo.metadata === 'object' ? alvo.metadata : {};
    let query = supabase
      .from('notificacoes')
      .update({ lida: true, read_at: agora })
      .eq('usuario_id', req.user.uid);
    if (meta.modulo === 'observabilidade' && meta.fingerprint) {
      query = query.eq('metadata->>modulo', 'observabilidade')
        .eq('metadata->>fingerprint', meta.fingerprint)
        .eq('lida', false);
    } else {
      query = query.eq('id', req.params.id);
    }
    const { data, error } = await query
      .select('id, lida, read_at')
      .maybeSingle();
    if (error) throw error;
    return res.status(200).json(data || { id: alvo.id, lida: true, read_at: agora });
  } catch (error) {
    console.error('[notificacoesController.marcarLida] Falha', { erro: error?.message || String(error) });
    return res.status(500).json({ message: 'Erro ao marcar notificação.' });
  }
};

exports.marcarTodasLidas = async (req, res) => {
  try {
    const { error } = await supabase
      .from('notificacoes')
      .update({ lida: true, read_at: new Date().toISOString() })
      .eq('usuario_id', req.user.uid)
      .eq('lida', false);
    if (error) throw error;
    return res.status(200).json({ message: 'Todas as notificacoes foram marcadas como lidas.' });
  } catch (error) {
    console.error('[notificacoesController.marcarTodasLidas] Falha', { erro: error?.message || String(error) });
    return res.status(500).json({ message: 'Erro ao marcar notificacoes.' });
  }
};
