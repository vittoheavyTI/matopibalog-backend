import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle, ArrowLeft, Check, ChevronDown, Download, Monitor, Palette, PanelLeft, Pin, RotateCcw, Save, Smartphone, Tablet, Truck, Upload,
} from 'lucide-react';
import {
  CAMPOS_TEMA, DISPOSITIVOS, FONTES_SIDEBAR, SECOES_TEMA, TEMAS_PRONTOS, TEMA_PADRAO,
  apagarTemaSalvo, aplicarTema, avisosContraste, carregarTema, carregarTemas, corValida,
  detectarDispositivo, exportarTemas, hexParaHsl, hexParaRgb, hslParaHex, importarTemas,
  misturarCores, misturarCoresHsl, rgbParaHex, salvarTema, temaEfetivo,
  type CampoCorTema, type CampoNumeroTema, type DefinicaoCampo, type Dispositivo,
  type TemaInterface, type TemasPorDispositivo,
} from '../theme/interfaceTheme';

// Página dedicada de edição da interface (via Configurações), v2:
// - SIDEBAR com seção e controles próprios, separados das outras áreas
//   (fundo uniforme, transparência, textos, item ativo, hover, borda, largura);
// - cores dos textos por área;
// - cada controle com HEX + RGB + HSL precisos e botão de restaurar
//   padrão INDIVIDUAL, além de restaurar a seção e o tema inteiro;
// - misturador preciso (proporção com decimal, RGB ou HSL, amostras).
// Prévia ao vivo na plataforma inteira; salvar grava neste navegador.

const numero = (v: string, min: number, max: number): number | null => {
  const n = Number(v.replace(',', '.'));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : null;
};

interface ControleCorProps {
  definicao: DefinicaoCampo;
  valor: string;
  padrao: string;
  onChange: (valor: string) => void;
  onRestaurar: () => void;
}

const ControleCor: React.FC<ControleCorProps> = ({ definicao, valor, padrao, onChange, onRestaurar }) => {
  const { campo, rotulo, ajuda } = definicao;
  const semCor = valor === 'transparent';
  const corEfetiva = semCor ? (corValida(padrao) ? padrao : '#eef5ee') : valor;
  const [hexRascunho, setHexRascunho] = useState(valor);
  useEffect(() => { setHexRascunho(valor); }, [valor]);
  const rgb = hexParaRgb(corEfetiva);
  const hsl = hexParaHsl(corEfetiva);
  const alterado = valor !== padrao;

  const campoNumero = (
    rotuloCampo: string, atual: number, min: number, max: number, passo: number,
    aplicar: (n: number) => void,
  ) => (
    <label className="flex items-center gap-1 text-xs font-semibold text-gray-600">
      {rotuloCampo}
      <input
        type="number"
        min={min}
        max={max}
        step={passo}
        value={atual}
        aria-label={`${rotuloCampo} de ${rotulo}`}
        onChange={(e) => {
          const n = numero(e.target.value, min, max);
          if (n !== null) aplicar(n);
        }}
        className="h-9 w-16 rounded-md border border-gray-300 bg-white px-1.5 text-center font-mono text-xs text-gray-800"
      />
    </label>
  );

  return (
    <div className="rounded-xl border border-gray-200 bg-gray-50/60 p-3">
      <div className="flex flex-wrap items-center gap-3">
        <label htmlFor={`cor-${campo}`} className="min-w-36 flex-1">
          <span className="block text-sm font-semibold text-gray-800">{rotulo}</span>
          <span className="block text-xs text-gray-500">{ajuda}</span>
        </label>
        <span
          className="h-11 w-11 shrink-0 rounded-lg border border-gray-300"
          style={{ background: semCor ? 'repeating-conic-gradient(#d4d4d8 0% 25%, #ffffff 0% 50%) 50% / 14px 14px' : valor }}
          aria-hidden="true"
          title={semCor ? 'Amostra: sem cor (transparente)' : `Amostra: ${valor}`}
        />
        <input
          id={`cor-${campo}`}
          type="color"
          value={corEfetiva}
          onChange={(e) => onChange(e.target.value)}
          className="h-11 w-14 shrink-0 cursor-pointer rounded-lg border border-gray-300 bg-white p-1"
          aria-label={`Escolher cor: ${rotulo}`}
        />
        <input
          type="text"
          value={hexRascunho}
          onChange={(e) => {
            const texto = e.target.value.trim();
            setHexRascunho(texto);
            const comCerquilha = texto.startsWith('#') ? texto : `#${texto}`;
            if (corValida(comCerquilha)) onChange(comCerquilha.toLowerCase());
          }}
          onBlur={() => setHexRascunho(valor)}
          spellCheck={false}
          className="h-11 w-28 shrink-0 rounded-lg border border-gray-300 bg-white px-3 font-mono text-sm uppercase text-gray-800"
          aria-label={`Código hexadecimal: ${rotulo}`}
        />
        {campo === 'sidebarTituloFundo' && (
          <button
            type="button"
            onClick={() => onChange('transparent')}
            aria-pressed={semCor}
            className={`inline-flex h-11 shrink-0 items-center rounded-full border px-3 text-sm font-semibold ${semCor ? 'border-green-700 bg-green-700 text-white' : 'border-gray-300 bg-white text-gray-700 hover:bg-gray-100'}`}
          >
            Sem cor
          </button>
        )}
        <button
          type="button"
          onClick={onRestaurar}
          disabled={!alterado}
          title={`Restaurar padrão de ${rotulo} (${padrao})`}
          aria-label={`Restaurar padrão: ${rotulo}`}
          className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-gray-300 bg-white text-gray-600 hover:bg-gray-100 disabled:cursor-not-allowed disabled:opacity-40"
        >
          <RotateCcw size={17} aria-hidden="true" />
        </button>
      </div>
      <div className="mt-2.5 flex flex-wrap gap-x-4 gap-y-2">
        <span className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-bold uppercase tracking-wide text-gray-400">RGB</span>
          {campoNumero('R', rgb.r, 0, 255, 1, (n) => onChange(rgbParaHex({ ...rgb, r: n })))}
          {campoNumero('G', rgb.g, 0, 255, 1, (n) => onChange(rgbParaHex({ ...rgb, g: n })))}
          {campoNumero('B', rgb.b, 0, 255, 1, (n) => onChange(rgbParaHex({ ...rgb, b: n })))}
        </span>
        <span className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-bold uppercase tracking-wide text-gray-400">HSL</span>
          {campoNumero('H', hsl.h, 0, 360, 0.1, (n) => onChange(hslParaHex({ ...hsl, h: n })))}
          {campoNumero('S%', hsl.s, 0, 100, 0.1, (n) => onChange(hslParaHex({ ...hsl, s: n })))}
          {campoNumero('L%', hsl.l, 0, 100, 0.1, (n) => onChange(hslParaHex({ ...hsl, l: n })))}
        </span>
      </div>
    </div>
  );
};

