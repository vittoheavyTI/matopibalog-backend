'use strict';
// Integridade Operacional — Entrega 1 (regras objetivas, sem IA).
// Fato != padrão != conclusão: score é prioridade de conferência, nunca
// probabilidade de fraude, nunca punição/alerta ao usuário sinalizado.
const VERSAO_REGRA = 'integridade-v1';
const CAMPOS_SENSIVEIS_POS_APROVACAO = ['origem', 'destino', 'cliente_contratante', 'quem_recebeu', 'data', 'valor_frete', 'toneladas', 'modalidade_calculo', 'valor_tonelada', 'valor_km', 'valor_tonelada_km', 'motorista_id', 'placa'];
const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const igual = (a, b) => {
  const na = num(a); const nb = num(b);
  if (na !== null && nb !== null) return Math.abs(na - nb) < 0.005;
  return String(a ?? '').trim() === String(b ?? '').trim();
};
function camposAlteradosPosAprovacao(antes = {}, depois = {}) {
  if (antes.aprovacao_status !== 'aprovada') return [];
  return CAMPOS_SENSIVEIS_POS_APROVACAO.filter((c) => depois[c] !== undefined && !igual(antes[c], depois[c]));
}
function comissaoForaDaRegra({ valorFrete, comissaoValor, percentualRegra, pagaComissao } = {}) {
  const valor = num(valorFrete); const comissao = num(comissaoValor); const pct = num(percentualRegra);
  if (valor === null || comissao === null) return null;
  const esperado = pagaComissao === true && pct !== null && pct > 0 ? (valor * pct) / 100 : 0;
  const divergencia = Math.round((comissao - esperado) * 100) / 100;
  if (Math.abs(divergencia) < 0.01) return null;
  return { esperado: Math.round(esperado * 100) / 100, divergencia, percentual_regra: pct };
}
function scoreExplicavel(componentes = []) {
  const itens = componentes.map((c) => ({ rotulo: c.rotulo, pontos: Math.max(-30, Math.min(40, Number(c.pontos) || 0)) }));
  const total = Math.max(0, Math.min(100, itens.reduce((s, c) => s + c.pontos, 0)));
  return { total, componentes: itens, versao_regra: VERSAO_REGRA, nivel: total >= 60 ? 'atencao_gestor' : total >= 30 ? 'conferencia_sugerida' : 'observacao_silenciosa' };
}
function montarCaso({ id, tipo, titulo, fato, padrao, componentes, criadoEm, freteId }) {
  return { id, tipo, titulo, fato, padrao, frete_id: freteId || null, criado_em: criadoEm || null,
    score: scoreExplicavel(componentes), estado: 'novo',
    explicacoes_legitimas: ['Operação legítima com contexto não registrado', 'Erro operacional ou falha de processo'],
    proximo_passo: 'Conferir os fatos e registrar esclarecimento, arquivamento ou reabertura.' };
}
function casosDeFretes(fretes = []) {
  const casos = [];
  for (const f of fretes) {
    const manual = f.insercao_manual && typeof f.insercao_manual === 'object' ? f.insercao_manual
      : (/\[insercao-manual/.test(String(f.observacao_lancamento || '')) ? { caminho: 'registrado' } : null);
    if (manual) casos.push(montarCaso({ id: `manual:${f.id}`, tipo: 'insercao_manual', freteId: f.id, criadoEm: f.criado_em,
      titulo: 'Inserção manual de motorista para conferência',
      fato: `Frete ${f.origem || ''} → ${f.destino || ''} com motorista inserido manualmente (caminho: ${manual.caminho || 'registrado'}).`,
      padrao: 'Recusa/expiração seguida de inserção manual já auditada; conferir motivo, aprovação e disponibilidade.',
      componentes: [{ rotulo: 'Inserção manual registrada', pontos: 30 }, ...(manual.caminho === 'apos_duas_expiradas' ? [{ rotulo: 'Após duas chamadas expiradas', pontos: -10 }] : [])] }));
    const div = comissaoForaDaRegra({ valorFrete: f.valor_frete, comissaoValor: f.comissao_calculada ?? f.comissao_valor,
      percentualRegra: f.motoristas?.percentual_comissao, pagaComissao: f.motoristas?.paga_comissao });
    if (div) casos.push(montarCaso({ id: `comissao:${f.id}`, tipo: 'comissao_fora_regra', freteId: f.id, criadoEm: f.criado_em,
      titulo: 'Comissão fora da regra para conferência',
      fato: `Comissão registrada diverge R$ ${Math.abs(div.divergencia).toFixed(2)} do esperado pela regra do motorista.`,
      padrao: 'Benefício financeiro divergente da regra cadastrada; exceção exige aprovação registrada.',
      componentes: [{ rotulo: 'Comissão divergente da regra', pontos: 35 }] }));
  }
  return casos;
}
function casosDeDocumentos(docs = []) {
  return docs.filter((d) => d.status === 'cancelado').map((d) => montarCaso({
    id: `documento:${d.id}`, tipo: 'documento_substituido', freteId: d.frete_id, criadoEm: d.cancelado_em || d.created_at,
    titulo: 'Documento cancelado/substituído para conferência',
    fato: `Documento ${d.tipo || ''} cancelado${d.cancelamento_motivo ? ` com justificativa registrada` : ' sem justificativa registrada'}; versão anterior preservada.`,
    padrao: 'Substituição documental exige versão anterior preservada e justificativa.',
    componentes: [{ rotulo: 'Documento cancelado', pontos: 20 }, ...(d.cancelamento_motivo ? [{ rotulo: 'Justificativa registrada', pontos: -10 }] : [{ rotulo: 'Sem justificativa', pontos: 20 }])] }));
}
module.exports = { VERSAO_REGRA, CAMPOS_SENSIVEIS_POS_APROVACAO, camposAlteradosPosAprovacao, comissaoForaDaRegra, scoreExplicavel, montarCaso, casosDeFretes, casosDeDocumentos };
