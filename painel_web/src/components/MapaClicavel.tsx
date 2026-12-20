import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Minus, Plus } from 'lucide-react';
import type { Coordenadas } from '../utils/localizacaoColada';

export type PontoMapaClicavel = Coordenadas & { rotulo: string; cor?: string };

const TILE = 256;
const CENTRO_PADRAO = { latitude: -12.15, longitude: -45.8 }; // oeste baiano

const mundoX = (lng: number, zoom: number) => ((lng + 180) / 360) * TILE * 2 ** zoom;
const mundoY = (lat: number, zoom: number) => {
  const rad = (Math.max(-85, Math.min(85, lat)) * Math.PI) / 180;
  return ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * TILE * 2 ** zoom;
};
const lngDeX = (x: number, zoom: number) => (x / (TILE * 2 ** zoom)) * 360 - 180;
const latDeY = (y: number, zoom: number) => {
  const n = Math.PI - (2 * Math.PI * y) / (TILE * 2 ** zoom);
  return (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
};

function enquadrar(pontos: Coordenadas[], largura: number, altura: number) {
  if (!pontos.length) return { centro: CENTRO_PADRAO, zoom: 7 };
  const lats = pontos.map((p) => p.latitude);
  const lngs = pontos.map((p) => p.longitude);
  const centro = {
    latitude: (Math.min(...lats) + Math.max(...lats)) / 2,
    longitude: (Math.min(...lngs) + Math.max(...lngs)) / 2,
  };
  for (let zoom = 15; zoom >= 4; zoom -= 1) {
    const dx = Math.abs(mundoX(Math.max(...lngs), zoom) - mundoX(Math.min(...lngs), zoom));
    const dy = Math.abs(mundoY(Math.min(...lats), zoom) - mundoY(Math.max(...lats), zoom));
    if (dx <= largura * 0.82 && dy <= altura * 0.82) return { centro, zoom };
  }
  return { centro, zoom: 4 };
}

// Mapa OpenStreetMap clicável sem biblioteca pesada: tiles + SVG do
// trecho/marcadores. Clique (sem arrastar) marca o ponto pedido;
// arrastar move, botões dão zoom. Atribuição ODbL visível.
export const MapaClicavel: React.FC<{
  pontos: PontoMapaClicavel[];
  geometria?: Coordenadas[];
  aoClicar?: (ponto: Coordenadas) => void;
  instrucaoClique?: string;
}> = ({ pontos, geometria = [], aoClicar, instrucaoClique }) => {
  const caixaRef = useRef<HTMLDivElement | null>(null);
  const [tamanho, setTamanho] = useState({ largura: 800, altura: 320 });
  const [vista, setVista] = useState(() => enquadrar([...pontos, ...geometria], 800, 320));
  const arrastoRef = useRef<{ x: number; y: number; moveu: boolean } | null>(null);
  const tamanhoRef = useRef(tamanho);
  tamanhoRef.current = tamanho;
  const assinatura = useMemo(
    () => [...pontos, ...geometria].map((p) => `${p.latitude},${p.longitude}`).join(';'),
    [pontos, geometria],
  );

  useEffect(() => {
    const el = caixaRef.current;
    if (!el) return undefined;
    const medir = () => setTamanho({ largura: el.clientWidth || 800, altura: 320 });
    medir();
    window.addEventListener('resize', medir);
    return () => window.removeEventListener('resize', medir);
  }, []);

  // Ctrl + rodinha amplia/reduz mirando o ponteiro. Precisa ser listener
  // NATIVO com passive:false: o onWheel do React é registrado como passivo
  // na raiz, então o preventDefault era ignorado e o Chrome fazia zoom da
  // página inteira em vez do mapa (defeito visto em produção 2026-12-20).
  useEffect(() => {
    const el = caixaRef.current;
    if (!el) return undefined;
    const aoRolar = (e: WheelEvent) => {
      if (!e.ctrlKey || !e.deltaY) return;
      e.preventDefault();
      e.stopPropagation();
      const rect = el.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;
      const { largura, altura } = tamanhoRef.current;
      setVista((v) => {
        const zoom = Math.max(4, Math.min(17, v.zoom + (e.deltaY < 0 ? 1 : -1)));
        if (zoom === v.zoom) return v;
        // Mantém o ponto sob o ponteiro parado na tela ao trocar o zoom.
        const escala = 2 ** (zoom - v.zoom);
        const pontoX = (mundoX(v.centro.longitude, v.zoom) - largura / 2 + px) * escala;
        const pontoY = (mundoY(v.centro.latitude, v.zoom) - altura / 2 + py) * escala;
        return {
          zoom,
          centro: {
            longitude: lngDeX(pontoX - (px - largura / 2), zoom),
            latitude: latDeY(pontoY - (py - altura / 2), zoom),
          },
        };
      });
    };
    el.addEventListener('wheel', aoRolar, { passive: false });
    return () => el.removeEventListener('wheel', aoRolar);
  }, []);

  useEffect(() => {
    if (assinatura) setVista(enquadrar([...pontos, ...geometria], tamanho.largura, tamanho.altura));
    // Reenquadra quando origem/destino/trecho mudam, não a cada render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [assinatura]);

  const { centro, zoom } = vista;
  const centroX = mundoX(centro.longitude, zoom);
  const centroY = mundoY(centro.latitude, zoom);
  const origemX = centroX - tamanho.largura / 2;
  const origemY = centroY - tamanho.altura / 2;
  const maxTile = 2 ** zoom;
  const tiles: { x: number; y: number; left: number; top: number }[] = [];
  for (let tx = Math.floor(origemX / TILE); tx * TILE < origemX + tamanho.largura; tx += 1) {
    for (let ty = Math.floor(origemY / TILE); ty * TILE < origemY + tamanho.altura; ty += 1) {
      if (ty < 0 || ty >= maxTile) continue;
      tiles.push({
        x: ((tx % maxTile) + maxTile) % maxTile,
        y: ty,
        left: tx * TILE - origemX,
        top: ty * TILE - origemY,
      });
    }
  }
  const projetar = (p: Coordenadas) => ({
    x: mundoX(p.longitude, zoom) - origemX,
    y: mundoY(p.latitude, zoom) - origemY,
  });
  const linha = geometria.map((p) => {
    const { x, y } = projetar(p);
    return `${x},${y}`;
  }).join(' ');

  const pontoDoEvento = (e: React.PointerEvent) => {
    const rect = caixaRef.current?.getBoundingClientRect();
    if (!rect) return null;
    return {
      latitude: latDeY(origemY + (e.clientY - rect.top), zoom),
      longitude: lngDeX(origemX + (e.clientX - rect.left), zoom),
    };
  };

  return (
    <div className="mt-3">
      <div
        ref={caixaRef}
        role={aoClicar ? 'button' : 'img'}
        aria-label={instrucaoClique || 'Mapa do trecho entre origem e destino'}
        tabIndex={aoClicar ? 0 : undefined}
        data-mapa-zoom={zoom}
        className="relative h-80 w-full touch-none select-none overflow-hidden rounded-2xl border border-[#ddd6c6] bg-[#e9e1cf]"
        onPointerDown={(e) => { arrastoRef.current = { x: e.clientX, y: e.clientY, moveu: false }; }}
        onPointerMove={(e) => {
          const arrasto = arrastoRef.current;
          if (!arrasto || e.buttons !== 1) return;
          const dx = e.clientX - arrasto.x;
          const dy = e.clientY - arrasto.y;
          if (Math.abs(dx) + Math.abs(dy) > 4) arrasto.moveu = true;
          if (arrasto.moveu) {
            setVista((v) => ({
              zoom: v.zoom,
              centro: {
                latitude: latDeY(mundoY(v.centro.latitude, v.zoom) - dy, v.zoom),
                longitude: lngDeX(mundoX(v.centro.longitude, v.zoom) - dx, v.zoom),
              },
            }));
            arrastoRef.current = { x: e.clientX, y: e.clientY, moveu: true };
          }
        }}
        onPointerUp={(e) => {
          const moveu = arrastoRef.current?.moveu;
          arrastoRef.current = null;
          if (!moveu && aoClicar) {
            const ponto = pontoDoEvento(e);
            if (ponto) aoClicar(ponto);
          }
        }}
      >
        {tiles.map((tile) => (
          <img
            key={`${zoom}-${tile.x}-${tile.y}-${tile.left}-${tile.top}`}
            src={`https://tile.openstreetmap.org/${zoom}/${tile.x}/${tile.y}.png`}
            alt=""
            draggable={false}
            className="absolute h-64 w-64 max-w-none"
            style={{ left: tile.left, top: tile.top }}
          />
        ))}
        <svg className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden="true">
          {linha && (
            <polyline points={linha} fill="none" stroke="#175c3a" strokeWidth="5" strokeLinejoin="round" strokeLinecap="round" opacity="0.9" />
          )}
          {pontos.map((ponto, indice) => {
            const { x, y } = projetar(ponto);
            return (
              <g key={`${ponto.rotulo}-${indice}`}>
                <circle cx={x} cy={y} r="10" fill={ponto.cor || '#175c3a'} stroke="#fff" strokeWidth="3" />
                <text x={x + 14} y={y + 4} fontSize="13" fontWeight="700" fill="#24352a">{ponto.rotulo}</text>
              </g>
            );
          })}
        </svg>
        <div className="absolute right-3 top-3 grid overflow-hidden rounded-xl border border-[#ddd6c6] bg-white shadow">
          <button type="button" aria-label="Aproximar mapa" className="grid h-11 w-11 place-items-center" onClick={() => setVista((v) => ({ ...v, zoom: Math.min(17, v.zoom + 1) }))}>
            <Plus size={18} aria-hidden="true" />
          </button>
          <button type="button" aria-label="Afastar mapa" className="grid h-11 w-11 place-items-center border-t border-[#f2ead8]" onClick={() => setVista((v) => ({ ...v, zoom: Math.max(4, v.zoom - 1) }))}>
            <Minus size={18} aria-hidden="true" />
          </button>
        </div>
        <p className="absolute bottom-2 left-2 rounded bg-white/90 px-2 py-1 text-[11px] text-gray-600">
          © OpenStreetMap contributors (ODbL) · Ctrl + rodinha do mouse amplia
        </p>
      </div>
      {instrucaoClique && <p className="mt-1 text-xs text-gray-500">{instrucaoClique}</p>}
    </div>
  );
};
