import React from 'react';
import { Filter } from 'lucide-react';

/**
 * Card de parâmetros/filtros único do sistema — padrão validado na página
 * Relatórios (card "Parâmetros": título em caixa alta com ícone de filtro,
 * rótulos em caixa alta, campos grandes arredondados, opções segmentadas e
 * ação primária + "Limpar filtros" em largura total).
 *
 * Toda tela com filtros semelhantes usa este componente (Relatórios,
 * Rentabilidade, Acerto de Motoristas, Torre de Controle) em vez de montar
 * o card à mão, para o visual não divergir entre páginas. As cores seguem
 * os tokens do tema (classes neutras remapeadas pela Edição de Interface).
 */

/** Classe padrão de input/select dentro do card de parâmetros. */
export const classeCampoParametro =
  'w-full rounded-xl border bg-white px-3 py-2.5 text-sm text-gray-800 outline-none transition focus:border-blue-500 focus:ring-2 focus:ring-blue-100';

export const CardParametros: React.FC<{
  titulo?: string;
  descricao?: string;
  className?: string;
  children: React.ReactNode;
}> = ({ titulo = 'Parâmetros', descricao, className = '', children }) => (
  <section
    aria-label={titulo}
    className={`rounded-2xl border border-gray-100 bg-white p-4 shadow-sm ${className}`}
  >
    <h3 className="mb-4 flex items-center text-sm font-bold uppercase tracking-widest text-gray-400">
      <Filter size={16} className="mr-2" aria-hidden="true" /> {titulo}
    </h3>
    {descricao && <p className="-mt-2 mb-4 text-xs text-gray-500">{descricao}</p>}
    <div className="space-y-4">{children}</div>
  </section>
);

/** Rótulo padrão de campo do card (caixa alta, como em Relatórios). */
export const CampoParametro: React.FC<{
  label: string;
  className?: string;
  children: React.ReactNode;
}> = ({ label, className = '', children }) => (
  <label className={`block ${className}`}>
    <span className="mb-2 block text-xs font-bold uppercase text-gray-500">{label}</span>
    {children}
  </label>
);

/** Opções segmentadas (ex.: Mensal / Anual / Período Personalizado). */
export const OpcoesParametro: React.FC<{
  label: string;
  valor: string;
  onChange: (valor: string) => void;
  opcoes: { valor: string; label: string; larguraTotal?: boolean }[];
}> = ({ label, valor, onChange, opcoes }) => (
  <div>
    <span className="mb-2 block text-xs font-bold uppercase text-gray-500">{label}</span>
    <div className="grid grid-cols-2 gap-2" role="group" aria-label={label}>
      {opcoes.map((opcao) => {
        const ativo = valor === opcao.valor;
        return (
          <button
            key={opcao.valor}
            type="button"
            aria-pressed={ativo}
            onClick={() => onChange(opcao.valor)}
            className={`min-h-11 rounded-lg border p-2 text-xs font-bold transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${
              opcao.larguraTotal ? 'col-span-2' : ''
            } ${ativo ? 'border-blue-200 bg-blue-50 text-blue-600' : 'text-gray-600 hover:bg-gray-50'}`}
          >
            {opcao.label}
          </button>
        );
      })}
    </div>
  </div>
);

/** Ação primária do card (ex.: "Gerar Relatório PDF"). */
export const BotaoPrimarioParametro: React.FC<
  React.ButtonHTMLAttributes<HTMLButtonElement> & { larguraTotal?: boolean }
> = ({ larguraTotal = true, className = '', type = 'button', ...props }) => (
  <button
    type={type}
    {...props}
    className={`${larguraTotal ? 'w-full' : 'px-5'} flex min-h-11 items-center justify-center rounded-xl bg-green-700 py-3 font-bold text-white shadow-lg shadow-green-100 transition-all hover:bg-green-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-green-600 active:scale-95 disabled:cursor-not-allowed disabled:bg-gray-100 disabled:text-gray-400 disabled:shadow-none ${className}`}
  />
);

/** Ação secundária do card (ex.: "Limpar filtros", "Atualizar"). */
export const BotaoSecundarioParametro: React.FC<
  React.ButtonHTMLAttributes<HTMLButtonElement> & { larguraTotal?: boolean }
> = ({ larguraTotal = true, className = '', type = 'button', ...props }) => (
  <button
    type={type}
    {...props}
    className={`${larguraTotal ? 'w-full' : 'px-5'} flex min-h-11 items-center justify-center rounded-xl border border-gray-200 py-2.5 font-bold text-gray-500 transition-all hover:bg-gray-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 active:scale-95 disabled:cursor-not-allowed disabled:opacity-50 ${className}`}
  />
);
