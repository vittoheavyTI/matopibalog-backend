import React, { useId, useMemo, useState } from 'react';
import { ChevronDown, Filter, Search } from 'lucide-react';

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


export type OpcaoComboboxParametro = { valor: string; label: string };

const normalizarBusca = (texto: string) =>
  texto.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

/**
 * Combobox pesquisável do card de parâmetros (padrão Relatórios).
 *
 * Substitui o `<select>` nativo quando a lista é grande (ex.: motoristas):
 * o operador escreve o nome para procurar, sem diferenciar acento ou caixa
 * ("joao" encontra "João"), a opção de todos ("Todos os Motoristas") fica
 * sempre no topo da lista e, antes de digitar, aparecem os recentes.
 * Filtra só as opções já carregadas pela tela, respeitando as permissões
 * de quem chamou. Teclado: setas navegam, Enter seleciona, Escape fecha.
 */
export const ComboboxParametro: React.FC<{
  valor: string;
  opcoes: OpcaoComboboxParametro[];
  onChange: (valor: string) => void;
  /** Valor que representa "todos" nesta tela ('' na Rentabilidade, 'todos' em Relatórios). */
  valorTodos?: string;
  rotuloTodos?: string;
  placeholder?: string;
  /** Opções recentes (até 5), exibidas antes de digitar. */
  recentes?: OpcaoComboboxParametro[];
  /**
   * Chave de localStorage dos recentes deste aparelho. Quando informada, o
   * próprio combobox lê/grava os últimos 5 selecionados (padrão Relatórios),
   * sem cada tela repetir a lógica.
   */
  chaveRecentes?: string;
  ariaLabel?: string;
}> = ({
  valor,
  opcoes,
  onChange,
  valorTodos = '',
  rotuloTodos = 'Todos',
  placeholder = 'Buscar...',
  recentes = [],
  chaveRecentes,
  ariaLabel,
}) => {
  const [busca, setBusca] = useState('');
  const [aberto, setAberto] = useState(false);
  const [destacado, setDestacado] = useState(0);
  const [recentesIds, setRecentesIds] = useState<string[]>(() => {
    if (!chaveRecentes) return [];
    try { return JSON.parse(localStorage.getItem(chaveRecentes) || '[]'); } catch { return []; }
  });
  const listaId = useId();

  const rotuloSelecionado = valor === valorTodos
    ? rotuloTodos
    : (opcoes.find((o) => o.valor === valor)?.label || rotuloTodos);

  const termo = normalizarBusca(busca);
  const filtradas = useMemo(
    () => (termo ? opcoes.filter((o) => normalizarBusca(o.label).includes(termo)) : []),
    [opcoes, termo],
  );
  const recentesBase = recentes.length
    ? recentes
    : recentesIds
      .map((id) => opcoes.find((o) => o.valor === id))
      .filter(Boolean) as OpcaoComboboxParametro[];
  const recentesVisiveis = recentesBase.filter((r) => opcoes.some((o) => o.valor === r.valor)).slice(0, 5);

  // Lista navegável: "Todos" sempre primeiro; depois recentes (sem busca)
  // ou os resultados da busca (limitados a 10, como em Relatórios).
  const navegaveis: (OpcaoComboboxParametro & { recente?: boolean })[] = [
    { valor: valorTodos, label: rotuloTodos },
    ...(termo
      ? filtradas.slice(0, 10)
      : recentesVisiveis.map((r) => ({ ...r, recente: true }))),
  ];

  const selecionar = (novoValor: string) => {
    if (chaveRecentes && novoValor !== valorTodos) {
      setRecentesIds((prev) => {
        const novo = [novoValor, ...prev.filter((x) => x !== novoValor)].slice(0, 5);
        try { localStorage.setItem(chaveRecentes, JSON.stringify(novo)); } catch { /* aparelho sem armazenamento */ }
        return novo;
      });
    }
    onChange(novoValor);
    setBusca('');
    setAberto(false);
    setDestacado(0);
  };

  const aoTeclar = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') { setAberto(false); return; }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!aberto) { setAberto(true); setBusca(''); return; }
      const passo = e.key === 'ArrowDown' ? 1 : -1;
      setDestacado((atual) => Math.min(Math.max(atual + passo, 0), navegaveis.length - 1));
      return;
    }
    if (e.key === 'Enter' && aberto && navegaveis[destacado]) {
      e.preventDefault();
      selecionar(navegaveis[destacado].valor);
    }
  };

  return (
    <div className="relative">
      <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" size={18} aria-hidden="true" />
      <input
        type="text"
        role="combobox"
        aria-expanded={aberto}
        aria-controls={listaId}
        aria-autocomplete="list"
        aria-label={ariaLabel}
        aria-activedescendant={aberto && navegaveis[destacado] ? `${listaId}-${destacado}` : undefined}
        value={aberto ? busca : rotuloSelecionado}
        onChange={(e) => { setBusca(e.target.value); setAberto(true); setDestacado(0); }}
        onFocus={() => { setAberto(true); setBusca(''); setDestacado(0); }}
        onBlur={() => setAberto(false)}
        onKeyDown={aoTeclar}
        placeholder={placeholder}
        autoComplete="off"
        className={`${classeCampoParametro} min-h-11 pl-10 pr-9`}
      />
      <ChevronDown className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-gray-400" size={16} aria-hidden="true" />
      {aberto && (
        <ul
          id={listaId}
          role="listbox"
          className="absolute z-30 mt-1 max-h-72 w-full overflow-auto rounded-xl border border-gray-200 bg-white shadow-lg"
        >
          {navegaveis.map((opcao, indice) => (
            <React.Fragment key={`${opcao.recente ? 'recente' : 'opcao'}-${opcao.valor || 'todos'}`}>
              {opcao.recente && indice === 1 && (
                <li aria-hidden="true" className="px-3 pb-1 pt-2 text-[9px] font-bold uppercase tracking-widest text-gray-400">
                  Recentes
                </li>
              )}
              <li
                id={`${listaId}-${indice}`}
                role="option"
                aria-selected={valor === opcao.valor}
                onMouseDown={(e) => { e.preventDefault(); selecionar(opcao.valor); }}
                onMouseEnter={() => setDestacado(indice)}
                className={`flex min-h-11 cursor-pointer items-center px-3 py-2.5 text-sm ${
                  indice === 0 ? 'font-bold text-gray-700' : 'text-gray-800'
                } ${indice === destacado ? 'bg-blue-50' : ''} ${valor === opcao.valor && indice > 0 ? 'font-semibold' : ''}`}
              >
                {opcao.label}
              </li>
            </React.Fragment>
          ))}
          {!termo && (
            <li aria-hidden="true" className="border-t border-gray-100 px-3 py-2 text-[11px] italic text-gray-400">
              Digite para buscar...
            </li>
          )}
          {termo && filtradas.length === 0 && (
            <li aria-hidden="true" className="px-3 py-2.5 text-sm text-gray-400">Nenhum resultado encontrado</li>
          )}
          {termo && filtradas.length > 10 && (
            <li aria-hidden="true" className="border-t border-gray-100 px-3 py-2 text-[11px] italic text-gray-400">
              Mostrando 10 resultados. Continue digitando para refinar.
            </li>
          )}
        </ul>
      )}
    </div>
  );
};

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
