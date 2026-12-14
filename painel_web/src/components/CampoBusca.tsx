import React from 'react';
import { Search, X } from 'lucide-react';

// Campo de busca compartilhado — extraído do padrão-ouro de Motoristas:
// lupa, limpar (X) com alvo ≥44px, Escape limpa, contagem de resultados
// com role="status" e type="search". A página dona do estado e do filtro;
// aqui só mora a apresentação/comportamento do campo.
export interface CampoBuscaProps {
  id: string;
  valor: string;
  aoMudar: (valor: string) => void;
  placeholder: string;
  /** Rótulo acessível (sr-only). Ex.: "Pesquisar motorista". */
  rotulo: string;
  /** Total encontrado; a contagem só aparece com busca ativa. */
  contagem?: number;
  /** Substantivo da contagem. Ex.: "motorista(s)". Padrão: "resultado(s)". */
  rotuloContagem?: string;
  className?: string;
}

export const CampoBusca: React.FC<CampoBuscaProps> = ({
  id,
  valor,
  aoMudar,
  placeholder,
  rotulo,
  contagem,
  rotuloContagem = 'resultado(s)',
  className = '',
}) => (
  <div className={className}>
    <div className="relative">
      <label htmlFor={id} className="sr-only">{rotulo}</label>
      <Search
        size={18}
        className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none"
        aria-hidden="true"
      />
      <input
        id={id}
        type="search"
        autoComplete="off"
        value={valor}
        onChange={(e) => aoMudar(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Escape') aoMudar(''); }}
        placeholder={placeholder}
        className="w-full min-h-[44px] rounded-xl border border-gray-200 bg-white py-2.5 pl-10 pr-11 text-sm text-gray-700 outline-none focus:border-green-700"
      />
      {valor && (
        <button
          type="button"
          aria-label="Limpar busca"
          onClick={() => aoMudar('')}
          className="absolute right-0 top-1/2 flex min-h-[44px] min-w-[44px] -translate-y-1/2 items-center justify-center rounded-lg text-gray-400 hover:text-gray-700"
        >
          <X size={18} />
        </button>
      )}
    </div>
    {valor && contagem !== undefined && (
      <p className="mt-2 text-sm text-gray-500" role="status">
        {contagem} {rotuloContagem} encontrado(s) para “{valor}”.
      </p>
    )}
  </div>
);
