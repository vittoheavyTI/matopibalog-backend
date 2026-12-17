// SLA é guardado em minutos inteiros no backend. A tela nunca mostra
// fração: decompõe em dias/horas/minutos inteiros, sem arredondar o prazo
// real (o relógio continua usando restante_min exato).
export type UnidadeTempoSla = 'minutos' | 'horas' | 'dias';

export const FATOR_UNIDADE_SLA: Record<UnidadeTempoSla, number> = {
  minutos: 1,
  horas: 60,
  dias: 1440,
};

// Maior unidade que divide o prazo exatamente: 240 -> 4 horas,
// 4320 -> 3 dias, 90 -> 90 minutos (não 1,5 hora).
export function unidadeExataSla(minutos: number): UnidadeTempoSla {
  const min = Math.max(1, Math.round(Math.abs(minutos) || 1));
  if (min % FATOR_UNIDADE_SLA.dias === 0) return 'dias';
  if (min % FATOR_UNIDADE_SLA.horas === 0) return 'horas';
  return 'minutos';
}

export function valorInteiroNaUnidade(minutos: number, unidade: UnidadeTempoSla): number | null {
  const fator = FATOR_UNIDADE_SLA[unidade];
  return minutos % fator === 0 ? minutos / fator : null;
}

// Conversão exata da entrada administrativa: só aceita valor inteiro
// positivo; 4 horas -> 240, 2 dias -> 2880, 15 minutos -> 15.
export function minutosDeValorUnidade(valor: string, unidade: UnidadeTempoSla): number | null {
  if (!/^\d+$/.test(valor.trim())) return null;
  const inteiro = Number(valor);
  if (!Number.isSafeInteger(inteiro) || inteiro < 1) return null;
  return inteiro * FATOR_UNIDADE_SLA[unidade];
}

// Exibição composta com números fechados conforme a magnitude:
// 42 -> "42 min"; 90 -> "1 h e 30 min"; 240 -> "4 h";
// 4147 (antes "2,88 dias") -> "2 dias e 21 h".
// Com dias, os minutos restantes só aparecem quando não há horas
// (2 dias e 30 min), para o card não virar uma frase longa; o prazo
// interno segue exato em minutos.
export function formatarDuracaoSla(minutos: number): string {
  const total = Math.max(0, Math.round(Math.abs(minutos) || 0));
  if (total === 0) return '0 min';
  const dias = Math.floor(total / 1440);
  const horas = Math.floor((total % 1440) / 60);
  const min = total % 60;
  const partes: string[] = [];
  if (dias > 0) partes.push(`${dias} ${dias === 1 ? 'dia' : 'dias'}`);
  if (horas > 0) partes.push(`${horas} h`);
  if (min > 0 && (dias === 0 || horas === 0)) partes.push(`${min} min`);
  if (partes.length === 1) return partes[0];
  return `${partes.slice(0, -1).join(', ')} e ${partes[partes.length - 1]}`;
}
