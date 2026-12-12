import React, { useEffect, useState } from 'react';
import {
  corValida, hexParaHsl, hexParaRgb, hslParaHex, rgbParaHex,
} from '../theme/interfaceTheme';

// Seletor de cor padrão da plataforma (mesmo da Edição da Interface):
// amostra + seletor nativo + hexadecimal + RGB/HSL numéricos precisos.
// Usado nos cards do Dashboard em vez de cores sólidas pré-definidas.

interface Props {
  rotulo: string;
  valor: string;
  onChange: (valor: string) => void;
}

const numero = (v: string, min: number, max: number): number | null => {
  const n = Number(v.replace(',', '.'));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : null;
};

export const SeletorCor: React.FC<Props> = ({ rotulo, valor, onChange }) => {
  const cor = corValida(valor) ? valor : '#185428';
  const [hexRascunho, setHexRascunho] = useState(cor);
  useEffect(() => { setHexRascunho(cor); }, [cor]);
  const rgb = hexParaRgb(cor);
  const hsl = hexParaHsl(cor);

  const campoNumero = (
    rotuloCampo: string, atual: number, min: number, max: number, passo: number,
    aplicar: (n: number) => void,
  ) => (
    <label className="flex items-center gap-1 text-xs font-semibold" style={{ color: 'var(--tema-texto-suave)' }}>
      {rotuloCampo}
      <input
        type="number" min={min} max={max} step={passo} value={atual}
        aria-label={`${rotuloCampo} de ${rotulo}`}
        onChange={(e) => { const n = numero(e.target.value, min, max); if (n !== null) aplicar(n); }}
        className="h-9 w-16 rounded-md border px-1.5 text-center font-mono text-xs"
        style={{ borderColor: 'var(--tema-borda)', background: 'var(--tema-campo-fundo)', color: 'var(--tema-campo-texto)' }}
      />
    </label>
  );

  return (
    <div className="rounded-xl border p-3" style={{ borderColor: 'var(--tema-borda)', background: 'var(--tema-fundo)' }}>
      <div className="flex flex-wrap items-center gap-3">
        <span className="min-w-28 flex-1 text-sm font-bold">{rotulo}</span>
        <span className="h-11 w-11 shrink-0 rounded-lg border" style={{ background: cor, borderColor: 'var(--tema-borda)' }} aria-hidden="true" title={`Amostra: ${cor}`} />
        <input
          type="color" value={cor} onChange={(e) => onChange(e.target.value)}
          className="h-11 w-14 shrink-0 cursor-pointer rounded-lg border bg-white p-1"
          style={{ borderColor: 'var(--tema-borda)' }}
          aria-label={`Escolher cor: ${rotulo}`}
        />
        <input
          type="text" value={hexRascunho} spellCheck={false}
          onChange={(e) => {
            const texto = e.target.value.trim();
            setHexRascunho(texto);
            const comCerquilha = texto.startsWith('#') ? texto : `#${texto}`;
            if (corValida(comCerquilha)) onChange(comCerquilha.toLowerCase());
          }}
          onBlur={() => setHexRascunho(cor)}
          className="h-11 w-28 shrink-0 rounded-lg border px-3 font-mono text-sm uppercase"
          style={{ borderColor: 'var(--tema-borda)', background: 'var(--tema-campo-fundo)', color: 'var(--tema-campo-texto)' }}
          aria-label={`Código hexadecimal: ${rotulo}`}
        />
      </div>
      <div className="mt-2.5 flex flex-wrap gap-x-4 gap-y-2">
        <span className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-bold uppercase tracking-wide" style={{ color: 'var(--tema-texto-suave)' }}>RGB</span>
          {campoNumero('R', rgb.r, 0, 255, 1, (n) => onChange(rgbParaHex({ ...rgb, r: n })))}
          {campoNumero('G', rgb.g, 0, 255, 1, (n) => onChange(rgbParaHex({ ...rgb, g: n })))}
          {campoNumero('B', rgb.b, 0, 255, 1, (n) => onChange(rgbParaHex({ ...rgb, b: n })))}
        </span>
        <span className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-bold uppercase tracking-wide" style={{ color: 'var(--tema-texto-suave)' }}>HSL</span>
          {campoNumero('H', hsl.h, 0, 360, 0.1, (n) => onChange(hslParaHex({ ...hsl, h: n })))}
          {campoNumero('S%', hsl.s, 0, 100, 0.1, (n) => onChange(hslParaHex({ ...hsl, s: n })))}
          {campoNumero('L%', hsl.l, 0, 100, 0.1, (n) => onChange(hslParaHex({ ...hsl, l: n })))}
        </span>
      </div>
    </div>
  );
};
