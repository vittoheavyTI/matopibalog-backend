// Comissão do motorista no painel — espelha backend/utils/comissao.js.
// paga_comissao === false → empresa não paga comissão: percentual efetivo 0
// em qualquer cálculo/apresentação, sem apagar o percentual cadastrado.
// Ausente/null (legado pré-migration 104) → percentual cadastrado manda.

export function percentualEfetivo(
  percentual: number | string | null | undefined,
  pagaComissao?: boolean | null,
): number {
  if (pagaComissao === false) return 0;
  const n = Number(percentual);
  return Number.isFinite(n) ? n : 0;
}

export function pagaComissaoDe(m: any): boolean {
  if (m?.paga_comissao === false || m?.pagaComissao === false) return false;
  if (m?.paga_comissao === true || m?.pagaComissao === true) return true;
  // Legado sem flag: percentual > 0 = paga; 0/ausente = não paga.
  return Number(m?.percentual_comissao ?? m?.percentualComissao ?? 0) > 0;
}

// "12,5" | "12.5" | "12%" → 12.5 ; inválido → null
export function parsePercentualPtBr(v: string | number | null | undefined): number | null {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const texto = String(v).trim().replace(/%$/, '').trim().replace(',', '.');
  if (!/^\d+(\.\d+)?$/.test(texto)) return null;
  const n = Number(texto);
  return Number.isFinite(n) ? n : null;
}

export function formatarPercentual(v: number | string | null | undefined): string {
  const n = Number(v);
  if (!Number.isFinite(n)) return '';
  return String(n).replace('.', ',');
}

// Validação do formulário (cadastro/edição). Retorna mensagem pt-BR ou null.
export function erroComissao(paga: boolean, percentualTexto: string | number): string | null {
  const pct = parsePercentualPtBr(percentualTexto);
  if (pct !== null && (pct < 0 || pct > 100)) return 'A comissão deve estar entre 0% e 100%.';
  if (paga) {
    if (pct === null) return 'Informe a comissão como percentual válido, por exemplo 12 ou 12,5.';
    if (pct <= 0) return 'Informe um percentual de comissão maior que 0% ou selecione “Não” em Paga comissão.';
  }
  return null;
}

// Busca de motoristas: sem acento/caixa; CPF/telefone só dígitos.
export function normalizarBusca(s: string): string {
  return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
}

export function motoristaCorrespondeBusca(m: any, busca: string): boolean {
  const termo = normalizarBusca(busca);
  if (!termo) return true;
  const campos = [m?.nomeCompleto, m?.nome, m?.email, m?.placaVeiculo, m?.placa, m?.cidade]
    .map((c) => normalizarBusca(c || ''));
  if (campos.some((c) => c.includes(termo))) return true;
  const digitos = termo.replace(/\D/g, '');
  if (digitos.length >= 3) {
    const ids = [m?.cpf, m?.telefone].map((c) => String(c || '').replace(/\D/g, ''));
    if (ids.some((c) => c.includes(digitos))) return true;
  }
  return false;
}
