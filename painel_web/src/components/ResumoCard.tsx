import React from 'react';
import { ArrowUpRight, TrendingUp } from 'lucide-react';

/**
 * Card de métrica único do sistema — design validado no Financeiro
 * (PR #545/#546) replicado para todas as telas: card âncora escuro em
 * gradiente verde-petróleo, cards brancos arredondados com chip de ícone,
 * número grande tabular, barra de progresso opcional e ação que resolve.
 * Contador nunca é só demonstrativo: clicar filtra, seleciona ou leva ao
 * item. `ativo` = filtro vigente (aria-pressed + anel).
 */
export const ResumoCard: React.FC<{
  label: string;
  valor: string;
  sub?: string;
  cor?: string;
  ancora?: boolean;
  ativo?: boolean;
  acao: string;
  onClick: () => void;
  Icon?: any;
  pct?: number;
  alerta?: boolean;
  badge?: string;
  barras?: number[];
  dataTestId?: string;
}> = ({ label, valor, sub, cor, ancora, ativo, acao, onClick, Icon, pct, alerta, badge, barras, dataTestId }) => {
  if (ancora) {
    const max = Math.max(1, ...(barras || []));
    return (
      <button type="button" data-testid={dataTestId} onClick={onClick} aria-pressed={ativo === undefined ? undefined : ativo}
        aria-label={`${label}: ${valor}. ${acao}`}
        className={`group relative overflow-hidden rounded-3xl bg-gradient-to-br from-[#103b34] via-emerald-900 to-green-700 p-5 text-left text-white shadow-[0_12px_32px_rgba(16,59,52,0.28)] transition hover:-translate-y-0.5 focus:outline-none focus-visible:ring-2 focus-visible:ring-green-600 ${ativo ? 'ring-2 ring-green-600 ring-offset-1' : ''}`}>
        <span className="pointer-events-none absolute -right-8 -top-10 h-32 w-32 rounded-full bg-lime-400/20 blur-2xl" />
        <span className="flex items-start justify-between">
          {Icon && <span className="grid h-10 w-10 place-items-center rounded-2xl bg-white/15"><Icon size={19} /></span>}
          {badge && <span className="inline-flex items-center gap-1 rounded-full bg-white/15 px-2 py-1 text-[11px] font-bold"><TrendingUp size={12} />{badge}</span>}
        </span>
        <span className="mt-4 block text-xs font-semibold uppercase tracking-wide text-white/70">{label}</span>
        <span className="mt-1 block text-[28px] font-extrabold leading-none tabular-nums">{valor}</span>
        {sub && <span className="mt-2 block text-xs text-white/70">{sub}</span>}
        {barras && (
          <span className="mt-4 flex h-9 items-end gap-1" aria-hidden="true">
            {[...barras].sort((a, b) => a - b).slice(-14).map((v, i) => (
              <span key={i} className="w-2.5 rounded-t-md bg-lime-300/90" style={{ height: `${Math.max(18, (v / max) * 100)}%` }} />
            ))}
            {barras.length === 0 && <span className="text-xs text-white/60">Sem valores no período</span>}
          </span>
        )}
        <span className="mt-3 block text-xs font-bold">{acao} →</span>
      </button>
    );
  }
  return (
    <button type="button" data-testid={dataTestId} onClick={onClick} aria-pressed={ativo === undefined ? undefined : ativo}
      aria-label={`${label}: ${valor}. ${acao}`}
      className={`group rounded-3xl border bg-white p-5 text-left shadow-[0_2px_16px_rgba(16,59,52,0.06)] transition hover:-translate-y-0.5 hover:shadow-[0_10px_28px_rgba(16,59,52,0.12)] focus:outline-none focus-visible:ring-2 focus-visible:ring-green-600 ${ativo ? 'border-green-600 ring-1 ring-green-600' : 'border-gray-200/80'}`}>
      <span className="flex items-start justify-between">
        {Icon
          ? <span className={`grid h-10 w-10 place-items-center rounded-2xl ${alerta ? 'bg-red-50 text-red-600' : 'bg-green-50 text-green-700'}`}><Icon size={19} /></span>
          : <span />}
        <ArrowUpRight size={16} className="text-gray-300 transition group-hover:text-green-700" />
      </span>
      <span className="mt-4 block text-xs font-semibold uppercase tracking-wide text-gray-400">{label}</span>
      <span className={`mt-1 block text-[28px] font-extrabold leading-none tabular-nums ${cor || 'text-gray-900'}`}>{valor}</span>
      {sub && <span className="mt-2 block text-xs text-gray-500">{sub}</span>}
      {pct !== undefined && (
        <span className="mt-3 block h-1.5 overflow-hidden rounded-full bg-gray-100">
          <span className={`block h-full rounded-full ${alerta ? 'bg-gradient-to-r from-red-500 to-orange-400' : 'bg-gradient-to-r from-green-700 to-lime-500'}`} style={{ width: `${Math.min(100, Math.max(pct ? 4 : 0, pct))}%` }} />
        </span>
      )}
      <span className="mt-3 block text-xs font-bold text-green-700">{acao} →</span>
    </button>
  );
};
