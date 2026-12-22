'use strict';
// Fila de aprovação do gestor (launch.approve): fretes com motorista e
// chamadas sem motorista lançados pelo Comercial aguardando decisão.
// Aprovar frete ativa e notifica o motorista; aprovar chamada despacha as
// ofertas; recusar exige motivo e notifica quem lançou. Claim condicional
// (aguardando -> decidida) impede dois gestores decidindo o mesmo item.
const supabase = require('../config/supabase');
const notificacaoService = require('../services/notificacaoService');
const freteEmailFio = require('../services/fretes/freteEmailFioService');
const freightCallService = require('../services/freightCalls/freightCallService');
const {
  ehSchemaAprovacaoAusente, AprovacaoSchemaError,
  mapearItemAprovacaoFrete, mapearItemAprovacaoChamada,
  mapearAcompanhamentoFrete, mapearAcompanhamentoChamada, agruparAcompanhamentoRecentes,
} = require('../services/freights/aprovacaoGestor');

function responderErro(res, error) {
  if (error && typeof error.status === 'number' && error.code) {
    return res.status(error.status).json({ message: error.message, code: error.code });
  }
  if (ehSchemaAprovacaoAusente(error)) {
    const e = new AprovacaoSchemaError();
    return res.status(e.status).json({ message: e.message, code: e.code });
  }
  console.error('[aprovacaoFreteController] erro:', error?.message || error);
  return res.status(500).json({ message: 'Erro ao processar a aprovação do frete.' });
}

async function nomeDoGestor(actorId) {
  if (!actorId) return null;
  try {
    const { data } = await supabase.from('usuarios').select('nome').eq('id', actorId).maybeSingle();
    return data?.nome || null;
  } catch { return null; }
}

// E-mail no fio único do frete/chamada avisando quem lançou da decisão,
// com o nome do gestor. Best-effort.
async function emailDecisao({ empresaId, tipo, id, origem, destino, solicitanteId, aprovado, motivo, observacao, gestorNome }) {
  try {
    const destinatarios = await freteEmailFio.emailsDeUsuarios(supabase, [solicitanteId]);
    await freteEmailFio.enviarPassoFrete({
      supabase, empresaId,
      entidadeTipo: tipo === 'frete' ? 'frete' : 'chamada_frete', entidadeId: id,
      origem, destino, passo: aprovado ? 'aprovado' : 'recusado',
      titulo: aprovado
        ? `Frete aprovado${gestorNome ? ` por ${gestorNome}` : ' pelo gestor'}.`
        : `Frete recusado${gestorNome ? ` por ${gestorNome}` : ' pelo gestor'}.`,
      detalhes: [
        `Rota: ${origem} → ${destino}`,
        observacao ? `Observação do gestor: ${observacao}` : null,
        motivo ? `Motivo da recusa: ${motivo}` : null,
        aprovado ? 'Próximo passo: chamada ao motorista / frete ativo.' : null,
      ],
      destinatarios,
    });
  } catch { /* best-effort */ }
}

// GET /fretes/aprovacoes/pendentes
// Card do gestor com tudo que já está persistido (carga, pontos de coleta,
// equipamento, rota estimada, valores derivados, quem lançou). Coluna
// ainda não migrada não derruba a fila: cai para a seleção básica.
const SELECT_FRETE_RICO = 'id, empresa_id, motorista_id, origem, destino, valor_frete, modalidade_calculo, toneladas, valor_tonelada, valor_km, valor_tonelada_km, quem_recebeu, placa, cliente_contratante, observacao_lancamento, rota_estimativa, data, status, aprovacao_status, aprovacao_solicitada_por, unidade_operacional_id, criado_em, motoristas(placa_veiculo, percentual_comissao, paga_comissao, usuarios(nome))';
const SELECT_FRETE_BASICO = 'id, empresa_id, motorista_id, origem, destino, valor_frete, modalidade_calculo, toneladas, valor_tonelada, data, status, aprovacao_status, aprovacao_solicitada_por, unidade_operacional_id, criado_em, motoristas(usuarios(nome))';
const SELECT_CHAMADA_RICO = 'id, empresa_id, origem, destino, carga_descricao, cliente_contratante, observacao_lancamento, pontos_coleta, equipamento, peso_total_kg, valor_por_caminhao, modalidade_valor, valor_unitario, caminhoes_necessarios, escopo_motoristas, expires_at, created_by, status, aprovacao_status, aprovacao_solicitada_por, aprovacao_validade_minutos, aprovacao_exigir_equipamento, aprovacao_incluir_em_viagem, aprovacao_capacidade_minima_kg, aprovacao_distancia_maxima_km, unidade_operacional_id, created_at';
const SELECT_CHAMADA_BASICO = 'id, empresa_id, origem, destino, carga_descricao, peso_total_kg, valor_por_caminhao, modalidade_valor, valor_unitario, caminhoes_necessarios, status, aprovacao_status, aprovacao_solicitada_por, unidade_operacional_id, created_at';

