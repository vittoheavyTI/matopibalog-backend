import React from 'react';
import { ResumoCard } from './ResumoCard';

// Métricas no padrão validado do Financeiro (PR #545/#546): card âncora
// escuro, cards brancos clicáveis que filtram/resolvem na própria tela,
// barras em gradiente e donut com legenda clicável. Só dados reais.

export const CartaoAncora: React.FC<{
  label: string; valor: string; badge?: string; acao: string;
  onClick: () => void; Icon: any; barras?: number[];
}> = ({ label, valor, badge, acao, onClick, Icon, barras = [] }) => (
  <ResumoCard ancora label={label} valor={valor} badge={badge} acao={acao} onClick={onClick} Icon={Icon} barras={barras} />
);

export const CartaoMetrica: React.FC<{
  label: string; valor: string; sub: string; acao: string; onClick: () => void;
  Icon: any; pct?: number; alerta?: boolean; destaque?: boolean; ativo?: boolean;
}> = ({ label, valor, sub, acao, onClick, Icon, pct, alerta = false, destaque = false, ativo = false }) => (
  <ResumoCard label={label} valor={valor} sub={sub} acao={acao} onClick={onClick} Icon={Icon}
    pct={pct} alerta={alerta} ativo={ativo} cor={alerta && destaque ? 'text-red-600' : undefined} />
);

export const SecaoGrafico: React.FC<{ titulo: string; ariaLabel?: string; children: React.ReactNode }> = ({ titulo, ariaLabel, children }) => (
  <section className="rounded-3xl border border-gray-200/80 bg-white p-5 shadow-[0_2px_16px_rgba(16,59,52,0.06)]" aria-label={ariaLabel || titulo}>
    <h3 className="mb-4 font-extrabold text-gray-900">{titulo}</h3>
    {children}
  </section>
);

export const BarraMetrica: React.FC<{
  label: string; valorTexto: string; pctBarra: number; onClick?: () => void; ariaLabel?: string;
}> = ({ label, valorTexto, pctBarra, onClick, ariaLabel }) => {
  const conteudo = <>
    <span className="mb-1.5 flex justify-between gap-2 text-xs">
      <span className="truncate font-semibold text-gray-700">{label}</span>
      <span className="tabular-nums font-extrabold text-gray-900">{valorTexto}</span>
    </span>
    <span className="block h-2.5 overflow-hidden rounded-full bg-gray-100">
      <span className="block h-full rounded-full bg-gradient-to-r from-emerald-900 via-green-700 to-lime-500" style={{ width: `${Math.max(4, Math.min(100, pctBarra))}%` }} />
    </span>
  </>;
  return onClick
    ? <button type="button" onClick={onClick} aria-label={ariaLabel} className="w-full rounded-2xl p-2 text-left transition hover:bg-green-50/60 focus:outline-none focus-visible:ring-2 focus-visible:ring-green-600">{conteudo}</button>
    : <div className="p-2">{conteudo}</div>;
};

export interface FatiaDonut { chave: string; label: string; n: number; cor: string; onClick: () => void; acao: string; }

export const DonutStatus: React.FC<{ fatias: FatiaDonut[]; total: number; centroLabel: string }> = ({ fatias, total, centroLabel }) => {
  if (!fatias.length) return <span className="text-sm text-gray-400">Nenhum dado carregado.</span>;
  let offset = 0; const circ = 2 * Math.PI * 40;
  return (
    <div className="flex flex-wrap items-center gap-5">
      <div className="relative h-[118px] w-[118px] shrink-0" role="img" aria-label={fatias.map(f => `${f.label}: ${f.n}`).join(', ')}>
        <svg viewBox="0 0 100 100" className="h-full w-full -rotate-90">
          <circle cx="50" cy="50" r="40" fill="none" stroke="#f3f4f6" strokeWidth="13" />
          {fatias.map(f => {
            const frac = total ? f.n / total : 0; const dash = frac * circ;
            const el = <circle key={f.chave} cx="50" cy="50" r="40" fill="none" stroke={f.cor} strokeWidth="13" strokeDasharray={`${Math.max(0, dash - 2)} ${circ - dash + 2}`} strokeDashoffset={-offset} strokeLinecap="round" />;
            offset += dash; return el;
          })}
        </svg>
        <div className="absolute inset-0 grid place-items-center text-center">
          <div><div className="text-2xl font-extrabold tabular-nums text-gray-900">{total}</div>
          <div className="text-[10px] font-semibold uppercase tracking-wide text-gray-400">{centroLabel}</div></div>
        </div>
      </div>
      <div className="min-w-[170px] flex-1 space-y-1.5">
        {fatias.map(f => (
          <button key={f.chave} type="button" onClick={f.onClick} aria-label={`${f.label}: ${f.n}. ${f.acao}`}
            className="flex min-h-[44px] w-full items-center gap-2.5 rounded-2xl px-3 text-left text-sm transition hover:bg-green-50/60 focus:outline-none focus-visible:ring-2 focus-visible:ring-green-600">
            <span className="h-2.5 w-2.5 rounded-full" style={{ background: f.cor }} />
            <span className="flex-1 font-semibold capitalize text-gray-700">{f.label}</span>
            <span className="tabular-nums font-extrabold text-gray-900">{f.n}</span>
            <span className="w-10 text-right text-xs tabular-nums text-gray-400">{total ? ((f.n / total) * 100).toFixed(0) : 0}%</span>
          </button>
        ))}
      </div>
    </div>
  );
};
