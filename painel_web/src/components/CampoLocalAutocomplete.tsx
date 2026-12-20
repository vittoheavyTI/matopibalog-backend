import React, { useEffect, useRef, useState } from 'react';
import { MapPin } from 'lucide-react';
import api from '../api';

const TIPOS_PT_BR: Record<string, string> = {
  municipality: 'município', city: 'cidade', town: 'cidade', village: 'povoado',
  hamlet: 'povoado', suburb: 'bairro', neighbourhood: 'bairro', district: 'distrito',
  county: 'município', state: 'estado', country: 'país', locality: 'localidade',
  farm: 'fazenda', isolated_dwelling: 'sítio', allotments: 'chácara',
  industrial: 'área industrial', commercial: 'área comercial', residential: 'área residencial',
  house: 'endereço', street: 'rua', road: 'estrada', locality_: 'localidade', local: 'local',
};
export const tipoLocalPtBr = (tipo: string) => TIPOS_PT_BR[String(tipo || '').toLowerCase()] || 'local';

export type LocalSugerido = {
  nome: string;
  rotulo: string;
  tipo: string;
  latitude: number;
  longitude: number;
};

// Busca por nome (cidade, povoado, sítio, fazenda) via backend
// /estradas/locais (Photon/OSM com cache). Debounce + mínimo de 3 letras
// para respeitar o serviço gratuito; texto livre continua valendo se
// nada for escolhido.
export const CampoLocalAutocomplete: React.FC<{
  id: string;
  rotulo: string;
  valor: string;
  placeholder: string;
  inputCls: string;
  labelCls: string;
  aoDigitar: (texto: string) => void;
  aoEscolher?: (local: LocalSugerido) => void;
  ajuda?: string | null;
  disabled?: boolean;
}> = ({ id, rotulo, valor, placeholder, inputCls, labelCls, aoDigitar, aoEscolher, ajuda, disabled }) => {
  const [sugestoes, setSugestoes] = useState<LocalSugerido[]>([]);
  const [aberto, setAberto] = useState(false);
  const [buscando, setBuscando] = useState(false);
  const [destaque, setDestaque] = useState(-1);
  const requisicaoRef = useRef(0);
  const escolhidoRef = useRef('');

  useEffect(() => {
    const q = valor.trim();
    if (q.length < 3 || q === escolhidoRef.current) {
      setSugestoes([]);
      setAberto(false);
      return undefined;
    }
    const timer = window.setTimeout(() => {
      const requisicao = ++requisicaoRef.current;
      setBuscando(true);
      api.get('/estradas/locais', { params: { q } })
        .then(({ data }) => {
          if (requisicao !== requisicaoRef.current) return;
          const locais = (Array.isArray(data?.locais) ? data.locais : [])
            .filter((l: LocalSugerido) => Number.isFinite(l?.latitude) && Number.isFinite(l?.longitude));
          setSugestoes(locais);
          setDestaque(locais.length ? 0 : -1);
          setAberto(true);
        })
        .catch(() => {
          if (requisicao === requisicaoRef.current) {
            setSugestoes([]);
            setAberto(false);
          }
        })
        .finally(() => {
          if (requisicao === requisicaoRef.current) setBuscando(false);
        });
    }, 450);
    return () => window.clearTimeout(timer);
  }, [valor]);

  const escolher = (local: LocalSugerido) => {
    escolhidoRef.current = local.rotulo;
    setAberto(false);
    setSugestoes([]);
    if (aoEscolher) aoEscolher(local); else aoDigitar(local.rotulo);
  };

  return (
    <div className="relative">
      <label htmlFor={id} className={labelCls}>{rotulo}</label>
      <input
        id={id}
        className={inputCls}
        value={valor}
        placeholder={placeholder}
        autoComplete="off"
        disabled={disabled}
        role="combobox"
        aria-expanded={aberto && sugestoes.length > 0}
        aria-controls={`${id}-sugestoes`}
        aria-activedescendant={destaque >= 0 ? `${id}-opcao-${destaque}` : undefined}
        onChange={(e) => { escolhidoRef.current = ''; aoDigitar(e.target.value); }}
        onFocus={() => { if (sugestoes.length) setAberto(true); }}
        onBlur={() => window.setTimeout(() => setAberto(false), 150)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' && sugestoes.length) {
            e.preventDefault();
            setAberto(true);
            setDestaque((d) => Math.min(sugestoes.length - 1, d + 1));
          } else if (e.key === 'ArrowUp' && sugestoes.length) {
            e.preventDefault();
            setDestaque((d) => Math.max(0, d - 1));
          } else if (e.key === 'Enter' && aberto && destaque >= 0 && sugestoes[destaque]) {
            e.preventDefault();
            escolher(sugestoes[destaque]);
          } else if (e.key === 'Escape') {
            setAberto(false);
          }
        }}
      />
      {ajuda !== null && (
        <p className="mt-1 text-xs text-gray-500">
          {ajuda || 'Digite o nome e escolha na lista, cole a localização ou marque no mapa abaixo.'}
          {buscando ? ' Buscando…' : ''}
        </p>
      )}
      {aberto && sugestoes.length > 0 && (
        <ul
          id={`${id}-sugestoes`}
          role="listbox"
          aria-label={`Sugestões para ${rotulo}`}
          className="absolute z-20 mt-1 max-h-64 w-full overflow-auto rounded-xl border border-[#ddd6c6] bg-white shadow-lg"
        >
          {sugestoes.map((local, indice) => (
            <li key={`${local.rotulo}-${local.latitude}-${local.longitude}`} role="presentation">
              <button
                type="button"
                id={`${id}-opcao-${indice}`}
                role="option"
                aria-selected={indice === destaque}
                className={`flex min-h-11 w-full items-start gap-2 px-3 py-2 text-left text-sm ${indice === destaque ? 'bg-[#eef3ec]' : 'bg-white'}`}
                onMouseDown={(e) => { e.preventDefault(); escolher(local); }}
                onMouseEnter={() => setDestaque(indice)}
              >
                <MapPin size={15} className="mt-0.5 shrink-0 text-green-700" aria-hidden="true" />
                <span>
                  <span className="font-semibold text-gray-800">{local.rotulo}</span>
                  <span className="block text-xs text-gray-500">{tipoLocalPtBr(local.tipo)}</span>
                </span>
              </button>
            </li>
          ))}
          <li className="border-t border-[#f2ead8] px-3 py-1 text-[11px] text-gray-400">
            © OpenStreetMap contributors (ODbL) · busca Photon
          </li>
        </ul>
      )}
    </div>
  );
};
