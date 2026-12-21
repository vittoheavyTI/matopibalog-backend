'use strict';
// Fila de aprovação do gestor (launch.approve): fretes com motorista e
// chamadas sem motorista lançados pelo Comercial aguardando decisão.
// Aprovar frete ativa e notifica o motorista; aprovar chamada despacha as
// ofertas; recusar exige motivo e notifica quem lançou. Claim condicional
// (aguardando -> decidida) impede dois gestores decidindo o mesmo item.
const supabase = require('../config/supabase');
const notificacaoService = require('../services/notificacaoService');
const freightCallService = require('../services/freightCalls/freightCallService');
const { ehSchemaAprovacaoAusente, AprovacaoSchemaError } = require('../services/freights/aprovacaoGestor');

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

// GET /fretes/aprovacoes/pendentes
exports.listarPendentes = async (req, res) => {
  try {
    const empresaId = req.empresa_id;
    const [fretesRes, chamadasRes] = await Promise.all([
      supabase.from('fretes')
        .select('id, empresa_id, motorista_id, origem, destino, valor_frete, modalidade_calculo, toneladas, valor_tonelada, data, status, aprovacao_status, aprovacao_solicitada_por, unidade_operacional_id, created_at, motoristas(usuarios(nome))')
        .eq('empresa_id', empresaId).eq('aprovacao_status', 'aguardando')
        .order('created_at', { ascending: false }).limit(100),
      supabase.from('freight_calls')
        .select('id, empresa_id, origem, destino, carga_descricao, peso_total_kg, valor_por_caminhao, modalidade_valor, valor_unitario, caminhoes_necessarios, status, aprovacao_status, aprovacao_solicitada_por, unidade_operacional_id, created_at')
        .eq('empresa_id', empresaId).eq('aprovacao_status', 'aguardando')
        .order('created_at', { ascending: false }).limit(100),
    ]);
    if (fretesRes.error) throw fretesRes.error;
    if (chamadasRes.error) throw chamadasRes.error;
    const itens = [
      ...(fretesRes.data || []).map((f) => ({
        tipo: 'frete', id: f.id, origem: f.origem, destino: f.destino,
        valor_frete: f.valor_frete, modalidade_calculo: f.modalidade_calculo,
        toneladas: f.toneladas, data: f.data,
        motorista_nome: f.motoristas?.usuarios?.nome || null,
        solicitada_por: f.aprovacao_solicitada_por, created_at: f.created_at,
      })),
      ...(chamadasRes.data || []).map((c) => ({
        tipo: 'chamada', id: c.id, origem: c.origem, destino: c.destino,
        carga_descricao: c.carga_descricao, peso_total_kg: c.peso_total_kg,
        valor_por_caminhao: c.valor_por_caminhao, modalidade_valor: c.modalidade_valor,
        valor_unitario: c.valor_unitario, caminhoes_necessarios: c.caminhoes_necessarios,
        solicitada_por: c.aprovacao_solicitada_por, created_at: c.created_at,
      })),
    ].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
    return res.json({ itens });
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
      notificacaoService.notificarAprovacaoDecidida({
        empresa_id: empresaId, origem: chamada.origem, destino: chamada.destino,
        entidade_tipo: 'chamada_frete', entidade_id: id,
        solicitanteId: chamada.aprovacao_solicitada_por, aprovado: true, actorId,
        unidade_operacional_id: chamada.unidade_operacional_id || null,
      }).catch(() => {});
      return res.json({ ok: true, tipo, id, aprovacao_status: 'aprovada', chamada });
    }

    const tabela = tipo === 'frete' ? 'fretes' : 'freight_calls';
    const patch = aprovado
      ? {
        aprovacao_status: 'aprovada', aprovacao_decidida_por: actorId,
        aprovacao_decidida_em: new Date().toISOString(), status: 'ativo',
      }
      : {
        aprovacao_status: 'recusada', aprovacao_decidida_por: actorId,
        aprovacao_decidida_em: new Date().toISOString(), aprovacao_motivo_recusa: motivo,
        status: tipo === 'frete' ? 'cancelado' : 'recusada',
      };
    const { data: atualizado, error } = await supabase.from(tabela)
      .update(patch)
      .eq('id', id).eq('empresa_id', empresaId).eq('aprovacao_status', 'aguardando')
      .select('*').maybeSingle();
    if (error) throw error;
    if (!atualizado) {
      return res.status(409).json({
        message: 'Este lançamento já foi decidido ou não está aguardando aprovação.',
        code: 'aprovacao_ja_decidida',
      });
    }
    notificacaoService.notificarAprovacaoDecidida({
      empresa_id: empresaId, origem: atualizado.origem, destino: atualizado.destino,
      entidade_tipo: tipo === 'frete' ? 'frete' : 'chamada_frete', entidade_id: id,
      solicitanteId: atualizado.aprovacao_solicitada_por, aprovado, motivo: aprovado ? null : motivo,
      actorId, unidade_operacional_id: atualizado.unidade_operacional_id || null,
    }).catch(() => {});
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
