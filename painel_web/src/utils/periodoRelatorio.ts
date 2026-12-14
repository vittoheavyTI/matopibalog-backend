// painel_web/src/utils/periodoRelatorio.ts
// Fonte ÚNICA do período dos Relatórios (tela + PDF). Antes, Mensal/Anual
// carregavam um período mas o PDF imprimia as datas do período personalizado,
// e data inválida/invertida quebrava com RangeError silencioso (Lote 2).

import { format, startOfMonth, endOfMonth, startOfYear, endOfYear } from 'date-fns';
import { ptBR } from 'date-fns/locale';

export type TipoPeriodoRelatorio = 'individual' | 'mensal' | 'anual' | 'personalizado';

export type PeriodoRelatorio =
  | { ok: true; inicio: Date; fim: Date; rotulo: string; periodoTexto: string }
  | { ok: false; erro: string };

function dataValida(d: Date): boolean {
  return !Number.isNaN(d.getTime());
}

export function resolverPeriodoRelatorio(input: {
  tipo: TipoPeriodoRelatorio;
  selectedDate: string;
  startDate: string;
  endDate: string;
}): PeriodoRelatorio {
  const { tipo, selectedDate, startDate, endDate } = input;

  if (tipo === 'mensal') {
    if (!/^\d{4}-\d{2}$/.test(selectedDate || '')) {
      return { ok: false, erro: 'Selecione o mês de referência para gerar o relatório.' };
    }
    const base = new Date(`${selectedDate}-01T12:00:00`);
    if (!dataValida(base)) return { ok: false, erro: 'Mês de referência inválido. Confira o mês selecionado.' };
    const inicio = startOfMonth(base);
    const fim = endOfMonth(base);
    return {
      ok: true,
      inicio,
      fim,
      rotulo: format(base, "MMMM 'de' yyyy", { locale: ptBR }).toUpperCase(),
      periodoTexto: `${format(inicio, 'dd/MM/yyyy')} até ${format(fim, 'dd/MM/yyyy')}`,
    };
  }

  if (tipo === 'anual') {
    const ano = Number.parseInt(String(selectedDate || '').split('-')[0], 10);
    if (!Number.isInteger(ano) || ano < 2000 || ano > 2100) {
      return { ok: false, erro: 'Selecione o ano de referência para gerar o relatório.' };
    }
    const inicio = startOfYear(new Date(ano, 0, 1));
    const fim = endOfYear(new Date(ano, 0, 1));
    return {
      ok: true,
      inicio,
      fim,
      rotulo: String(ano),
      periodoTexto: `${format(inicio, 'dd/MM/yyyy')} até ${format(fim, 'dd/MM/yyyy')}`,
    };
  }

  // personalizado / individual: datas explícitas, validadas.
  if (!startDate || !endDate) {
    return { ok: false, erro: 'Informe a data inicial e a data final do período.' };
  }
  const inicio = new Date(`${startDate}T00:00:00`);
  const fim = new Date(`${endDate}T23:59:59`);
  if (!dataValida(inicio) || !dataValida(fim)) {
    return { ok: false, erro: 'Período inválido: confira as datas informadas.' };
  }
  if (inicio > fim) {
    return { ok: false, erro: 'Período inválido: a data inicial é posterior à data final.' };
  }
  return {
    ok: true,
    inicio,
    fim,
    rotulo: 'PERÍODO PERSONALIZADO',
    periodoTexto: `${format(inicio, 'dd/MM/yyyy')} até ${format(fim, 'dd/MM/yyyy')}`,
  };
}
