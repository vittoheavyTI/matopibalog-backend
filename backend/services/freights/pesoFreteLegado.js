'use strict';

// Fallback SOMENTE LEITURA do peso de frete legado (Frente F, pós-aceite
// 2026-12-19): fretes materializados antes da correção nasciam com
// `toneladas` nula nas modalidades que não são por tonelada, embora a
// oferta aceita da chamada saiba o peso atribuído. Aqui derivamos esse
// peso da oferta aceita para exibição (Gerenciamento/Torre) sem escrever
// no banco e sem inventar: frações > toneladas_estimadas >
// min(capacidade, peso total) > peso total quando é 1 caminhão.
// Qualquer falha da consulta auxiliar degrada para o frete como veio
// (toneladas nula) — nunca derruba a listagem.

const numeroPositivo = (valor) => {
  if (valor === null || valor === undefined || valor === '') return null;
  const n = Number(valor);
  return Number.isFinite(n) && n > 0 ? n : null;
};

const kgParaToneladas = (kg) => Number((kg / 1000).toFixed(5));

function derivarToneladasOfertaAceita(oferta, chamada) {
  if (!oferta) return null;

  const fracoes = Array.isArray(oferta.fracoes) ? oferta.fracoes : [];
  const pesoFracoesKg = fracoes.reduce(
    (total, fracao) => total + (numeroPositivo(fracao?.peso_kg) || 0),
    0,
  );
  if (pesoFracoesKg > 0) return kgParaToneladas(pesoFracoesKg);

  const estimadas = numeroPositivo(oferta.toneladas_estimadas);
  if (estimadas !== null) return estimadas;

  const pesoTotalKg = numeroPositivo(chamada?.peso_total_kg);
  if (pesoTotalKg === null) return null;

  const capacidadeKg = numeroPositivo(oferta.capacidade_kg);
  if (capacidadeKg !== null) return kgParaToneladas(Math.min(capacidadeKg, pesoTotalKg));

  if (Number(chamada?.caminhoes_necessarios) === 1) return kgParaToneladas(pesoTotalKg);
  return null;
}

const semToneladas = (frete) => numeroPositivo(frete?.toneladas) === null;

// Enriquece (cópias) os fretes sem toneladas a partir da oferta aceita
// (`freight_call_offers.frete_id`). Os fretes recebidos já passaram pelo
// escopo/empresa do chamador; a oferta ainda é conferida contra a empresa
// do frete para nunca cruzar tenant. Não muta a entrada.
async function enriquecerToneladasFretesLegados(supabase, fretes) {
  if (!Array.isArray(fretes) || fretes.length === 0) return fretes;
  const legados = fretes.filter((frete) => frete?.id && semToneladas(frete));
  if (legados.length === 0) return fretes;

  try {
    const ids = legados.map((frete) => frete.id);
    const { data: ofertas, error: ofertasError } = await supabase
      .from('freight_call_offers')
      .select('frete_id, call_id, empresa_id, fracoes, toneladas_estimadas, capacidade_kg')
      .in('frete_id', ids);
    if (ofertasError) return fretes;
    if (!Array.isArray(ofertas) || ofertas.length === 0) return fretes;

    const empresaPorFrete = new Map(legados.map((frete) => [frete.id, frete.empresa_id || null]));
    const ofertaPorFrete = new Map();
    for (const oferta of ofertas) {
      if (!oferta?.frete_id || ofertaPorFrete.has(oferta.frete_id)) continue;
      const empresaFrete = empresaPorFrete.get(oferta.frete_id);
      if (empresaFrete && oferta.empresa_id && oferta.empresa_id !== empresaFrete) continue;
      ofertaPorFrete.set(oferta.frete_id, oferta);
    }
    if (ofertaPorFrete.size === 0) return fretes;

    // A chamada só é necessária quando frações/estimativa não resolvem.
    const callIds = [...new Set(
      [...ofertaPorFrete.values()]
        .filter((oferta) => derivarToneladasOfertaAceita(oferta, null) === null)
        .map((oferta) => oferta.call_id)
        .filter(Boolean),
    )];
    const chamadaPorId = new Map();
    if (callIds.length) {
      const { data: chamadas, error: chamadasError } = await supabase
        .from('freight_calls')
        .select('id, peso_total_kg, caminhoes_necessarios')
        .in('id', callIds);
      if (chamadasError) return fretes;
      for (const chamada of chamadas || []) chamadaPorId.set(chamada.id, chamada);
    }

    return fretes.map((frete) => {
      if (!frete?.id || !semToneladas(frete)) return frete;
      const oferta = ofertaPorFrete.get(frete.id);
      if (!oferta) return frete;
      const toneladas = derivarToneladasOfertaAceita(oferta, chamadaPorId.get(oferta.call_id) || null);
      return toneladas === null ? frete : { ...frete, toneladas };
    });
  } catch {
    return fretes;
  }
}

module.exports = { derivarToneladasOfertaAceita, enriquecerToneladasFretesLegados };
