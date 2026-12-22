'use strict';

// GET /dashboard/metricas-painel — números dos cards do Meu painel.
// Quem chega aqui já passou por tickets.view_all (super-admin/analistas).
// Escopo idêntico ao da fila de tickets e ao da operação:
// - chamados: super/Sênior (view_team) todos; Pleno (view_new) dele +
//   novos sem responsável; Júnior só os dele;
// - fretes/motoristas: plataforma para o super-admin; empresa vinculada
//   para o analista (sem empresa, zeros honestos nessa parte).
// Só contagens: nenhum dado pessoal sai daqui.

const supabase = require('../config/supabase');
const { ensureEffective } = require('../middlewares/requirePermission');
const { calcularMetricasPainel } = require('../services/dashboard/dashboardMetricasService');

const PAGINA = 1000;

async function buscarTudo(montarQuery) {
  const linhas = [];
  for (let inicio = 0; ; inicio += PAGINA) {
    const { data, error } = await montarQuery().range(inicio, inicio + PAGINA - 1);
    if (error) throw error;
    linhas.push(...(data || []));
    if (!data || data.length < PAGINA) return linhas;
  }
}

const obterMetricas = async (req, res) => {
  try {
    const superAdmin = req.user.is_super_admin === true;
    const uid = req.user.uid || req.user.id;
    let viewNew = superAdmin;
    let viewTeam = superAdmin;
    if (!superAdmin) {
      const eff = await ensureEffective(req);
      const p = eff?.permissions || {};
      viewTeam = p['tickets.view_team'] === true;
      viewNew = viewTeam || p['tickets.view_new'] === true;
    }
    // Modo de trabalho (?empresa_id=, só super-admin via verificarEmpresa):
    // as métricas são da empresa assumida, não da plataforma inteira.
    const empresaContexto = superAdmin && req.impersonating === true ? (req.empresa_id || null) : null;
    const empresaId = empresaContexto || (superAdmin ? null : (req.empresa_id || null));

    const ticketsPromise = buscarTudo(() => {
      let query = supabase.from('support_tickets')
        .select('status, responsavel_id, criado_em, resolucao_ate, pausado_em, pausa_acumulada_min, contexto')
        .not('status', 'in', '("resolvido","fechado")')
        .order('criado_em', { ascending: true });
      if (empresaContexto) query = query.eq('empresa_id', empresaContexto);
      if (!superAdmin && !viewTeam) {
        query = viewNew
          ? query.or(`responsavel_id.is.null,responsavel_id.eq.${uid}`)
          : query.eq('responsavel_id', uid);
      }
      return query;
    });

    // Frete ativo é status 'ativo' (pendente ainda não é viagem nem
    // empresa "com frete ativo"). Empresa é a do frete, não a do
    // motorista: parceiro rodando para outra empresa conta para ela.
    const fretesPromise = (!superAdmin && !empresaId)
      ? Promise.resolve([])
      : buscarTudo(() => {
        let query = supabase.from('fretes')
          .select('motorista_id, empresa_id')
          .eq('status', 'ativo')
          .order('id', { ascending: true });
        if (empresaId) query = query.eq('empresa_id', empresaId);
        return query;
      });

    // Bloqueados é o total no escopo, não só quem está em viagem.
    const bloqueadosPromise = (!superAdmin && !empresaId)
      ? Promise.resolve(0)
      : (async () => {
        let query = supabase.from('motoristas')
          .select('id', { count: 'exact', head: true })
          .eq('status_cadastro', 'bloqueado');
        if (empresaId) query = query.eq('empresa_id', empresaId);
        const { count, error } = await query;
        if (error) throw error;
        return count || 0;
      })();

    // Incidentes da Saúde: exclusiva do super-admin, mesma janela de
    // 24 h e mesmo status da tela /saude-operacao, para o card do
    // Dashboard bater com o contador "Abertos" de lá. Falha aqui não
    // derruba o painel: vira null (card mostra 0/indisponível).
    const incidentesPromise = (!superAdmin || empresaContexto) ? Promise.resolve(null) : (async () => {
      const desde24h = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
      const { count, error } = await supabase.from('system_incidents')
        .select('id', { count: 'exact', head: true })
        .eq('status', 'aberto')
        .gte('created_at', desde24h);
      return error ? null : (count || 0);
    })().catch(() => null);

    const [tickets, fretesAtivos, motoristasBloqueados, incidentesSaudeAbertos24h] = await Promise.all([
      ticketsPromise, fretesPromise, bloqueadosPromise, incidentesPromise,
    ]);
    return res.json({
      escopo: empresaContexto ? 'empresa' : superAdmin ? 'plataforma' : viewTeam ? 'equipe' : viewNew ? 'minha-fila-e-novos' : 'minha-fila',
      metricas: calcularMetricasPainel({ tickets, fretesAtivos, motoristasBloqueados, incidentesSaudeAbertos24h }),
    });
  } catch (error) {
    console.error('[dashboardMetricasController] erro:', error?.message || error);
    return res.status(500).json({ message: 'Erro ao carregar as métricas do painel.' });
  }
};

module.exports = { obterMetricas };