interface ControleNumeroProps {
  rotulo: string;
  ajuda: string;
  valor: number;
  padrao: number;
  min: number;
  max: number;
  unidade: string;
  onChange: (valor: number) => void;
  onRestaurar: () => void;
}

const ControleNumero: React.FC<ControleNumeroProps> = ({
  rotulo, ajuda, valor, padrao, min, max, unidade, onChange, onRestaurar,
}) => (
  <div className="rounded-xl border border-gray-200 bg-gray-50/60 p-3">
    <div className="flex flex-wrap items-center gap-3">
      <div className="min-w-36 flex-1">
        <span className="block text-sm font-semibold text-gray-800">{rotulo}</span>
        <span className="block text-xs text-gray-500">{ajuda}</span>
      </div>
      <label className="flex items-center gap-1 text-sm font-semibold text-gray-700">
        <input
          type="number"
          min={min}
          max={max}
          step={1}
          value={valor}
          aria-label={`${rotulo} (número)`}
          onChange={(e) => {
            const n = numero(e.target.value, min, max);
            if (n !== null) onChange(Math.round(n));
          }}
          className="h-11 w-20 rounded-lg border border-gray-300 bg-white px-2 text-center font-mono text-sm text-gray-800"
        />
        {unidade}
      </label>
      <button
        type="button"
        onClick={onRestaurar}
        disabled={valor === padrao}
        title={`Restaurar padrão de ${rotulo} (${padrao}${unidade})`}
        aria-label={`Restaurar padrão: ${rotulo}`}
        className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-gray-300 bg-white text-gray-600 hover:bg-gray-100 disabled:cursor-not-allowed disabled:opacity-40"
      >
        <RotateCcw size={17} aria-hidden="true" />
      </button>
    </div>
    <input
      type="range"
      min={min}
      max={max}
      step={1}
      value={valor}
      aria-label={rotulo}
      onChange={(e) => onChange(Number(e.target.value))}
      className="mt-2 w-full accent-green-700"
    />
    <div className="flex justify-between text-xs text-gray-500" aria-hidden="true">
      <span>{min}{unidade}</span>
      <span>{max}{unidade}</span>
    </div>
  </div>
);

