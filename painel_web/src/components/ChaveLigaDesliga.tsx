import React from 'react';

// Padrão visual de liga/desliga do painel: card claro com título, descrição
// e chave (switch) à direita. Extraído do modal de edição de motorista
// ("Motorista pode finalizar frete pelo app") para reutilização consistente.
export const ChaveLigaDesliga: React.FC<{
  titulo: string;
  descricao: string;
  ligado: boolean;
  aoAlterar: (ligado: boolean) => void;
  desabilitado?: boolean;
}> = ({ titulo, descricao, ligado, aoAlterar, desabilitado }) => (
  <div className="flex items-center justify-between bg-blue-50 border border-blue-100 rounded-xl px-4 py-3">
    <div>
      <p className="text-sm font-semibold text-blue-800">{titulo}</p>
      <p className="text-xs text-blue-600 mt-0.5">{descricao}</p>
    </div>
    <button
      type="button"
      role="switch"
      aria-checked={ligado}
      aria-label={titulo}
      disabled={desabilitado}
      onClick={() => aoAlterar(!ligado)}
      className={`relative inline-flex h-6 w-11 shrink-0 ml-4 items-center rounded-full transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 disabled:opacity-50 disabled:cursor-not-allowed ${ligado ? 'bg-blue-600' : 'bg-gray-300'}`}
    >
      <span className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${ligado ? 'translate-x-6' : 'translate-x-1'}`} />
    </button>
  </div>
);