const SELECT_FRETE_RECENTE = `${SELECT_FRETE_RICO}, aprovacao_decidida_por, aprovacao_decidida_em, aprovacao_observacao, aprovacao_motivo_recusa`;
const SELECT_CHAMADA_RECENTE = `${SELECT_CHAMADA_RICO}, aprovacao_decidida_por, aprovacao_decidida_em, aprovacao_observacao, aprovacao_motivo_recusa`;

async function consultarPendentes(tabela, selectRico, selectBasico, empresaId, ordem) {
  const montar = (select) => supabase.from(tabela).select(select)
    .eq('empresa_id', empresaId).eq('aprovacao_status', 'aguardando')
    .order(ordem, { ascending: false }).limit(100);
  const rico = await montar(selectRico);
  if (!rico.error) return rico;
  if (rico.error.code === 'PGRST204' || rico.error.code === '42703') {
    return montar(selectBasico);
  }
  return rico;
}

// Decisões recentes do gestor (aprovadas/recusadas) com o desfecho:
// estado da chamada, aceitos/aguardando/recusados, motorista/placa e
// frete materializado. Best-effort: falha aqui não derruba a fila.
async function carregarRecentes(empresaId, nomesBase) {
  try {
    // Chamadas buscam janela maior: as tentativas de uma cadeia são
    // agrupadas num card só abaixo, então 20 linhas poderiam virar
    // poucos cards e esconder decisões de outras operações.
    const montar = (tabela, select, limite = 20) => supabase.from(tabela).select(select)
      .eq('empresa_id', empresaId).in('aprovacao_status', ['aprovada', 'recusada'])
      .order('aprovacao_decidida_em', { ascending: false }).limit(limite);
    let [fretesRes, chamadasRes] = await Promise.all([
      montar('fretes', SELECT_FRETE_RECENTE), montar('freight_calls', SELECT_CHAMADA_RECENTE, 60),
    ]);
    if (fretesRes.error?.code === 'PGRST204' || fretesRes.error?.code === '42703'
      || chamadasRes.error?.code === 'PGRST204' || chamadasRes.error?.code === '42703') {
      const semObs = (sel) => sel.replace(', aprovacao_observacao', '');
      [fretesRes, chamadasRes] = await Promise.all([
        montar('fretes', semObs(SELECT_FRETE_RECENTE)), montar('freight_calls', semObs(SELECT_CHAMADA_RECENTE), 60),
      ]);
    }
    if (fretesRes.error || chamadasRes.error) return [];
    const fretes = fretesRes.data || [];
    const chamadas = chamadasRes.data || [];
    let ofertas = [];
    if (chamadas.length) {
      const { data } = await supabase.from('freight_call_offers')
        .select('id, call_id, motorista_id, status, frete_id, responded_at')
        .eq('empresa_id', empresaId).in('call_id', chamadas.map((c) => c.id)).limit(1000);
      ofertas = data || [];
    }
    const motoristaIds = [...new Set(ofertas.map((o) => o.motorista_id).filter(Boolean))];
    const freteIds = [...new Set(ofertas.map((o) => o.frete_id).filter(Boolean))];
    const [motoristasRes, fretesMatRes] = await Promise.all([
      motoristaIds.length
        ? supabase.from('motoristas').select('id, placa_veiculo').in('id', motoristaIds).limit(200)
        : Promise.resolve({ data: [] }),
      freteIds.length
        ? supabase.from('fretes').select('id, status, placa').eq('empresa_id', empresaId).in('id', freteIds).limit(200)
        : Promise.resolve({ data: [] }),
    ]);
    const placasPorMotorista = Object.fromEntries(
      (motoristasRes.data || []).map((m) => [m.id, m.placa_veiculo]));
    const fretesPorId = Object.fromEntries((fretesMatRes.data || []).map((f) => [f.id, f]));
    const idsNomes = [...new Set([
      ...fretes.flatMap((f) => [f.aprovacao_solicitada_por, f.aprovacao_decidida_por]),
      ...chamadas.flatMap((c) => [c.aprovacao_solicitada_por, c.created_by, c.aprovacao_decidida_por]),
      ...motoristaIds,
    ].filter(Boolean))];
    let nomesPorId = { ...nomesBase };
    if (idsNomes.length) {
      const { data: usuarios } = await supabase.from('usuarios')
        .select('id, nome').in('id', idsNomes).limit(300);
      nomesPorId = { ...nomesPorId, ...Object.fromEntries((usuarios || []).map((u) => [u.id, u.nome])) };
    }
    const ofertasPorChamada = new Map();
    for (const o of ofertas) {
      if (!ofertasPorChamada.has(o.call_id)) ofertasPorChamada.set(o.call_id, []);
      ofertasPorChamada.get(o.call_id).push(o);
    }
    // Um card por cadeia: vigente com estado/aceitos dela e histórico
    // das tentativas anteriores dentro do mesmo card.
    return agruparAcompanhamentoRecentes([
      ...fretes.map((f) => mapearAcompanhamentoFrete(f, nomesPorId)),
      ...chamadas.map((c) => mapearAcompanhamentoChamada(
        c, ofertasPorChamada.get(c.id) || [], { nomesPorId, placasPorMotorista, fretesPorId })),
    ]).sort((a, b) => String(b.decidida_em || '').localeCompare(String(a.decidida_em || '')))
      .slice(0, 20);
  } catch (_) {
    return [];
  }
}