export const EdicaoInterface: React.FC = () => {
  // Configurações independentes por aparelho: Computador é a base; Tablet e
  // Celular guardam só as diferenças (herdam o resto). Cada aparelho tem o
  // próprio rascunho, para trocar de aparelho sem perder o que estava mexendo.
  const [dispositivo, setDispositivo] = useState<Dispositivo>(() => detectarDispositivo());
  const [temasSalvos, setTemasSalvos] = useState<TemasPorDispositivo>(() => carregarTemas());
  const [rascunhos, setRascunhos] = useState<Record<Dispositivo, TemaInterface>>(() => {
    const temas = carregarTemas();
    return {
      desktop: temaEfetivo(temas, 'desktop'),
      tablet: temaEfetivo(temas, 'tablet'),
      celular: temaEfetivo(temas, 'celular'),
    };
  });
  const rascunho = rascunhos[dispositivo];
  const salvo = temaEfetivo(temasSalvos, dispositivo);
  const setRascunho = (valor: TemaInterface | ((t: TemaInterface) => TemaInterface)) => {
    setRascunhos((atuais) => ({
      ...atuais,
      [dispositivo]: typeof valor === 'function'
        ? (valor as (t: TemaInterface) => TemaInterface)(atuais[dispositivo])
        : valor,
    }));
  };
  const rotuloDispositivo = DISPOSITIVOS.find((d) => d.id === dispositivo)?.rotulo ?? dispositivo;
  const personalizado = dispositivo !== 'desktop' && !!temasSalvos[dispositivo];
  const [mensagem, setMensagem] = useState<string | null>(null);
  const [erroImportacao, setErroImportacao] = useState<string | null>(null);
  const arquivoRef = useRef<HTMLInputElement>(null);

  // Misturador preciso: área alvo + segunda cor + proporção fina + modo.
  const [misturaCampo, setMisturaCampo] = useState<CampoCorTema>('sidebarFundo');
  const [misturaCor, setMisturaCor] = useState('#185428');
  const [misturaPct, setMisturaPct] = useState(70);
  const [misturaModo, setMisturaModo] = useState<'rgb' | 'hsl'>('rgb');

  const alterado = JSON.stringify(rascunho) !== JSON.stringify(salvo);
  const avisos = useMemo(() => avisosContraste(rascunho), [rascunho]);
  const reprovados = avisos.filter((a) => !a.ok);
  const corMisturada = misturaModo === 'hsl'
    ? misturarCoresHsl(rascunho[misturaCampo], misturaCor, misturaPct)
    : misturarCores(rascunho[misturaCampo], misturaCor, misturaPct);
  const rgbMistura = hexParaRgb(corMisturada);
  const hslMistura = hexParaHsl(corMisturada);

  useEffect(() => { aplicarTema(rascunho); }, [rascunho]);
  useEffect(() => {
    document.documentElement.dataset.editandoTema = '1';
    return () => {
      delete document.documentElement.dataset.editandoTema;
      aplicarTema(carregarTema());
    };
  }, []);

  const atualizarCor = (campo: CampoCorTema, valor: string) => {
    if (!corValida(valor) && !(campo === 'sidebarTituloFundo' && valor === 'transparent')) return;
    setMensagem(null);
    setRascunho((t) => ({ ...t, nome: 'Tema personalizado', [campo]: valor.toLowerCase() }));
  };

  const atualizarNumero = (campo: CampoNumeroTema, valor: number) => {
    setMensagem(null);
    setRascunho((t) => ({ ...t, nome: 'Tema personalizado', [campo]: valor }));
  };

  const atualizarOpcao = (campo: 'sidebarSubmenus' | 'sidebarSubmenuModo' | 'sidebarFonte', valor: string) => {
    setMensagem(null);
    setRascunho((t) => ({ ...t, nome: 'Tema personalizado', [campo]: valor }));
  };

  const atualizarInterruptor = (campo: 'sidebarAltoRelevo' | 'sidebarHoverSalto' | 'sidebarVidro' | 'sidebarTituloNegrito', valor: boolean) => {
    setMensagem(null);
    setRascunho((t) => ({ ...t, nome: 'Tema personalizado', [campo]: valor }));
  };

  const restaurarCampo = (campo: CampoCorTema | CampoNumeroTema | 'sidebarSubmenus' | 'sidebarSubmenuModo' | 'sidebarFonte' | 'sidebarAltoRelevo' | 'sidebarHoverSalto' | 'sidebarVidro' | 'sidebarTituloNegrito') => {
    setMensagem(null);
    setRascunho((t) => ({ ...t, nome: 'Tema personalizado', [campo]: TEMA_PADRAO[campo] }));
  };

  const restaurarSecao = (secao: DefinicaoCampo['secao']) => {
    setMensagem(null);
    setRascunho((t) => {
      const proximo = { ...t, nome: 'Tema personalizado' };
      for (const def of CAMPOS_TEMA.filter((c) => c.secao === secao)) {
        proximo[def.campo] = TEMA_PADRAO[def.campo];
      }
      if (secao === 'sidebar') {
        proximo.sidebarTransparencia = TEMA_PADRAO.sidebarTransparencia;
        proximo.sidebarLargura = TEMA_PADRAO.sidebarLargura;
        proximo.sidebarRaio = TEMA_PADRAO.sidebarRaio;
        proximo.sidebarFonteTamanho = TEMA_PADRAO.sidebarFonteTamanho;
        proximo.sidebarSubmenus = TEMA_PADRAO.sidebarSubmenus;
        proximo.sidebarSubmenuModo = TEMA_PADRAO.sidebarSubmenuModo;
        proximo.sidebarAltoRelevo = TEMA_PADRAO.sidebarAltoRelevo;
        proximo.sidebarTituloNegrito = TEMA_PADRAO.sidebarTituloNegrito;
        proximo.sidebarHoverSalto = TEMA_PADRAO.sidebarHoverSalto;
        proximo.sidebarFonte = TEMA_PADRAO.sidebarFonte;
        proximo.sidebarVidro = TEMA_PADRAO.sidebarVidro;
        proximo.sidebarVidroIntensidade = TEMA_PADRAO.sidebarVidroIntensidade;
      }
      if (secao === 'cards') {
        proximo.cardBordaEspessura = TEMA_PADRAO.cardBordaEspessura;
        proximo.cardRaio = TEMA_PADRAO.cardRaio;
      }
      if (secao === 'campos') {
        proximo.campoBordaEspessura = TEMA_PADRAO.campoBordaEspessura;
        proximo.campoRaio = TEMA_PADRAO.campoRaio;
      }
      return proximo;
    });
  };

  const aplicarPreset = (tema: TemaInterface) => {
    setMensagem(null);
    setRascunho({ ...tema });
  };

  const salvar = () => {
    const temas = salvarTema(rascunho, dispositivo);
    setTemasSalvos(temas);
    setMensagem(dispositivo === 'desktop'
      ? `Tema “${rascunho.nome}” salvo como base do Computador neste navegador.`
      : `Tema do ${rotuloDispositivo} salvo neste navegador — só as diferenças para o Computador ficam gravadas.`);
  };

  const descartar = () => {
    setRascunho(salvo);
    setMensagem(`Alterações do ${rotuloDispositivo} descartadas; tema salvo restaurado.`);
  };

  // Restaurar padrão é POR APARELHO: no Computador volta a base ao padrão
  // (diferenças dos menores ficam); em Tablet/Celular apaga as diferenças e
  // o aparelho volta a herdar tudo do Computador.
  const restaurarPadrao = () => {
    apagarTemaSalvo(dispositivo);
    const temas = carregarTemas();
    setTemasSalvos(temas);
    setRascunho(temaEfetivo(temas, dispositivo));
    setMensagem(dispositivo === 'desktop'
      ? 'Computador restaurado ao tema padrão Clara Matopiba.'
      : `${rotuloDispositivo} restaurado: voltou a herdar o tema do Computador.`);
  };

  const exportar = () => {
    const blob = new Blob([exportarTemas({ ...temasSalvos, [dispositivo]: rascunho })], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'matopiba-log-tema-interface.json';
    a.click();
    URL.revokeObjectURL(url);
  };

  const importar = async (arquivo: File) => {
    const temas = importarTemas(await arquivo.text());
    if (!temas) {
      setErroImportacao('Arquivo inválido: esperava um tema exportado daqui (JSON com as cores do tema).');
      return;
    }
    setErroImportacao(null);
    setRascunhos({
      desktop: temaEfetivo(temas, 'desktop'),
      tablet: temaEfetivo(temas, 'tablet'),
      celular: temaEfetivo(temas, 'celular'),
    });
    setMensagem(`Tema “${temas.desktop.nome}” importado para os três aparelhos — confira e salve cada aparelho para manter.`);
  };


  // Prévia do setor, ao lado dos controles dele e rolando junto com a página
  // (sem painel fixo): cada campo mostra o efeito no seu próprio setor.
  const previaSecao = (secao: DefinicaoCampo['secao']) => (
    <div aria-label={`Pré-visualização do setor ${secao}`} className="min-w-0">
      <p className="mb-1.5 text-xs font-bold uppercase tracking-wide text-gray-500">Pré-visualização deste setor</p>
      {secao === 'sidebar' && (
        <div className="rounded-xl border p-3" style={{ backgroundColor: `color-mix(in srgb, ${rascunho.sidebarFundo} ${Math.max(18, (100 - rascunho.sidebarTransparencia) - (rascunho.sidebarVidro ? rascunho.sidebarVidroIntensidade * 0.45 : 0))}%, transparent)`, backgroundImage: rascunho.sidebarVidro ? `linear-gradient(160deg, rgba(255,255,255,${rascunho.sidebarVidroIntensidade / 100 * 0.38}) 0%, rgba(255,255,255,0) 42%, rgba(255,255,255,${rascunho.sidebarVidroIntensidade / 100 * 0.16}) 100%)` : undefined, backdropFilter: rascunho.sidebarVidro ? `blur(${Math.round(rascunho.sidebarVidroIntensidade * 0.28)}px) saturate(${1 + rascunho.sidebarVidroIntensidade / 200})` : undefined, borderColor: rascunho.sidebarBorda, color: rascunho.sidebarTexto, width: Math.min(rascunho.sidebarLargura, 300) }}>
          <p className="mb-1 flex items-center justify-between px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest" style={{ background: rascunho.sidebarTituloFundo, color: rascunho.sidebarTituloTexto, borderRadius: rascunho.sidebarRaio }}>
            Título do grupo {rascunho.sidebarSubmenus === 'expansivel' && <ChevronDown size={14} aria-hidden="true" />}
          </p>
          <p className="px-3 py-1.5 text-xs font-semibold" style={{ background: rascunho.sidebarAtivo, color: rascunho.sidebarAtivoTexto, borderRadius: rascunho.sidebarRaio }}>Item ativo</p>
          <p className="px-3 py-1.5 text-xs" style={{ background: rascunho.sidebarHover, color: rascunho.sidebarHoverTexto, borderRadius: rascunho.sidebarRaio }}>Item ao passar o mouse</p>
          <p className="px-3 py-1.5 text-xs" style={{ color: rascunho.sidebarTextoSuave }}>
            Texto secundário · largura {rascunho.sidebarLargura}px · transparência {rascunho.sidebarTransparencia}%
            {rascunho.sidebarVidro ? ` · Glass ${rascunho.sidebarVidroIntensidade}%` : ' · sem Glass'}
            {rascunho.sidebarAltoRelevo ? ' · alto-relevo' : ''}
            {rascunho.sidebarSubmenus === 'expansivel' ? ` · submenus ${rascunho.sidebarSubmenuModo === 'unico' ? 'um por vez' : 'vários abertos'}` : ''}
          </p>
        </div>
      )}
      {secao === 'tela' && (
        <div className="rounded-xl border p-3" style={{ background: rascunho.fundo, borderColor: rascunho.borda }}>
          <p className="text-sm font-bold" style={{ color: rascunho.textoTitulo }}>Fundo da tela</p>
          <p className="text-xs" style={{ color: rascunho.textoSuave }}>É esta cor que aparece atrás de cards e menus.</p>
        </div>
      )}
      {secao === 'cards' && (
        <div className="rounded-xl border p-3" style={{ background: rascunho.fundo, borderColor: rascunho.borda }}>
          <div style={{ background: rascunho.card, border: `${rascunho.cardBordaEspessura}px solid ${rascunho.cardBorda}`, borderRadius: rascunho.cardRaio, padding: 12 }}>
            <p className="text-sm font-bold" style={{ color: rascunho.textoTitulo }}>Título do card</p>
            <p className="text-xs" style={{ color: rascunho.textoSuave }}>Borda de {rascunho.cardBordaEspessura}px · cantos de {rascunho.cardRaio}px.</p>
          </div>
        </div>
      )}
      {secao === 'campos' && (
        <div className="rounded-xl border p-3" style={{ background: rascunho.card, borderColor: rascunho.borda }}>
          <input type="text" readOnly value="Texto digitado" aria-label="Prévia do campo deste setor"
            className="h-11 w-full px-3 text-sm outline-none"
            style={{ background: rascunho.campoFundo, border: `${rascunho.campoBordaEspessura}px solid ${rascunho.campoBorda}`, borderRadius: rascunho.campoRaio, color: rascunho.campoTexto }} />
          <input type="text" readOnly placeholder="Texto de exemplo (placeholder)" aria-label="Prévia do placeholder"
            className="mt-2 h-11 w-full px-3 text-sm outline-none"
            style={{ background: rascunho.campoFundo, border: `${rascunho.campoBordaEspessura}px solid ${rascunho.campoFoco}`, borderRadius: rascunho.campoRaio, color: rascunho.campoTexto }} />
        </div>
      )}
      {secao === 'textos' && (
        <div className="rounded-xl border p-3" style={{ background: rascunho.card, borderColor: rascunho.borda }}>
          <p className="text-base font-bold" style={{ color: rascunho.textoTitulo }}>Título da página</p>
          <p className="text-sm" style={{ color: rascunho.texto }}>Texto principal da operação.</p>
          <p className="text-xs" style={{ color: rascunho.textoSuave }}>Texto secundário e de apoio.</p>
        </div>
      )}
      {secao === 'acoes' && (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border p-3" style={{ background: rascunho.card, borderColor: rascunho.borda }}>
          <span className="text-sm font-semibold underline underline-offset-2" style={{ color: rascunho.acento }}>Link de acento</span>
          <button type="button" className="min-h-11 rounded-full px-4 text-sm font-bold" style={{ background: rascunho.botao, color: rascunho.botaoTexto }}>Botão principal</button>
        </div>
      )}
    </div>
  );

  const secaoControles = (secao: DefinicaoCampo['secao']) => {
    const info = SECOES_TEMA.find((s) => s.id === secao)!;
    return (
      <section
        key={secao}
        aria-labelledby={`secao-${secao}`}
        className="rounded-2xl border border-gray-200 bg-white p-4 shadow-sm sm:p-6"
      >
        <div className="flex flex-wrap items-start gap-3">
          <div className="min-w-0 flex-1">
            <h3 id={`secao-${secao}`} className="flex items-center gap-2 text-base font-bold text-gray-900">
              {secao === 'sidebar' && <PanelLeft size={19} aria-hidden="true" />}
              {info.titulo}
            </h3>
            <p className="mt-1 text-sm text-gray-600">{info.descricao}</p>
          </div>
          <button
            type="button"
            onClick={() => restaurarSecao(secao)}
            aria-label={`Restaurar padrão da seção ${info.titulo}`}
            className="inline-flex min-h-11 items-center gap-2 rounded-full border border-gray-300 bg-white px-4 text-sm font-semibold text-gray-700 hover:bg-gray-50"
          >
            <RotateCcw size={16} aria-hidden="true" /> Restaurar seção
          </button>
        </div>
        <div className="mt-4 grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_340px]">
          <div className="min-w-0 space-y-3">
          {CAMPOS_TEMA.filter((c) => c.secao === secao).map((def) => (
            <ControleCor
              key={def.campo}
              definicao={def}
              valor={rascunho[def.campo]}
              padrao={TEMA_PADRAO[def.campo]}
              onChange={(v) => atualizarCor(def.campo, v)}
              onRestaurar={() => restaurarCampo(def.campo)}
            />
          ))}
          {secao === 'sidebar' && (
            <>
              <ControleNumero
                rotulo="Transparência da sidebar"
                ajuda="0% é cor sólida; quanto maior, mais o fundo da tela aparece através do menu"
                valor={rascunho.sidebarTransparencia}
                padrao={TEMA_PADRAO.sidebarTransparencia}
                min={0}
                max={90}
                unidade="%"
                onChange={(v) => atualizarNumero('sidebarTransparencia', v)}
                onRestaurar={() => restaurarCampo('sidebarTransparencia')}
              />
              <ControleNumero
                rotulo="Largura da sidebar"
                ajuda="Largura do menu aberto; recolhido pelo alfinete continua estreito"
                valor={rascunho.sidebarLargura}
                padrao={TEMA_PADRAO.sidebarLargura}
                min={200}
                max={300}
                unidade="px"
                onChange={(v) => atualizarNumero('sidebarLargura', v)}
                onRestaurar={() => restaurarCampo('sidebarLargura')}
              />
              <ControleNumero
                rotulo="Arredondamento dos menus e títulos"
                ajuda="0 é quadrado; 22 ou mais vira pílula"
                valor={rascunho.sidebarRaio}
                padrao={TEMA_PADRAO.sidebarRaio}
                min={0}
                max={40}
                unidade="px"
                onChange={(v) => atualizarNumero('sidebarRaio', v)}
                onRestaurar={() => restaurarCampo('sidebarRaio')}
              />
              <ControleNumero
                rotulo="Tamanho da fonte dos menus"
                ajuda="Letra dos itens e títulos da sidebar"
                valor={rascunho.sidebarFonteTamanho}
                padrao={TEMA_PADRAO.sidebarFonteTamanho}
                min={12}
                max={17}
                unidade="px"
                onChange={(v) => atualizarNumero('sidebarFonteTamanho', v)}
                onRestaurar={() => restaurarCampo('sidebarFonteTamanho')}
              />
              <div className="rounded-xl border border-gray-200 bg-gray-50/60 p-3 space-y-3">
                <p className="text-sm font-bold text-gray-800">Submenus, fonte e efeitos da sidebar</p>
                <label className="block text-sm font-semibold text-gray-800">
                  Submenus por título de grupo
                  <select
                    value={rascunho.sidebarSubmenus}
                    onChange={(e) => atualizarOpcao('sidebarSubmenus', e.target.value)}
                    className="mt-1 h-11 w-full rounded-lg border border-gray-300 bg-white px-3 text-sm text-gray-800"
                    aria-label="Submenus por título de grupo"
                  >
                    <option value="sempre">Sempre visíveis</option>
                    <option value="expansivel">Ocultos, expansíveis pelo título</option>
                  </select>
                </label>
                <label className="block text-sm font-semibold text-gray-800">
                  Ao abrir um submenu
                  <select
                    value={rascunho.sidebarSubmenuModo}
                    disabled={rascunho.sidebarSubmenus !== 'expansivel'}
                    onChange={(e) => atualizarOpcao('sidebarSubmenuModo', e.target.value)}
                    className="mt-1 h-11 w-full rounded-lg border border-gray-300 bg-white px-3 text-sm text-gray-800 disabled:opacity-50"
                    aria-label="Comportamento ao abrir um submenu"
                  >
                    <option value="unico">Recolher o submenu anterior</option>
                    <option value="multiplo">Manter abertos até recolher manualmente</option>
                  </select>
                </label>
                <label className="block text-sm font-semibold text-gray-800">
                  Fonte dos menus e títulos
                  <select
                    value={rascunho.sidebarFonte}
                    onChange={(e) => atualizarOpcao('sidebarFonte', e.target.value)}
                    className="mt-1 h-11 w-full rounded-lg border border-gray-300 bg-white px-3 text-sm text-gray-800"
                    aria-label="Fonte dos menus e títulos da sidebar"
                  >
                    {FONTES_SIDEBAR.map((f) => <option key={f.id} value={f.id}>{f.rotulo}</option>)}
                  </select>
                </label>
                {([
                  ['sidebarTituloNegrito', 'Títulos de seção em negrito', 'Diferencia os títulos de grupo dos itens de menu da sidebar'],
                  ['sidebarAltoRelevo', 'Menus e títulos em alto-relevo', 'Sombra e brilho que levantam itens e títulos da sidebar'],
                  ['sidebarHoverSalto', 'Saltar para a frente ao passar o mouse', 'O item avança e cresce levemente sob o cursor'],
                  ['sidebarVidro', 'Efeito Glass (vidro fosco)', 'Blur, transparência, borda e brilho de vidro na sidebar'],
                ] as const).map(([campo, rotulo, ajuda]) => (
                  <label key={campo} className="flex min-h-11 cursor-pointer items-start gap-3">
                    <input
                      type="checkbox"
                      checked={rascunho[campo]}
                      onChange={(e) => atualizarInterruptor(campo, e.target.checked)}
                      className="mt-1 h-5 w-5 accent-green-700"
                      aria-label={rotulo}
                    />
                    <span>
                      <span className="block text-sm font-semibold text-gray-800">{rotulo}</span>
                      <span className="block text-xs text-gray-500">{ajuda}</span>
                    </span>
                  </label>
                ))}
              </div>
              <ControleNumero
                rotulo="Intensidade do efeito Glass"
                ajuda="Controla blur, saturação e brilho da borda do vidro"
                valor={rascunho.sidebarVidroIntensidade}
                padrao={TEMA_PADRAO.sidebarVidroIntensidade}
                min={0}
                max={100}
                unidade="%"
                onChange={(v) => atualizarNumero('sidebarVidroIntensidade', v)}
                onRestaurar={() => restaurarCampo('sidebarVidroIntensidade')}
              />
            </>
          )}
          {secao === 'cards' && (
            <>
              <ControleNumero
                rotulo="Espessura da borda dos cards"
                ajuda="0 deixa os cards sem contorno"
                valor={rascunho.cardBordaEspessura}
                padrao={TEMA_PADRAO.cardBordaEspessura}
                min={0}
                max={4}
                unidade="px"
                onChange={(v) => atualizarNumero('cardBordaEspessura', v)}
                onRestaurar={() => restaurarCampo('cardBordaEspessura')}
              />
              <ControleNumero
                rotulo="Arredondamento dos cards"
                ajuda="Cantos dos cards: 0 é quadrado, maior é mais redondo"
                valor={rascunho.cardRaio}
                padrao={TEMA_PADRAO.cardRaio}
                min={0}
                max={36}
                unidade="px"
                onChange={(v) => atualizarNumero('cardRaio', v)}
                onRestaurar={() => restaurarCampo('cardRaio')}
              />
            </>
          )}
          {secao === 'campos' && (
            <>
              <ControleNumero
                rotulo="Espessura da borda dos campos"
                ajuda="0 deixa as caixas de entrada sem contorno"
                valor={rascunho.campoBordaEspessura}
                padrao={TEMA_PADRAO.campoBordaEspessura}
                min={0}
                max={4}
                unidade="px"
                onChange={(v) => atualizarNumero('campoBordaEspessura', v)}
                onRestaurar={() => restaurarCampo('campoBordaEspessura')}
              />
              <ControleNumero
                rotulo="Arredondamento dos campos"
                ajuda="Cantos das caixas de entrada"
                valor={rascunho.campoRaio}
                padrao={TEMA_PADRAO.campoRaio}
                min={0}
                max={28}
                unidade="px"
                onChange={(v) => atualizarNumero('campoRaio', v)}
                onRestaurar={() => restaurarCampo('campoRaio')}
              />
              <div
                className="rounded-xl border border-gray-200 bg-gray-50/60 p-3"
                aria-label="Exemplo de campo com o tema atual"
              >
                <label className="block text-sm font-semibold text-gray-800">
                  Exemplo de campo
                  <input
                    type="text"
                    placeholder="Digite aqui para testar fundo, borda, texto e foco"
                    className="mt-1 h-11 w-full px-3 text-sm"
                  />
                </label>
              </div>
            </>
          )}
          </div>
          {previaSecao(secao)}
        </div>
      </section>
    );
  };

  return (
    <div className="w-full space-y-5 pb-6">
      <div className="flex flex-wrap items-start gap-3">
        <Link
          to="/configuracoes"
          className="inline-flex min-h-11 items-center gap-2 rounded-full border border-gray-300 bg-white px-4 text-sm font-semibold text-gray-700 hover:bg-gray-50"
        >
          <ArrowLeft size={18} aria-hidden="true" /> Configurações
        </Link>
        <div className="min-w-0 flex-1">
          <h2 className="flex items-center gap-2 text-2xl font-bold text-gray-900">
            <Palette size={24} aria-hidden="true" /> Edição da Interface
          </h2>
          <p className="text-sm text-gray-600">
            A sidebar tem controles próprios, separados do resto. Cada cor pode ser ajustada por
            seletor, hexadecimal, RGB ou HSL, com restaurar padrão individual. Cada setor tem a própria pré-visualização ao lado dos controles,
            rolando junto com a página; só fica gravada quando você salva.
          </p>
        </div>
      </div>

      {mensagem && (
        <p role="status" className="flex items-center gap-2 rounded-xl border border-green-200 bg-green-50 px-4 py-3 text-sm font-medium text-green-800">
          <Check size={18} aria-hidden="true" /> {mensagem}
        </p>
      )}
      {erroImportacao && (
        <p role="alert" className="flex items-center gap-2 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-medium text-red-700">
          <AlertTriangle size={18} aria-hidden="true" /> {erroImportacao}
        </p>
      )}

      {/* Aparelho em edição: Computador é a base; Tablet/Celular herdam. */}
      <section aria-labelledby="aparelho-editando" className="rounded-2xl border border-gray-200 bg-white p-4 shadow-sm sm:p-6">
        <h3 id="aparelho-editando" className="text-base font-bold text-gray-900">
          Editando: {rotuloDispositivo}
          {dispositivo !== 'desktop' && (
            <span className="ml-2 rounded-full bg-green-50 px-2 py-0.5 text-xs font-semibold text-green-800">
              {personalizado ? 'personalizado' : 'herdando do Computador'}
            </span>
          )}
        </h3>
        <p className="mt-1 text-sm text-gray-600">
          As configurações são independentes por aparelho. O <strong>Computador</strong> é a base;
          Tablet e Celular guardam só as diferenças — o que você não mexer neles continua
          herdando do Computador. A pré-visualização ao vivo mostra o aparelho escolhido
          nesta tela; em cada aparelho real vale a configuração dele.
        </p>
        <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="Aparelho em edição">
          {DISPOSITIVOS.map(({ id, rotulo, faixa }) => {
            const Icone = id === 'desktop' ? Monitor : id === 'tablet' ? Tablet : Smartphone;
            const ativo = dispositivo === id;
            return (
              <button
                key={id}
                type="button"
                aria-pressed={ativo}
                onClick={() => { setDispositivo(id); setMensagem(null); }}
                className={`inline-flex min-h-11 items-center gap-2 rounded-full border-2 px-4 text-sm font-semibold ${ativo ? 'border-green-600 bg-green-50 text-green-900' : 'border-gray-300 bg-white text-gray-700 hover:bg-gray-50'}`}
              >
                <Icone size={18} aria-hidden="true" /> {rotulo}
                <span className="text-xs font-normal text-gray-500">({faixa})</span>
                {id !== 'desktop' && temasSalvos[id] && <span className="text-xs font-bold text-green-700">• personalizado</span>}
              </button>
            );
          })}
        </div>
      </section>

      {/* Cada setor traz a própria pré-visualização ao lado dos controles,
          rolando junto com a página — sem painel fixo. */}
      <div className="min-w-0 space-y-5">
      {/* Temas prontos */}
      <section aria-labelledby="temas-prontos" className="rounded-2xl border border-gray-200 bg-white p-4 shadow-sm sm:p-6">
        <h3 id="temas-prontos" className="text-base font-bold text-gray-900">Temas modernos prontos</h3>
        <p className="mt-1 text-sm text-gray-600">Um toque aplica na hora, incluindo a sidebar. Depois ajuste qualquer controle abaixo.</p>
        <div className="mt-4 grid grid-cols-1 gap-3 min-[480px]:grid-cols-2 lg:grid-cols-3">
          {TEMAS_PRONTOS.map((tema) => {
            const ativo = JSON.stringify({ ...rascunho, nome: tema.nome }) === JSON.stringify(tema);
            return (
              <button
                key={tema.nome}
                type="button"
                onClick={() => aplicarPreset(tema)}
                aria-pressed={ativo}
                className={`min-h-11 rounded-2xl border-2 p-3 text-left transition-shadow ${ativo ? 'border-green-600 shadow-md' : 'border-gray-200 hover:border-gray-300'}`}
                style={{ background: tema.fundo, color: tema.texto }}
              >
                <span className="flex items-center justify-between gap-2">
                  <span className="font-bold">{tema.nome}</span>
                  {ativo && <Check size={18} aria-hidden="true" />}
                </span>
                <span className="mt-3 flex gap-1.5" aria-hidden="true">
                  {[tema.sidebarFundo, tema.card, tema.acento, tema.botao, tema.borda].map((cor, i) => (
                    <span key={i} className="h-6 flex-1 rounded-md border" style={{ background: cor, borderColor: tema.borda }} />
                  ))}
                </span>
                <span className="mt-2 block text-xs" style={{ color: tema.textoSuave }}>
                  Sidebar {tema.sidebarFundo} · Fundo {tema.fundo} · Botões {tema.botao}
                </span>
              </button>
            );
          })}
        </div>
      </section>

          {/* Sidebar separada, em destaque, antes das demais áreas */}
          {secaoControles('sidebar')}
          {secaoControles('tela')}
          {secaoControles('cards')}
          {secaoControles('campos')}
          {secaoControles('textos')}
          {secaoControles('acoes')}
          {/* Misturador preciso */}
          <section aria-labelledby="misturador" className="rounded-2xl border border-gray-200 bg-white p-4 shadow-sm sm:p-6">
            <h3 id="misturador" className="text-base font-bold text-gray-900">Misturar cores com precisão</h3>
            <p className="mt-1 text-sm text-gray-600">
              Misture a cor atual de qualquer área com outra cor, na proporção exata.
              RGB mistura os canais; HSL gira pelo círculo de matizes, com transição mais natural.
            </p>
            <div className="mt-3 flex flex-wrap items-end gap-3">
              <label className="min-w-40 flex-1 text-sm font-semibold text-gray-800">
                Área
                <select
                  value={misturaCampo}
                  onChange={(e) => setMisturaCampo(e.target.value as CampoCorTema)}
                  className="mt-1 h-11 w-full rounded-lg border border-gray-300 bg-white px-3 text-sm text-gray-800"
                >
                  {CAMPOS_TEMA.map(({ campo, rotulo }) => (
                    <option key={campo} value={campo}>{rotulo}</option>
                  ))}
                </select>
              </label>
              <label className="text-sm font-semibold text-gray-800">
                Modo
                <select
                  value={misturaModo}
                  onChange={(e) => setMisturaModo(e.target.value as 'rgb' | 'hsl')}
                  className="mt-1 block h-11 rounded-lg border border-gray-300 bg-white px-3 text-sm text-gray-800"
                  aria-label="Modo da mistura"
                >
                  <option value="rgb">RGB</option>
                  <option value="hsl">HSL</option>
                </select>
              </label>
              <label className="text-sm font-semibold text-gray-800">
                Segunda cor
                <input
                  type="color"
                  value={misturaCor}
                  onChange={(e) => setMisturaCor(e.target.value)}
                  className="mt-1 block h-11 w-14 cursor-pointer rounded-lg border border-gray-300 bg-white p-1"
                  aria-label="Segunda cor da mistura"
                />
              </label>
            </div>
            <div className="mt-3 grid grid-cols-3 gap-2 text-center" aria-label="Amostras da mistura">
              {[
                ['Cor atual', rascunho[misturaCampo]],
                ['Resultado', corMisturada],
                ['Segunda cor', misturaCor],
              ].map(([rotulo, cor]) => (
                <div key={rotulo}>
                  <div className="h-12 rounded-lg border border-gray-300" style={{ background: cor }} aria-hidden="true" />
                  <p className="mt-1 text-xs font-semibold text-gray-700">{rotulo}</p>
                  <p className="font-mono text-xs uppercase text-gray-500">{cor}</p>
                </div>
              ))}
            </div>
            <p className="mt-2 text-center font-mono text-xs text-gray-600">
              Resultado: RGB {rgbMistura.r}, {rgbMistura.g}, {rgbMistura.b} · HSL {hslMistura.h}°, {hslMistura.s}%, {hslMistura.l}%
            </p>
            <label className="mt-3 block text-sm font-semibold text-gray-800">
              Proporção da cor atual: {String(misturaPct).replace('.', ',')}%
              <input
                type="range"
                min={0}
                max={100}
                step={0.1}
                value={misturaPct}
                onChange={(e) => setMisturaPct(Number(e.target.value))}
                className="mt-1 w-full accent-green-700"
                aria-label="Proporção da cor atual na mistura"
              />
            </label>
            <div className="mt-2 flex flex-wrap items-center gap-3">
              <label className="flex items-center gap-2 text-sm font-semibold text-gray-800">
                Proporção exata
                <input
                  type="number"
                  min={0}
                  max={100}
                  step={0.1}
                  value={misturaPct}
                  aria-label="Proporção exata da mistura"
                  onChange={(e) => {
                    const n = numero(e.target.value, 0, 100);
                    if (n !== null) setMisturaPct(Math.round(n * 10) / 10);
                  }}
                  className="h-11 w-24 rounded-lg border border-gray-300 bg-white px-2 text-center font-mono text-sm text-gray-800"
                />
                %
              </label>
              <button
                type="button"
                onClick={() => atualizarCor(misturaCampo, corMisturada)}
                className="inline-flex min-h-11 items-center gap-2 rounded-full px-5 text-sm font-bold"
                style={{ background: rascunho.botao, color: rascunho.botaoTexto }}
              >
                <Palette size={18} aria-hidden="true" /> Aplicar mistura
              </button>
            </div>
          </section>

        <div className="grid items-start gap-5 xl:grid-cols-2" aria-label="Pré-visualização geral e legibilidade">
          {/* Prévia fiel à sidebar real */}
          <section aria-labelledby="previa" className="rounded-2xl border border-gray-200 bg-white p-4 shadow-sm sm:p-6">
            <h3 id="previa" className="text-base font-bold text-gray-900">Pré-visualização</h3>
            <div
              className="mt-4 flex overflow-hidden rounded-2xl border"
              style={{ background: rascunho.fundo, borderColor: rascunho.borda, color: rascunho.texto }}
            >
              <div
                className="relative shrink-0 p-3"
                style={{
                  width: Math.min(rascunho.sidebarLargura, 180),
                  // Mesma regra da sidebar real: cor uniforme, transparência única.
                  background: `color-mix(in srgb, ${rascunho.sidebarFundo} ${100 - rascunho.sidebarTransparencia}%, transparent)`,
                  borderRight: `1px solid ${rascunho.sidebarBorda}`,
                  color: rascunho.sidebarTexto,
                }}
              >
                <span
                  className="absolute right-2 top-2 grid h-7 w-7 place-items-center rounded-full"
                  style={{ background: rascunho.sidebarHover, color: rascunho.sidebarTextoSuave, border: `1px solid ${rascunho.sidebarBorda}` }}
                  aria-hidden="true"
                >
                  <Pin size={14} />
                </span>
                <span className="grid h-10 w-10 place-items-center rounded-full font-extrabold" style={{ background: rascunho.botao, color: rascunho.botaoTexto }}>
                  ML
                </span>
                <p className="mt-2 text-sm font-bold leading-tight">Matopiba Log</p>
                <p className="text-xs" style={{ color: rascunho.sidebarTextoSuave }}>Operação sob controle</p>
                <p className="mt-3 text-[10px] font-bold uppercase tracking-widest" style={{ color: rascunho.sidebarTextoSuave }}>Operação</p>
                <p className="mt-1 rounded-full px-3 py-2 text-xs font-semibold" style={{ background: rascunho.sidebarAtivo, color: rascunho.sidebarAtivoTexto }}>
                  Dashboard
                </p>
                <p className="rounded-full px-3 py-2 text-xs" style={{ background: rascunho.sidebarHover, color: rascunho.sidebarHoverTexto }}>Frota</p>
                <p className="px-3 py-2 text-xs">Fretes</p>
              </div>
              <div className="min-w-0 flex-1 p-3 min-[480px]:p-4">
                <p className="flex items-center gap-2 font-bold" style={{ color: rascunho.textoTitulo }}>
                  <Truck size={18} aria-hidden="true" style={{ color: rascunho.acento }} /> Viagens de hoje
                </p>
                <div className="mt-3 grid grid-cols-2 gap-2">
                  {[['Em andamento', '12'], ['Pendências', '4']].map(([rotulo, valor]) => (
                    <div key={rotulo} className="rounded-xl border p-3" style={{ background: rascunho.card, borderColor: rascunho.borda }}>
                      <p className="text-xs" style={{ color: rascunho.textoSuave }}>{rotulo}</p>
                      <p className="text-2xl font-bold" style={{ color: rascunho.textoTitulo }}>{valor}</p>
                    </div>
                  ))}
                </div>
                <button
                  type="button"
                  className="mt-3 min-h-11 rounded-full px-5 text-sm font-bold"
                  style={{ background: rascunho.botao, color: rascunho.botaoTexto }}
                  onClick={() => setMensagem('Prévia: é assim que os botões principais vão ficar.')}
                >
                  Novo frete
                </button>
              </div>
            </div>
            <p className="mt-3 text-sm text-gray-600">
              A cor da sidebar agora é uniforme em toda a altura do menu — sem esmaecer de cima
              para baixo. A transparência é controlada só pela barra da seção da sidebar.
            </p>
          </section>



          {/* Contraste */}
          <section aria-labelledby="contraste" className="rounded-2xl border border-gray-200 bg-white p-4 shadow-sm sm:p-6">
            <h3 id="contraste" className="text-base font-bold text-gray-900">Legibilidade (contraste AA)</h3>
            {reprovados.length > 0 ? (
              <p role="alert" className="mt-2 flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-sm font-medium text-amber-800">
                <AlertTriangle size={18} className="mt-0.5 shrink-0" aria-hidden="true" />
                {reprovados.length} combinação(ões) abaixo do mínimo de leitura (4,5:1). Dá para salvar,
                mas o operador pode ter dificuldade para ler.
              </p>
            ) : (
              <p className="mt-2 flex items-center gap-2 text-sm font-medium text-green-800">
                <Check size={18} aria-hidden="true" /> Todas as combinações principais passam no AA.
              </p>
            )}
            <ul className="mt-3 space-y-1.5 text-sm">
              {avisos.map((a) => (
                <li key={a.par} className="flex items-center justify-between gap-3">
                  <span className="text-gray-700">{a.par}</span>
                  <span className={`font-mono font-semibold ${a.ok ? 'text-green-700' : 'text-amber-700'}`}>
                    {a.razao.toFixed(2).replace('.', ',')}:1 {a.ok ? '✓' : '⚠'}
                  </span>
                </li>
              ))}
            </ul>
            <p className="mt-3 text-xs text-gray-500">
              Com transparência alta na sidebar, o contraste real também depende do fundo da tela atrás do menu.
            </p>
          </section>
        </div>
      </div>

      {/* Ações */}
      <div className="sticky bottom-2 flex flex-wrap gap-2 rounded-2xl border border-gray-200 bg-white/95 px-3 py-2 shadow-lg backdrop-blur">
        <button
          type="button"
          onClick={salvar}
          disabled={!alterado}
          className="inline-flex min-h-11 items-center gap-2 rounded-full bg-green-700 px-5 text-sm font-bold text-white hover:bg-green-800 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Save size={18} aria-hidden="true" /> {alterado ? `Salvar tema do ${rotuloDispositivo}` : `Tema do ${rotuloDispositivo} salvo`}
        </button>
        <button
          type="button"
          onClick={descartar}
          disabled={!alterado}
          className="inline-flex min-h-11 items-center gap-2 rounded-full border border-gray-300 bg-white px-5 text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50"
        >
          Descartar alterações
        </button>
        <button
          type="button"
          onClick={restaurarPadrao}
          className="inline-flex min-h-11 items-center gap-2 rounded-full border border-gray-300 bg-white px-5 text-sm font-semibold text-gray-700 hover:bg-gray-50"
        >
          <RotateCcw size={18} aria-hidden="true" /> Restaurar padrão do {rotuloDispositivo}
        </button>
        <button
          type="button"
          onClick={exportar}
          className="inline-flex min-h-11 items-center gap-2 rounded-full border border-gray-300 bg-white px-5 text-sm font-semibold text-gray-700 hover:bg-gray-50"
        >
          <Download size={18} aria-hidden="true" /> Exportar JSON
        </button>
        <button
          type="button"
          onClick={() => arquivoRef.current?.click()}
          className="inline-flex min-h-11 items-center gap-2 rounded-full border border-gray-300 bg-white px-5 text-sm font-semibold text-gray-700 hover:bg-gray-50"
        >
          <Upload size={18} aria-hidden="true" /> Importar JSON
        </button>
        <input
          ref={arquivoRef}
          type="file"
          accept="application/json,.json"
          className="hidden"
          aria-label="Arquivo JSON do tema"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void importar(f);
            e.target.value = '';
          }}
        />
      </div>
    </div>
  );
};
