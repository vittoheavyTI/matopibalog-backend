'use strict';
const supabase = require('../config/supabase');
const { casosDeFretes, casosDeDocumentos } = require('../services/integridade/integridadeOperacional');
const LIMITE = 100;
exports.listarCasos = async (req, res) => {
  try {
    const empresaId = req.empresa_id;
    if (!empresaId && req.user?.is_super_admin !== true) return res.status(403).json({ message: 'Acesso negado.' });
    let q = supabase.from('fretes').select('id,empresa_id,origem,destino,valor_frete,comissao_calculada,criado_em,observacao_lancamento,motoristas(percentual_comissao,paga_comissao)').order('criado_em', { ascending: false }).limit(LIMITE);
    if (empresaId) q = q.eq('empresa_id', empresaId);
    const { data: fretes, error } = await q;
    if (error) throw error;
    let dq = supabase.from('frete_documentos').select('id,frete_id,empresa_id,tipo,status,cancelamento_motivo,cancelado_em,created_at').eq('status', 'cancelado').order('created_at', { ascending: false }).limit(LIMITE);
    if (empresaId) dq = dq.eq('empresa_id', empresaId);
    const { data: docs } = await dq;
    let casos = [...casosDeFretes(fretes || []), ...casosDeDocumentos(docs || [])];
    // Decisões (migration 147): tolerante — sem tabela, central lê derivada.
    let decisoesDisponiveis = true;
    try {
      let decQ = supabase.from('integridade_casos_decisoes').select('*').order('criado_em', { ascending: false }).limit(500);
      if (empresaId) decQ = decQ.eq('empresa_id', empresaId);
      const { data: decisoes, error: decErr } = await decQ;
      if (decErr) throw decErr;
      const ultima = {};
      for (const d of decisoes || []) if (!ultima[d.caso_id]) ultima[d.caso_id] = d;
      casos = casos.map((c) => ultima[c.id] ? { ...c, estado: ultima[c.id].estado, decisao: { justificativa: ultima[c.id].justificativa, resultado: ultima[c.id].resultado, criado_em: ultima[c.id].criado_em } } : c);
    } catch (_) { decisoesDisponiveis = false; }
    casos.sort((a, b) => b.score.total - a.score.total);
    return res.json({ casos, decisoes_disponiveis: decisoesDisponiveis, aviso: 'Score é prioridade de conferência, não probabilidade de fraude. Nenhuma punição automática.' });
  } catch (e) { console.error('[integridade]', e); return res.status(500).json({ message: 'Erro ao listar casos de integridade.' }); }
};
exports.decidirCaso = async (req, res) => {
  const estado = String(req.body?.estado || '');
  const justificativa = String(req.body?.justificativa || '').trim();
  if (!['esclarecido', 'arquivado', 'reaberto'].includes(estado)) return res.status(422).json({ message: 'Estado inválido.' });
  if (justificativa.length < 5) return res.status(422).json({ message: 'Justificativa obrigatória (mínimo 5 caracteres).' });
  if (!req.empresa_id) return res.status(403).json({ message: 'Acesso negado.' });
  const { data, error } = await supabase.from('integridade_casos_decisoes').insert({
    empresa_id: req.empresa_id, caso_id: String(req.params.casoId), estado,
    resultado: String(req.body?.resultado || estado), justificativa, decidido_por: req.user?.uid || null,
  }).select().single();
  if (error) {
    if (/integridade_casos_decisoes/.test(error.message || '') && (error.code === '42P01' || error.code === 'PGRST205' || /relation|schema cache/i.test(error.message || ''))) {
      return res.status(503).json({ message: 'Decisões aguardam a migration 147.', code: 'integridade_schema_missing' });
    }
    console.error('[integridade:decidir]', error); return res.status(500).json({ message: 'Erro ao registrar decisão.' });
  }
  return res.status(201).json(data);
};