exports.listarPendentes = async (req, res) => {
  try {
    const empresaId = req.empresa_id;
    const [fretesRes, chamadasRes] = await Promise.all([
      consultarPendentes('fretes', SELECT_FRETE_RICO, SELECT_FRETE_BASICO, empresaId, 'criado_em'),
      consultarPendentes('freight_calls', SELECT_CHAMADA_RICO, SELECT_CHAMADA_BASICO, empresaId, 'created_at'),
    ]);
    if (fretesRes.error) throw fretesRes.error;
    if (chamadasRes.error) throw chamadasRes.error;
    // Nome de quem lançou (best-effort: sem nome, o card só omite).
    const ids = [...new Set([
      ...(fretesRes.data || []).map((f) => f.aprovacao_solicitada_por),
      ...(chamadasRes.data || []).flatMap((c) => [c.aprovacao_solicitada_por, c.created_by]),
    ].filter(Boolean))];
    let nomesPorId = {};
    if (ids.length) {
      const { data: usuarios } = await supabase.from('usuarios')
        .select('id, nome').in('id', ids).limit(200);
      nomesPorId = Object.fromEntries((usuarios || []).map((u) => [u.id, u.nome]));
    }
    const itens = [
      ...(fretesRes.data || []).map((f) => mapearItemAprovacaoFrete(f, nomesPorId)),
      ...(chamadasRes.data || []).map((c) => mapearItemAprovacaoChamada(c, nomesPorId)),
    ].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
    const recentes = await carregarRecentes(empresaId, nomesPorId);
    return res.json({ itens, recentes });
  } catch (error) {
    return responderErro(res, error);
  }
};

