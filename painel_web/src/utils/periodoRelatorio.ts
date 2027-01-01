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

// Calendário real: `new Date('2026-02-30T00:00:00')` transborda para março
// em silêncio. Só AAAA-MM-DD existente (mês 01–12, dia do mês, bissexto).
function parseDataEstrita(valor: string, fimDoDia: boolean): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(valor || '');
  if (!m) return null;
  const ano = Number(m[1]);
  const mes = Number(m[2]);
  const dia = Number(m[3]);
  const bissexto = ano % 4 === 0 && (ano % 100 !== 0 || ano % 400 === 0);
  const diasNoMes = [31, bissexto ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (mes < 1 || mes > 12 || dia < 1 || dia > diasNoMes[mes - 1]) return null;
  const d = fimDoDia
    ? new Date(ano, mes - 1, dia, 23, 59, 59)
    : new Date(ano, mes - 1, dia, 0, 0, 0);
  // Ano 0000–0099: o construtor mapeia 0–99 para 1900+; conferir componentes.
  if (!dataValida(d) || d.getFullYear() !== ano || d.getMonth() !== mes - 1 || d.getDate() !== dia) return null;
  return d;
}

export function resolverPeriodoRelatorio(input: {
  tipo: TipoPeriodoRelatorio;
  selectedDate: string;
  startDate: string;
  endDate: string;
}): PeriodoRelatorio {
  const { tipo, selectedDate, startDate, endDate } = input;

  if (tipo === 'mensal') {
    const mesRef = /^(\d{4})-(\d{2})$/.exec(selectedDate || '');
    if (!mesRef) {
      return { ok: false, erro: 'Selecione o mês de referência para gerar o relatório.' };
    }
    const mes = Number(mesRef[2]);
    if (mes < 1 || mes > 12) {
      return { ok: false, erro: 'Mês de referência inválido. Confira o mês selecionado.' };
    }
    const base = new Date(Number(mesRef[1]), mes - 1, 1, 12, 0, 0);
    if (!dataValida(base) || base.getFullYear() !== Number(mesRef[1]) || base.getMonth() !== mes - 1) {
      return { ok: false, erro: 'Mês de referência inválido. Confira o mês selecionado.' };
    }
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
    const anoRef = /^(\d{4})(?:-(\d{2}))?$/.exec(String(selectedDate || ''));
    const ano = anoRef ? Number(anoRef[1]) : NaN;
    const mesAno = anoRef && anoRef[2] !== undefined ? Number(anoRef[2]) : 1;
    if (!Number.isInteger(ano) || ano < 2000 || ano > 2100 || mesAno < 1 || mesAno > 12) {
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
  const inicio = parseDataEstrita(startDate, false);
  const fim = parseDataEstrita(endDate, true);
  if (!inicio || !fim) {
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
