import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle, ArrowLeft, Check, Download, Palette, Pin, RotateCcw, Save, Truck, Upload,
} from 'lucide-react';
import {
  CAMPOS_TEMA, TEMAS_PRONTOS, TEMA_PADRAO, apagarTemaSalvo, aplicarTema, avisosContraste,
  carregarTema, corValida, exportarTema, importarTema, misturarCores, salvarTema,
  type CampoTema, type TemaInterface,
} from '../theme/interfaceTheme';

// Página dedicada de edição da interface (via Configurações): temas modernos
// prontos + mistura livre de cores por área, com pré-visualização ao vivo na
// plataforma inteira. Salvar grava neste navegador; exportar/importar JSON
// leva o tema para outro aparelho. Restaurar volta ao padrão Clara Matopiba.
export const EdicaoInterface: React.FC = () => {
  const [salvo, setSalvo] = useState<TemaInterface>(() => carregarTema());
  const [rascunho, setRascunho] = useState<TemaInterface>(salvo);
  const [mensagem, setMensagem] = useState<string | null>(null);
  const [erroImportacao, setErroImportacao] = useState<string | null>(null);
  const arquivoRef = useRef<HTMLInputElement>(null);

  // Misturador: área alvo + segunda cor + proporção.
  const [misturaCampo, setMisturaCampo] = useState<CampoTema>('fundo');
  const [misturaCor, setMisturaCor] = useState('#185428');
  const [misturaPct, setMisturaPct] = useState(70);

  const alterado = JSON.stringify(rascunho) !== JSON.stringify(salvo);
  const avisos = useMemo(() => avisosContraste(rascunho), [rascunho]);
  const reprovados = avisos.filter((a) => !a.ok);
  const corMisturada = misturarCores(rascunho[misturaCampo], misturaCor, misturaPct);

  // Pré-visualização ao vivo: o rascunho vale para a tela inteira enquanto
  // edita; sair sem salvar restaura o tema gravado.
  useEffect(() => { aplicarTema(rascunho); }, [rascunho]);
  useEffect(() => () => { aplicarTema(carregarTema()); }, []);

  const atualizar = (campo: CampoTema, valor: string) => {
    if (!corValida(valor)) return;
    setMensagem(null);
    setRascunho((t) => ({ ...t, nome: 'Tema personalizado', [campo]: valor.toLowerCase() }));
  };

  const aplicarPreset = (tema: TemaInterface) => {
    setMensagem(null);
    setRascunho({ ...tema });
  };

  const salvar = () => {
    salvarTema(rascunho);
    setSalvo(rascunho);
    setMensagem(`Tema “${rascunho.nome}” salvo neste navegador.`);
  };

  const descartar = () => {
    setRascunho(salvo);
    setMensagem('Alterações descartadas; tema salvo restaurado.');
  };

  const restaurarPadrao = () => {
    apagarTemaSalvo();
    setSalvo(TEMA_PADRAO);
    setRascunho(TEMA_PADRAO);
    setMensagem('Tema padrão Clara Matopiba restaurado.');
  };

  const exportar = () => {
    const blob = new Blob([exportarTema(rascunho)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'matopiba-log-tema-interface.json';
    a.click();
    URL.revokeObjectURL(url);
  };

  const importar = async (arquivo: File) => {
    const tema = importarTema(await arquivo.text());
    if (!tema) {
      setErroImportacao('Arquivo inválido: esperava um tema exportado daqui (JSON com as oito cores).');
      return;
    }
    setErroImportacao(null);
    setRascunho(tema);
    setMensagem(`Tema “${tema.nome}” importado — confira e salve para manter.`);
  };

  return (
    <div className="mx-auto w-full max-w-6xl space-y-5 pb-24">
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
            Temas prontos ou cores misturadas por você para fundo, menus, cards, texto e botões.
            A prévia é ao vivo na plataforma inteira; só fica gravada quando você salva.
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

      {/* Temas prontos */}
      <section aria-labelledby="temas-prontos" className="rounded-2xl border border-gray-200 bg-white p-4 shadow-sm sm:p-6">
        <h3 id="temas-prontos" className="text-base font-bold text-gray-900">Temas modernos prontos</h3>
        <p className="mt-1 text-sm text-gray-600">Um toque aplica na hora. Depois ajuste qualquer cor abaixo.</p>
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
                  {[tema.menu, tema.card, tema.acento, tema.botao, tema.borda].map((cor, i) => (
                    <span key={i} className="h-6 flex-1 rounded-md border" style={{ background: cor, borderColor: tema.borda }} />
                  ))}
                </span>
                <span className="mt-2 block text-xs" style={{ color: tema.textoSuave }}>
                  Fundo {tema.fundo} · Botões {tema.botao}
                </span>
              </button>
            );
          })}
        </div>
      </section>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        {/* Cores por área */}
        <section aria-labelledby="cores-area" className="rounded-2xl border border-gray-200 bg-white p-4 shadow-sm sm:p-6">
          <h3 id="cores-area" className="text-base font-bold text-gray-900">Cores por área</h3>
          <p className="mt-1 text-sm text-gray-600">Toque na cor ou digite o código hexadecimal.</p>
          <div className="mt-4 space-y-3">
            {CAMPOS_TEMA.map(({ campo, rotulo, ajuda }) => (
              <div key={campo} className="flex flex-wrap items-center gap-3">
                <label htmlFor={`cor-${campo}`} className="min-w-40 flex-1">
                  <span className="block text-sm font-semibold text-gray-800">{rotulo}</span>
                  <span className="block text-xs text-gray-500">{ajuda}</span>
                </label>
                <input
                  id={`cor-${campo}`}
                  type="color"
                  value={rascunho[campo]}
                  onChange={(e) => atualizar(campo, e.target.value)}
                  className="h-11 w-14 shrink-0 cursor-pointer rounded-lg border border-gray-300 bg-white p-1"
                  aria-label={`Escolher cor: ${rotulo}`}
                />
                <input
                  type="text"
                  value={rascunho[campo]}
                  onChange={(e) => atualizar(campo, e.target.value.trim())}
                  pattern="#[0-9a-fA-F]{6}"
                  className="h-11 w-28 shrink-0 rounded-lg border border-gray-300 bg-white px-3 font-mono text-sm uppercase text-gray-800"
                  aria-label={`Código hexadecimal: ${rotulo}`}
                />
              </div>
            ))}
          </div>

          {/* Misturador */}
          <div className="mt-6 border-t border-gray-200 pt-5">
            <h4 className="text-sm font-bold text-gray-900">Misturar cores</h4>
            <p className="mt-1 text-sm text-gray-600">
              Misture a cor atual de uma área com outra cor, na proporção que quiser.
            </p>
            <div className="mt-3 flex flex-wrap items-end gap-3">
              <label className="min-w-36 flex-1 text-sm font-semibold text-gray-800">
                Área
                <select
                  value={misturaCampo}
                  onChange={(e) => setMisturaCampo(e.target.value as CampoTema)}
                  className="mt-1 h-11 w-full rounded-lg border border-gray-300 bg-white px-3 text-sm text-gray-800"
                >
                  {CAMPOS_TEMA.map(({ campo, rotulo }) => (
                    <option key={campo} value={campo}>{rotulo}</option>
                  ))}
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
              <span
                className="grid h-11 w-14 place-items-center rounded-lg border border-gray-300 font-mono text-[10px] uppercase"
                style={{ background: corMisturada, color: '#ffffff', textShadow: '0 1px 2px rgba(0,0,0,.6)' }}
                aria-label={`Resultado da mistura: ${corMisturada}`}
              >
                {corMisturada}
              </span>
            </div>
            <label className="mt-3 block text-sm font-semibold text-gray-800">
              Proporção da cor atual: {misturaPct}%
              <input
                type="range"
                min={0}
                max={100}
                value={misturaPct}
                onChange={(e) => setMisturaPct(Number(e.target.value))}
                className="mt-1 w-full accent-green-700"
              />
            </label>
            <button
              type="button"
              onClick={() => atualizar(misturaCampo, corMisturada)}
              className="mt-3 inline-flex min-h-11 items-center gap-2 rounded-full bg-green-700 px-5 text-sm font-bold text-white hover:bg-green-800"
            >
              <Palette size={18} aria-hidden="true" /> Aplicar mistura
            </button>
          </div>
        </section>

        {/* Prévia + contraste */}
        <div className="space-y-5">
          <section aria-labelledby="previa" className="rounded-2xl border border-gray-200 bg-white p-4 shadow-sm sm:p-6">
            <h3 id="previa" className="text-base font-bold text-gray-900">Pré-visualização</h3>
            <div
              className="mt-4 flex overflow-hidden rounded-2xl border"
              style={{ background: rascunho.fundo, borderColor: rascunho.borda, color: rascunho.texto }}
            >
              <div
                className="relative w-28 shrink-0 p-3 min-[480px]:w-36"
                style={{ background: rascunho.menu, borderRight: `1px solid ${rascunho.borda}` }}
              >
                <span
                  className="absolute right-2 top-2 grid h-7 w-7 place-items-center rounded-full"
                  style={{ background: rascunho.card, color: rascunho.acento, border: `1px solid ${rascunho.borda}` }}
                  aria-hidden="true"
                >
                  <Pin size={14} />
                </span>
                <span className="grid h-10 w-10 place-items-center rounded-full font-extrabold text-white" style={{ background: rascunho.botao }}>
                  ML
                </span>
                <p className="mt-2 text-sm font-bold leading-tight">Matopiba Log</p>
                <p className="text-xs" style={{ color: rascunho.textoSuave }}>Operação sob controle</p>
                <p className="mt-3 rounded-full px-3 py-2 text-xs font-semibold" style={{ background: rascunho.card, color: rascunho.acento }}>
                  Dashboard
                </p>
                <p className="px-3 py-2 text-xs" style={{ color: rascunho.textoSuave }}>Frota</p>
                <p className="px-3 py-2 text-xs" style={{ color: rascunho.textoSuave }}>Fretes</p>
              </div>
              <div className="min-w-0 flex-1 p-3 min-[480px]:p-4">
                <p className="flex items-center gap-2 font-bold">
                  <Truck size={18} aria-hidden="true" style={{ color: rascunho.acento }} /> Viagens de hoje
                </p>
                <div className="mt-3 grid grid-cols-2 gap-2">
                  {[['Em andamento', '12'], ['Pendências', '4']].map(([rotulo, valor]) => (
                    <div key={rotulo} className="rounded-xl border p-3" style={{ background: rascunho.card, borderColor: rascunho.borda }}>
                      <p className="text-xs" style={{ color: rascunho.textoSuave }}>{rotulo}</p>
                      <p className="text-2xl font-bold">{valor}</p>
                    </div>
                  ))}
                </div>
                <button
                  type="button"
                  className="mt-3 min-h-11 rounded-full px-5 text-sm font-bold text-white"
                  style={{ background: rascunho.botao }}
                  onClick={() => setMensagem('Prévia: é assim que os botões principais vão ficar.')}
                >
                  Novo frete
                </button>
              </div>
            </div>
            <p className="mt-3 text-sm text-gray-600">
              A sidebar real também ficou mais estreita e o botão “Recolher” virou o alfinete no canto:
              toque nele para recolher ou fixar o menu aberto.
            </p>
          </section>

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
          </section>
        </div>
      </div>

      {/* Ações */}
      <div className="sticky bottom-3 flex flex-wrap gap-2 rounded-2xl border border-gray-200 bg-white/95 p-3 shadow-lg backdrop-blur">
        <button
          type="button"
          onClick={salvar}
          disabled={!alterado}
          className="inline-flex min-h-11 items-center gap-2 rounded-full bg-green-700 px-5 text-sm font-bold text-white hover:bg-green-800 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Save size={18} aria-hidden="true" /> {alterado ? 'Salvar tema' : 'Tema salvo'}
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
          <RotateCcw size={18} aria-hidden="true" /> Restaurar padrão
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