// POST /fretes/aprovacoes/:tipo/:id/decidir { decisao: 'aprovar'|'recusar', motivo }
exports.decidir = async (req, res) => {
  try {
    const { tipo, id } = req.params;
    const decisao = req.body?.decisao;
    const motivo = typeof req.body?.motivo === 'string' ? req.body.motivo.trim().slice(0, 500) : '';
    const observacao = typeof req.body?.observacao === 'string' ? req.body.observacao.trim().slice(0, 1000) : '';
    if (!['frete', 'chamada'].includes(tipo) || !['aprovar', 'recusar'].includes(decisao)) {
      return res.status(422).json({ message: 'Decisão inválida.', code: 'decisao_invalida' });
    }
    if (decisao === 'recusar' && motivo.length < 3) {
      return res.status(422).json({ message: 'Informe o motivo da recusa.', code: 'motivo_recusa_obrigatorio' });
    }
    const empresaId = req.empresa_id;
    const actorId = req.user?.uid || req.user?.id || null;
    const aprovado = decisao === 'aprovar';

    if (tipo === 'chamada' && aprovado) {
      const chamada = await freightCallService.despacharChamadaAprovada(supabase, {
        empresaId, callId: id, user: req.user,
      });
      if (observacao) {
        // Observação do gestor ao aprovar (migration 142); sem a coluna,
        // a aprovação segue e a observação vai só na notificação.
        await supabase.from('freight_calls')
          .update({ aprovacao_observacao: observacao })
          .eq('id', id).eq('empresa_id', empresaId)
          .then(() => {}, () => {});
      }
      const gestorNome = await nomeDoGestor(actorId);
      notificacaoService.notificarAprovacaoDecidida({
        empresa_id: empresaId, origem: chamada.origem, destino: chamada.destino,
        observacao: observacao || null, gestorNome,
        entidade_tipo: 'chamada_frete', entidade_id: id,
        solicitanteId: chamada.aprovacao_solicitada_por, aprovado: true, actorId,
        unidade_operacional_id: chamada.unidade_operacional_id || null,
      }).catch(() => {});
      emailDecisao({ empresaId, tipo, id, origem: chamada.origem, destino: chamada.destino,
        solicitanteId: chamada.aprovacao_solicitada_por, aprovado: true,
        observacao: observacao || null, gestorNome });
      return res.json({ ok: true, tipo, id, aprovacao_status: 'aprovada', chamada });
    }

    const tabela = tipo === 'frete' ? 'fretes' : 'freight_calls';
    const patch = aprovado
      ? {
        aprovacao_status: 'aprovada', aprovacao_decidida_por: actorId,
        aprovacao_decidida_em: new Date().toISOString(), status: 'ativo',
        ...(observacao ? { aprovacao_observacao: observacao } : {}),
      }
      : {
        aprovacao_status: 'recusada', aprovacao_decidida_por: actorId,
        aprovacao_decidida_em: new Date().toISOString(), aprovacao_motivo_recusa: motivo,
        status: tipo === 'frete' ? 'cancelado' : 'recusada',
      };
    const executarClaim = (p) => supabase.from(tabela)
      .update(p)
      .eq('id', id).eq('empresa_id', empresaId).eq('aprovacao_status', 'aguardando')
      .select('*').maybeSingle();
    let { data: atualizado, error } = await executarClaim(patch);
    if (error && patch.aprovacao_observacao
      && (error.code === 'PGRST204' || error.code === '42703')) {
      // Migration 142 ainda não aplicada: claim segue sem a observação
      // persistida (ela vai na notificação de quem lançou).
      const { aprovacao_observacao: _omitida, ...semObservacao } = patch;
      ({ data: atualizado, error } = await executarClaim(semObservacao));
    }
    if (error) throw error;
    if (!atualizado) {
      return res.status(409).json({
        message: 'Este lançamento já foi decidido ou não está aguardando aprovação.',
        code: 'aprovacao_ja_decidida',
      });
    }
    const gestorNome = await nomeDoGestor(actorId);
    notificacaoService.notificarAprovacaoDecidida({
      empresa_id: empresaId, origem: atualizado.origem, destino: atualizado.destino, gestorNome,
      entidade_tipo: tipo === 'frete' ? 'frete' : 'chamada_frete', entidade_id: id,
      solicitanteId: atualizado.aprovacao_solicitada_por, aprovado, motivo: aprovado ? null : motivo,
      observacao: aprovado ? (observacao || null) : null,
      actorId, unidade_operacional_id: atualizado.unidade_operacional_id || null,
    }).catch(() => {});
    emailDecisao({ empresaId, tipo, id, origem: atualizado.origem, destino: atualizado.destino,
      solicitanteId: atualizado.aprovacao_solicitada_por, aprovado,
      motivo: aprovado ? null : motivo, observacao: aprovado ? (observacao || null) : null, gestorNome });
    if (tipo === 'frete' && aprovado) {
      // Só agora o motorista é notificado do frete.
      notificacaoService.notificarFreteCriado(atualizado, { actorId })
        .catch((e) => console.warn('[aprovacaoFrete] notificarFreteCriado falhou:', e?.message || e));
    }
    return res.json({ ok: true, tipo, id, aprovacao_status: patch.aprovacao_status });
  } catch (error) {
    return responderErro(res, error);
  }
};
