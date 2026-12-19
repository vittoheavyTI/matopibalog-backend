// Exibição de KM e peso do frete no Gerenciamento (Frente F, pós-aceite
// 2026-12-19). Helpers puros para travar em teste:
// - KM: odômetro válido (final > inicial > 0) é o rodado; sem odômetro,
//   a estimativa salva da Mesa (rota_estimativa.distance_km) aparece
//   rotulada como estimativa, nunca como rodado; sem nenhum dos dois,
//   "—" honesto. "Em curso" saiu da coluna KM (status já diz isso).
// - Peso: selo sempre que toneladas > 0, em qualquer modalidade (valor
//   fixo de 35 t não mostrava peso; só Ton/km mostrava).

type FreteKmPeso = {
  km_inicial?: unknown;
  km_final?: unknown;
  kmInicial?: unknown;
  kmFinal?: unknown;
  rota_estimativa?: { distance_km?: unknown } | null;
  toneladas?: unknown;
  modalidade_calculo?: string | null;
};

const numeroPositivo = (valor: unknown): number | null => {
  if (valor === null || valor === undefined || valor === '') return null;
  const n = Number(valor);
  return Number.isFinite(n) && n > 0 ? n : null;
};

export type ExibicaoKmFrete = {
  tipo: 'odometro' | 'estimativa' | 'nenhum';
  texto: string;
};

export function exibicaoKmFrete(frete: FreteKmPeso): ExibicaoKmFrete {
  const inicial = numeroPositivo(frete.km_inicial ?? frete.kmInicial);
  const final = numeroPositivo(frete.km_final ?? frete.kmFinal);
  if (inicial !== null && final !== null && final > inicial) {
    const rodado = final - inicial;
    return {
      tipo: 'odometro',
      texto: `${rodado.toLocaleString('pt-BR', { maximumFractionDigits: 0 })} km`,
    };
  }
  const estimativa = numeroPositivo(frete.rota_estimativa?.distance_km);
  if (estimativa !== null) {
    return {
      tipo: 'estimativa',
      texto: `≈ ${estimativa.toLocaleString('pt-BR', { maximumFractionDigits: 0 })} km (estimativa)`,
    };
  }
  return { tipo: 'nenhum', texto: '—' };
}

export function formatarToneladas(toneladas: unknown): string | null {
  const t = numeroPositivo(toneladas);
  if (t === null) return null;
  return `${t.toLocaleString('pt-BR', { maximumFractionDigits: 3 })} t`;
}

// Selo sob o valor: Ton/km mantém o rótulo próprio (com peso quando há);
// qualquer outra modalidade mostra só o peso quando toneladas > 0.
export function seloPesoFrete(frete: FreteKmPeso): string | null {
  const peso = formatarToneladas(frete.toneladas);
  if (frete.modalidade_calculo === 'tonelada_km') {
    return peso ? `Ton/km · ${peso.replace(' t', 't')}` : 'Ton/km';
  }
  return peso;
}
