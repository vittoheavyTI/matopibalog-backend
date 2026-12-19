'use strict';

// Frente S (sala de guerra 2026-12-19) — unidade do ativo pai em eventos
// de frota. Itens filhos (membro de composição, vínculo, pneu instalado,
// manutenção, odômetro, documento) não trazem unidade_operacional_id, mas
// trazem FK confiável do pai validada no tenant na escrita. Resolver a
// unidade do pai recorta a notificação à filial com escopo enforced, sem
// inventar unidade: sem FK, pai sem unidade ou erro = null (empresa
// inteira, comportamento anterior). Nunca lança, nunca cruza tenant.

async function resolverUnidadeAtivoPai(supabase, empresaId, item) {
  try {
    if (item?.unidade_operacional_id) return item.unidade_operacional_id;
    if (!supabase || !empresaId || !item) return null;

    // Composição tem precedência: no membro o evento é da composição;
    // nos vínculos o alvo é XOR (asset_id ou composition_id).
    let tabela = null;
    let paiId = null;
    if (item.composition_id) {
      tabela = 'vehicle_compositions';
      paiId = item.composition_id;
    } else if (item.asset_id || item.current_asset_id) {
      tabela = 'fleet_assets';
      paiId = item.asset_id || item.current_asset_id;
    }
    if (!tabela || !paiId) return null;

    const { data, error } = await supabase
      .from(tabela)
      .select('unidade_operacional_id')
      .eq('id', paiId)
      .eq('empresa_id', empresaId)
      .maybeSingle();
    if (error || !data) return null;
    return data.unidade_operacional_id || null;
  } catch {
    return null;
  }
}

module.exports = { resolverUnidadeAtivoPai };
