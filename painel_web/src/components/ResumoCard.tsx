import React from 'react';
import { ArrowUpRight, TrendingUp } from 'lucide-react';

/**
 * Card de métrica único do sistema — design validado no Financeiro
 * (PR #545/#546) replicado para todas as telas, na direção B aprovada
 * (2026-12-14): cartão branco quente com relevo tátil sobre fundo areia,
 * âncora maior com filete mostarda (hierarquia desigual, sem cards iguais
 * de template), número tabular, progresso sólido e ação que resolve.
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
        className={`group relative overflow-hidden vidro-forte-matopiba resumo-ancora-matopiba p-5 text-left text-gray-900 transition-shadow ${ativo ? 'ring-2 ring-green-700 ring-offset-1' : ''}`}>
        <span className="flex items-start justify-between">
          {Icon && <span className="grid h-10 w-10 place-items-center rounded-lg bg-green-50 text-green-700 ring-1 ring-green-100"><Icon size={19} /></span>}
          {badge && <span className="inline-flex items-center gap-1 rounded-full bg-green-50 text-green-700 ring-1 ring-green-100 px-2 py-1 text-[11px] font-bold"><TrendingUp size={12} />{badge}</span>}
        </span>
        <span className="mt-4 block text-xs font-semibold uppercase tracking-wide text-gray-500">{label}</span>
        <span className="mt-1 block text-[34px] font-bold leading-none tracking-tight tabular-nums text-green-800">{valor}</span>
        {sub && <span className="mt-2 block text-xs text-gray-500">{sub}</span>}
        {barras && (
          <span className="mt-4 flex h-9 items-end gap-1" aria-hidden="true">
            {[...barras].sort((a, b) => a - b).slice(-14).map((v, i) => (
              <span key={i} className="w-2.5 rounded-t-md bg-green-500/80" style={{ height: `${Math.max(18, (v / max) * 100)}%` }} />
            ))}
            {barras.length === 0 && <span className="text-xs text-gray-400">Sem valores no período</span>}
          </span>
        )}
        <span className="mt-3 block text-xs font-bold text-green-700">{acao} →</span>
      </button>
    );
  }
  return (
    <button type="button" data-testid={dataTestId} onClick={onClick} aria-pressed={ativo === undefined ? undefined : ativo}
      aria-label={`${label}: ${valor}. ${acao}`}
      className={`group vidro-matopiba p-4 text-left transition-shadow hover:shadow-[0_4px_14px_rgba(46,40,24,0.16)] ${ativo ? 'ring-2 ring-green-700' : ''}`}>
      <span className="flex items-start justify-between">
        {Icon
          ? <span className={`grid h-9 w-9 place-items-center rounded-lg ${alerta ? 'bg-red-50 text-red-600' : 'bg-green-50 text-green-700'}`}><Icon size={18} /></span>
          : <span />}
        <ArrowUpRight size={16} className="text-gray-400 transition group-hover:text-green-700" />
      </span>
      <span className="mt-3 block text-xs font-semibold uppercase tracking-wide text-gray-500">{label}</span>
      <span className={`mt-1 block text-[28px] font-bold leading-none tracking-tight tabular-nums ${cor || 'text-gray-900'}`}>{valor}</span>
      {sub && <span className="mt-2 block text-xs text-gray-500">{sub}</span>}
      {pct !== undefined && (
        <span className="mt-3 block h-1.5 overflow-hidden rounded-full bg-gray-100">
          <span className={`block h-full rounded-full ${alerta ? 'bg-red-600' : 'bg-green-600'}`} style={{ width: `${Math.min(100, Math.max(pct ? 4 : 0, pct))}%` }} />
        </span>
      )}
      <span className="mt-3 block text-xs font-bold text-green-700">{acao} →</span>
    </button>
  );
};
