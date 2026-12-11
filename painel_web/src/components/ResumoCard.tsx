import React from 'react';

/**
 * Card de resumo clicável — padrão único da macrofrente de interface
 * (Dashboard/Frota/Rentabilidade): contador nunca é só demonstrativo;
 * clicar filtra, seleciona ou leva ao item onde a pendência se resolve.
 * `ancora` = card escuro de destaque (um por tela); `ativo` = filtro
 * vigente (aria-pressed + anel), para o operador saber onde está.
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
}> = ({ label, valor, sub, cor, ancora, ativo, acao, onClick }) => (
  <button
    type="button"
    onClick={onClick}
    aria-pressed={ativo === undefined ? undefined : ativo}
    aria-label={`${label}: ${valor}. ${acao}`}
    className={`${ancora ? 'bg-emerald-800 border-emerald-800 text-white' : 'bg-white border-gray-200'} ${ativo ? 'ring-2 ring-green-600 ring-offset-1' : ''} rounded-2xl border p-4 shadow-sm text-left min-h-[104px] transition hover:shadow-md focus:outline-none focus-visible:ring-2 focus-visible:ring-green-600`}
  >
    <span className={`block text-[11px] font-medium ${ancora ? 'text-white/75' : 'text-gray-500'}`}>{label}</span>
    <span className={`block text-xl font-bold tabular-nums ${ancora ? 'text-white' : (cor || 'text-gray-800')}`}>{valor}</span>
    {sub && <span className={`block text-[11px] ${ancora ? 'text-white/70' : 'text-gray-400'}`}>{sub}</span>}
    <span className={`mt-2 block text-[11px] font-semibold ${ancora ? 'text-white' : 'text-green-700'}`}>{acao} →</span>
  </button>
);
