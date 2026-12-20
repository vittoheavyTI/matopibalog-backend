import React from 'react';
import { ExternalLink, MapPin } from 'lucide-react';
import type { Coordenadas } from '../utils/localizacaoColada';
import { formatarCoordenadas } from '../utils/localizacaoColada';
import type { MapaMesaConfig } from '../utils/mapaMesa';
import { urlAbrirMapa, urlMapaEmbutido } from '../utils/mapaMesa';

export type PontoMapaMesa = Coordenadas & { rotulo: string };

// Mapa embutido da Mesa (OpenStreetMap, sem chave/custo). Atualiza sozinho
// quando as coordenadas mudam (colar localização, editar ponto). Se o
// super-admin desligar o mapa na config da plataforma, sobra a lista de
// coordenadas com link — a operação nunca fica sem a localização.
export const MapaMesa: React.FC<{
  pontos: PontoMapaMesa[];
  config: MapaMesaConfig;
}> = ({ pontos, config }) => {
  const validos = pontos.filter(
    (p) => Number.isFinite(p.latitude) && Number.isFinite(p.longitude),
  );
  if (!validos.length) return null;
  const url = config.provedor === 'osm' ? urlMapaEmbutido(validos) : null;

  return (
    <div className="mt-3 overflow-hidden rounded-2xl border border-[#ddd6c6] bg-white">
      {url ? (
        <iframe
          key={url}
          title="Mapa da origem e dos pontos de coleta (OpenStreetMap)"
          src={url}
          className="h-64 w-full border-0"
          loading="lazy"
          referrerPolicy="no-referrer-when-downgrade"
        />
      ) : (
        <p className="p-3 text-sm text-gray-500">
          Mapa embutido desligado pelo administrador da plataforma. As
          coordenadas abaixo continuam valendo para a chamada.
        </p>
      )}
      <ul className="grid gap-1 p-3 text-sm text-gray-700">
        {validos.map((ponto, indice) => (
          <li key={`${ponto.rotulo}-${indice}`} className="flex flex-wrap items-center gap-x-2">
            <MapPin size={15} className="text-green-700" aria-hidden="true" />
            <span className="font-semibold">{ponto.rotulo}</span>
            <span>{formatarCoordenadas(ponto)}</span>
            <a
              href={urlAbrirMapa(ponto)}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 font-semibold text-green-800 underline"
            >
              Abrir no mapa <ExternalLink size={13} aria-hidden="true" />
            </a>
          </li>
        ))}
      </ul>
      {url && (
        <p className="border-t border-[#f2ead8] px-3 py-2 text-xs text-gray-500">
          Mapa © OpenStreetMap contributors (ODbL), sem chave de API. Arraste
          e use o zoom para conferir; o marcador é o primeiro ponto.
        </p>
      )}
    </div>
  );
};
