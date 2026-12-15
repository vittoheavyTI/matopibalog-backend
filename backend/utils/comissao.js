// Regra única de comissão (produto). Fonte da verdade para os controllers de
// fretes, dashboard e relatórios — evita divergência entre os pontos de cálculo.
//
//  - Motorista VINCULADO (empresa com tipo conhecido e diferente de 'autonomo',
//    ex.: 'transportadora') E paga_comissao !== false: comissão =
//    valor_frete * percentual/100, usando o percentual cadastrado.
//  - paga_comissao === false (empresa não paga comissão a este motorista):
//    comissão 0, mesmo com percentual preservado no cadastro. O percentual
//    NÃO é apagado ao desligar, para religar sem redigitar.
//  - Motorista AUTÔNOMO (empresa.tipo === 'autonomo'): NÃO usa comissão fixa → 0.
//  - Tipo DESCONHECIDO/ausente (null | undefined | ''): por segurança → 0.
//    NUNCA assume 12% quando o tipo da empresa não pôde ser resolvido.
//  - paga_comissao ausente/null (registro legado, pré-migration 104): mantém o
//    comportamento histórico — percentual cadastrado manda (0 = sem comissão).
//
// Histórico: lançamentos já fechados não são recalculados/alterados; a flag
// vale para os cálculos a partir da alteração (acerto/rentabilidade/relatórios
// são apurações read-only sobre o cadastro atual, como já ocorria ao editar
// o percentual).
// Função pura (sem I/O) → testável sem banco.

const EMPRESA_TIPO_AUTONOMO = 'autonomo';

// true somente quando o tipo é conhecido, não é autônomo e a empresa paga
// comissão a este motorista (flag desligada explicitamente → false).
const deveComissionar = (empresaTipo, pagaComissao) =>
  pagaComissao !== false
  && typeof empresaTipo === 'string'
  && empresaTipo.trim() !== ''
  && empresaTipo !== EMPRESA_TIPO_AUTONOMO;

const calcularComissao = (valorFrete, percentualComissao, empresaTipo, pagaComissao) => {
  if (!deveComissionar(empresaTipo, pagaComissao)) return 0;
  const valor = Number(valorFrete);
  const percentual = Number(percentualComissao);
  if (!Number.isFinite(valor) || !Number.isFinite(percentual)) return 0;
  return valor * (percentual / 100);
};

// Percentual que efetivamente entra em qualquer cálculo/apresentação.
const percentualEfetivo = (percentualComissao, pagaComissao) =>
  (pagaComissao === false ? 0 : percentualComissao);

// Aceita número ou texto pt-BR ("12,5", "12.5", "12%"). Retorna null se inválido.
const parsePercentual = (v) => {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const texto = String(v).trim().replace(/%$/, '').trim().replace(',', '.');
  if (!/^\d+(\.\d+)?$/.test(texto)) return null;
  const n = Number(texto);
  return Number.isFinite(n) ? n : null;
};

// Valida o par (paga_comissao, percentual_comissao) vindo da API.
// - paga_comissao: boolean; aceita também 'sim'/'nao'/'não'/true/false.
// - Sim exige percentual > 0 e <= 100. Não preserva o percentual informado
//   (0–100) sem exigir; ausente → percentual undefined (quem chama preserva
//   o atual/default). Sem flag: deriva do percentual (legado: 0 = não paga).
function validarComissao({ paga_comissao, percentual_comissao } = {}) {
  let paga;
  if (paga_comissao === undefined || paga_comissao === null) paga = undefined;
  else if (typeof paga_comissao === 'boolean') paga = paga_comissao;
  else if (['sim', 'true', '1'].includes(String(paga_comissao).trim().toLowerCase())) paga = true;
  else if (['nao', 'não', 'false', '0'].includes(String(paga_comissao).trim().toLowerCase())) paga = false;
  else return { ok: false, erro: 'Informe se a empresa paga comissão a este motorista (Sim ou Não).' };

  const percentualInformado = percentual_comissao !== undefined && percentual_comissao !== null && percentual_comissao !== '';
  const percentual = percentualInformado ? parsePercentual(percentual_comissao) : undefined;
  if (percentualInformado && percentual === null) {
    return { ok: false, erro: 'Informe a comissão como percentual válido, por exemplo 12 ou 12,5.' };
  }
  if (percentual !== undefined && (percentual < 0 || percentual > 100)) {
    return { ok: false, erro: 'A comissão deve estar entre 0% e 100%.' };
  }
  if (paga === undefined) paga = percentual === undefined ? undefined : percentual > 0;
  if (paga === true && percentual !== undefined && percentual <= 0) {
    return { ok: false, erro: 'Informe um percentual de comissão maior que 0% ou selecione “Não” em Paga comissão.' };
  }
  return { ok: true, paga_comissao: paga, percentual_comissao: percentual };
}

// Flags paga_comissao por motorista, tolerante à coluna ainda ausente
// (pré-migration 104): erro → mapa vazio = comportamento legado.
async function carregarFlagsComissao(supabase, motoristaIds) {
  const ids = [...new Set((motoristaIds || []).filter(Boolean))];
  const mapa = new Map();
  if (!ids.length) return mapa;
  try {
    const { data, error } = await supabase
      .from('motoristas').select('id, paga_comissao').in('id', ids);
    if (error) return mapa;
    (data || []).forEach((m) => mapa.set(m.id, m.paga_comissao));
  } catch (_) { /* legado */ }
  return mapa;
}

const colunaComissaoAusente = (error) =>
  !!error && (error.code === 'PGRST204' || error.code === '42703'
    || /paga_comissao/.test(error.message || ''));

// ─── Tipo de remuneração do motorista (decisão Jordão, frente app 2026-12-15) ──
//  - 'autonomo': empresa.tipo='autonomo' — dono do negócio, vê tudo, lança viagem.
//  - 'vinculado_comissao': salário + comissão (paga_comissao !== false e
//    percentual > 0; legado sem flag com percentual > 0 também comissiona) —
//    vê SÓ a comissão, não lança viagem.
//  - 'vinculado_salario': salário fechado (paga_comissao === false, ou sem
//    percentual válido) — NÃO vê comissão nem qualquer valor, sem acerto,
//    não lança viagem. Fail-closed: tipo de empresa desconhecido/ausente
//    nunca vira autônomo nem comissão.
const TIPOS_REMUNERACAO = Object.freeze({
  AUTONOMO: 'autonomo',
  VINCULADO_COMISSAO: 'vinculado_comissao',
  VINCULADO_SALARIO: 'vinculado_salario',
});

const resolverTipoRemuneracao = ({ empresaTipo, pagaComissao, percentualComissao } = {}) => {
  if (empresaTipo === EMPRESA_TIPO_AUTONOMO) return TIPOS_REMUNERACAO.AUTONOMO;
  const percentual = Number(percentualComissao);
  if (pagaComissao !== false && Number.isFinite(percentual) && percentual > 0) {
    return TIPOS_REMUNERACAO.VINCULADO_COMISSAO;
  }
  return TIPOS_REMUNERACAO.VINCULADO_SALARIO;
};

module.exports = {
  calcularComissao, deveComissionar, percentualEfetivo, parsePercentual,
  validarComissao, carregarFlagsComissao, colunaComissaoAusente,
  EMPRESA_TIPO_AUTONOMO, TIPOS_REMUNERACAO, resolverTipoRemuneracao,
};
