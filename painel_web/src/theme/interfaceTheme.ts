// Tema personalizável da interface (macrofrente 2026-12-11, v2).
// Tokens globais: a escolha do operador vale para a plataforma inteira.
// A SIDEBAR tem controles próprios, separados das demais áreas (fundo,
// transparência, textos, item ativo, hover, borda e largura), porque é a
// superfície que o operador olha o dia todo. Persistência local por
// navegador; exportar/importar JSON leva o tema para outro aparelho.
// Temas salvos na v1 (sem campos de sidebar) são migrados derivando os
// novos campos das cores antigas — nada se perde.

const HEX = /^#[0-9a-fA-F]{6}$/;
export const corValida = (v: unknown): v is string => typeof v === 'string' && HEX.test(v);

export interface TemaInterface {
  nome: string;
  // Tela e superfícies
  fundo: string;
  menu: string; // cabeçalho superior
  card: string;
  borda: string;
  // Textos por área
  texto: string;
  textoTitulo: string;
  textoSuave: string;
  botaoTexto: string;
  // Acento e botões
  acento: string;
  botao: string;
  // Sidebar (seção separada na página de edição)
  sidebarFundo: string;
  sidebarTransparencia: number; // 0 = sólido, 90 = quase transparente
  sidebarTexto: string;
  sidebarTextoSuave: string;
  sidebarAtivo: string; // fundo do item ativo
  sidebarAtivoTexto: string;
  sidebarHover: string; // fundo do item sob o cursor
  sidebarHoverTexto: string;
  sidebarBorda: string;
  sidebarLargura: number; // px, aberta (recolhida continua 72)
  // Cards (seção separada)
  cardBorda: string;
  cardBordaEspessura: number; // px
  cardRaio: number; // px
  // Campos/inputs (seção separada)
  campoFundo: string;
  campoBorda: string;
  campoTexto: string;
  campoPlaceholder: string;
  campoFoco: string;
  campoBordaEspessura: number; // px
  campoRaio: number; // px
}

export type CampoCorTema = Exclude<keyof TemaInterface, 'nome' | CampoNumeroTema>;
export type CampoNumeroTema = 'sidebarTransparencia' | 'sidebarLargura' | 'cardBordaEspessura' | 'cardRaio' | 'campoBordaEspessura' | 'campoRaio';
export type CampoTema = CampoCorTema | CampoNumeroTema;

export interface DefinicaoCampo {
  campo: CampoCorTema;
  rotulo: string;
  ajuda: string;
  secao: 'sidebar' | 'tela' | 'cards' | 'campos' | 'textos' | 'acoes';
}

export const CAMPOS_TEMA: DefinicaoCampo[] = [
  // Sidebar primeiro: seção própria, separada das outras.
  { campo: 'sidebarFundo', rotulo: 'Fundo da sidebar', ajuda: 'Cor uniforme em toda a altura do menu lateral', secao: 'sidebar' },
  { campo: 'sidebarTexto', rotulo: 'Fonte normal da sidebar', ajuda: 'Letra dos itens do menu lateral', secao: 'sidebar' },
  { campo: 'sidebarTextoSuave', rotulo: 'Texto secundário da sidebar', ajuda: 'Títulos de grupo e legendas do menu', secao: 'sidebar' },
  { campo: 'sidebarAtivo', rotulo: 'Fundo do item selecionado', ajuda: 'Fundo da página atual no menu', secao: 'sidebar' },
  { campo: 'sidebarAtivoTexto', rotulo: 'Fonte do item selecionado', ajuda: 'Letra da página atual no menu', secao: 'sidebar' },
  { campo: 'sidebarHover', rotulo: 'Fundo ao passar o mouse', ajuda: 'Fundo do item sob o cursor/toque', secao: 'sidebar' },
  { campo: 'sidebarHoverTexto', rotulo: 'Fonte ao passar o mouse', ajuda: 'Letra do item sob o cursor/toque', secao: 'sidebar' },
  { campo: 'sidebarBorda', rotulo: 'Borda da sidebar', ajuda: 'Contorno do menu lateral', secao: 'sidebar' },
  // Tela e superfícies
  { campo: 'fundo', rotulo: 'Fundo da tela', ajuda: 'Área atrás dos cards, por completo', secao: 'tela' },
  { campo: 'menu', rotulo: 'Cabeçalho superior', ajuda: 'Barra do topo da tela', secao: 'tela' },
  { campo: 'card', rotulo: 'Fundo dos cards', ajuda: 'Painéis, tabelas e modais', secao: 'cards' },
  { campo: 'cardBorda', rotulo: 'Borda dos cards', ajuda: 'Contorno só dos cards', secao: 'cards' },
  { campo: 'campoFundo', rotulo: 'Fundo dos campos', ajuda: 'Caixas de texto, listas e áreas de escrita', secao: 'campos' },
  { campo: 'campoBorda', rotulo: 'Borda dos campos', ajuda: 'Contorno das caixas de entrada', secao: 'campos' },
  { campo: 'campoTexto', rotulo: 'Texto dos campos', ajuda: 'O que o operador digita', secao: 'campos' },
  { campo: 'campoPlaceholder', rotulo: 'Texto de exemplo dos campos', ajuda: 'Dica apagada dentro do campo vazio', secao: 'campos' },
  { campo: 'campoFoco', rotulo: 'Foco dos campos', ajuda: 'Borda e brilho do campo selecionado', secao: 'campos' },
  { campo: 'borda', rotulo: 'Bordas', ajuda: 'Divisórias e contornos dos cards', secao: 'tela' },
  // Textos por área
  { campo: 'texto', rotulo: 'Texto principal', ajuda: 'Conteúdo dos cards e tabelas', secao: 'textos' },
  { campo: 'textoTitulo', rotulo: 'Títulos', ajuda: 'Títulos de página e de seção', secao: 'textos' },
  { campo: 'textoSuave', rotulo: 'Texto secundário', ajuda: 'Legendas e ajudas', secao: 'textos' },
  { campo: 'botaoTexto', rotulo: 'Texto dos botões', ajuda: 'Letra dentro dos botões principais', secao: 'textos' },
  // Acento e botões
  { campo: 'acento', rotulo: 'Acento', ajuda: 'Foco, links e destaques', secao: 'acoes' },
  { campo: 'botao', rotulo: 'Botões principais', ajuda: 'Fundo das ações primárias', secao: 'acoes' },
];

export const SECOES_TEMA: { id: DefinicaoCampo['secao']; titulo: string; descricao: string }[] = [
  { id: 'sidebar', titulo: 'Sidebar (menu lateral)', descricao: 'Controles só do menu lateral, separados do resto da tela.' },
  { id: 'tela', titulo: 'Tela e superfícies', descricao: 'Fundo da tela, cabeçalho e bordas gerais.' },
  { id: 'cards', titulo: 'Cards', descricao: 'Fundo, borda, espessura e arredondamento só dos cards.' },
  { id: 'campos', titulo: 'Campos e entradas', descricao: 'Caixas de texto e listas: fundo, borda, texto, exemplo e foco.' },
  { id: 'textos', titulo: 'Cores dos textos', descricao: 'Cada área de texto com a sua cor.' },
  { id: 'acoes', titulo: 'Acento e botões', descricao: 'Destaques e ações principais.' },
];

type BaseTema = Pick<TemaInterface, 'nome' | 'fundo' | 'menu' | 'card' | 'texto' | 'textoSuave' | 'acento' | 'botao' | 'borda'>;

/** Completa um tema base derivando sidebar/textos das cores principais. */
export function completarTema(base: BaseTema): TemaInterface {
  return {
    ...base,
    textoTitulo: base.texto,
    botaoTexto: '#ffffff',
    sidebarFundo: base.menu,
    sidebarTransparencia: 22,
    sidebarTexto: base.texto,
    sidebarTextoSuave: base.textoSuave,
    sidebarAtivo: misturarCores(base.acento, base.card, 18),
    sidebarAtivoTexto: base.acento,
    sidebarHover: misturarCores(base.card, base.menu, 60),
    sidebarHoverTexto: base.texto,
    sidebarBorda: base.borda,
    sidebarLargura: 232,
    cardBorda: base.borda,
    cardBordaEspessura: 1,
    cardRaio: 22,
    campoFundo: base.card,
    campoBorda: misturarCores(base.borda, base.textoSuave, 70),
    campoTexto: base.texto,
    campoPlaceholder: misturarCores(base.textoSuave, base.fundo, 65),
    campoFoco: base.acento,
    campoBordaEspessura: 1,
    campoRaio: 12,
  };
}

export const TEMA_PADRAO: TemaInterface = completarTema({
  nome: 'Clara Matopiba',
  fundo: '#f6f4ef',
  menu: '#eef5ee',
  card: '#ffffff',
  texto: '#1c2b22',
  textoSuave: '#57503f',
  acento: '#1f6630',
  botao: '#185428',
  borda: '#ddd6c6',
});

export const TEMAS_PRONTOS: TemaInterface[] = [
  TEMA_PADRAO,
  completarTema({ nome: 'Petróleo noturno', fundo: '#0a2e29', menu: '#103b34', card: '#123f37', texto: '#eef6f1', textoSuave: '#b7cec2', acento: '#84bf88', botao: '#2e7d3a', borda: '#1f5a4b' }),
  completarTema({ nome: 'Cerrado seco', fundo: '#f3ead9', menu: '#e9dcc0', card: '#fffaf0', texto: '#33291a', textoSuave: '#6b5b40', acento: '#9a6a1f', botao: '#7c5410', borda: '#d8c49a' }),
  completarTema({ nome: 'Azul noite', fundo: '#0f172a', menu: '#16213c', card: '#1b2947', texto: '#e8eefc', textoSuave: '#a9b8d8', acento: '#7db4ff', botao: '#2563eb', borda: '#2c3d63' }),
  completarTema({ nome: 'Grafite moderno', fundo: '#17181c', menu: '#202127', card: '#26272f', texto: '#f2f2f5', textoSuave: '#b8b9c4', acento: '#a3e635', botao: '#4d7c0f', borda: '#3a3b45' }),
  completarTema({ nome: 'Branco gelo', fundo: '#eef2f5', menu: '#e2eaf0', card: '#ffffff', texto: '#16222c', textoSuave: '#4d6070', acento: '#0e7490', botao: '#155e75', borda: '#c3d2dd' }),
  completarTema({ nome: 'Terra e estrada', fundo: '#f7efe6', menu: '#efe0d2', card: '#fffdf9', texto: '#38251a', textoSuave: '#74584a', acento: '#b45309', botao: '#92400e', borda: '#e0cbb6' }),
  completarTema({ nome: 'Verde vivo', fundo: '#eef7ea', menu: '#dff0d6', card: '#ffffff', texto: '#17301a', textoSuave: '#48614c', acento: '#16a34a', botao: '#15803d', borda: '#bcd8b2' }),
  completarTema({ nome: 'Roxo contido', fundo: '#f4f1fa', menu: '#e9e2f5', card: '#ffffff', texto: '#2a2140', textoSuave: '#5d5478', acento: '#7c3aed', botao: '#6d28d9', borda: '#d4c8ec' }),
];

export const CHAVE_TEMA = 'matopibalog_tema_interface';

const numeroLimitado = (v: unknown, min: number, max: number, padrao: number): number => {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n * 10) / 10)) : padrao;
};

export function normalizarTema(bruto: unknown): TemaInterface | null {
  if (!bruto || typeof bruto !== 'object') return null;
  const o = bruto as Record<string, unknown>;
  // Núcleo v1 é obrigatório; campos novos ausentes são derivados (migração).
  const nucleo: (keyof BaseTema)[] = ['fundo', 'menu', 'card', 'texto', 'textoSuave', 'acento', 'botao', 'borda'];
  for (const campo of nucleo) if (!corValida(o[campo])) return null;
  const base = completarTema({
    nome: typeof o.nome === 'string' && o.nome.trim() ? o.nome.trim().slice(0, 60) : 'Tema personalizado',
    fundo: (o.fundo as string).toLowerCase(),
    menu: (o.menu as string).toLowerCase(),
    card: (o.card as string).toLowerCase(),
    texto: (o.texto as string).toLowerCase(),
    textoSuave: (o.textoSuave as string).toLowerCase(),
    acento: (o.acento as string).toLowerCase(),
    botao: (o.botao as string).toLowerCase(),
    borda: (o.borda as string).toLowerCase(),
  });
  for (const { campo } of CAMPOS_TEMA) {
    if (corValida(o[campo])) base[campo] = (o[campo] as string).toLowerCase();
  }
  base.sidebarTransparencia = numeroLimitado(o.sidebarTransparencia, 0, 90, base.sidebarTransparencia);
  base.sidebarLargura = numeroLimitado(o.sidebarLargura, 200, 300, base.sidebarLargura);
  base.cardBordaEspessura = numeroLimitado(o.cardBordaEspessura, 0, 4, base.cardBordaEspessura);
  base.cardRaio = numeroLimitado(o.cardRaio, 0, 36, base.cardRaio);
  base.campoBordaEspessura = numeroLimitado(o.campoBordaEspessura, 0, 4, base.campoBordaEspessura);
  base.campoRaio = numeroLimitado(o.campoRaio, 0, 28, base.campoRaio);
  return base;
}

export function carregarTema(): TemaInterface {
  try {
    const salvo = localStorage.getItem(CHAVE_TEMA);
    if (salvo) return normalizarTema(JSON.parse(salvo)) ?? TEMA_PADRAO;
  } catch { /* armazenamento indisponível: padrão */ }
  return TEMA_PADRAO;
}

export function salvarTema(tema: TemaInterface) {
  try { localStorage.setItem(CHAVE_TEMA, JSON.stringify(tema)); } catch { /* segue aplicado na sessão */ }
}

export function apagarTemaSalvo() {
  try { localStorage.removeItem(CHAVE_TEMA); } catch { /* noop */ }
}

const mistura = (cor: string, outra: string, pct: number) =>
  `color-mix(in srgb, ${cor} ${pct}%, ${outra})`;

/** Aplica os tokens no documento inteiro (variáveis do Tailwind + próprias). */
export function aplicarTema(tema: TemaInterface, raiz: HTMLElement = document.documentElement) {
  const s = raiz.style;
  s.setProperty('--tema-fundo', tema.fundo);
  s.setProperty('--tema-menu', tema.menu);
  s.setProperty('--tema-card', tema.card);
  s.setProperty('--tema-texto', tema.texto);
  s.setProperty('--tema-texto-titulo', tema.textoTitulo);
  s.setProperty('--tema-texto-suave', tema.textoSuave);
  s.setProperty('--tema-botao-texto', tema.botaoTexto);
  s.setProperty('--tema-acento', tema.acento);
  s.setProperty('--tema-botao', tema.botao);
  s.setProperty('--tema-borda', tema.borda);
  // Sidebar: cor UNIFORME em toda a altura (sem gradiente que esmaece de
  // cima para baixo — erro relatado por Jordão). A transparência entra
  // como opacidade única do fundo inteiro.
  const opacidadeSidebar = 100 - tema.sidebarTransparencia;
  s.setProperty('--tema-sidebar-fundo', mistura(tema.sidebarFundo, 'transparent', opacidadeSidebar));
  s.setProperty('--tema-sidebar-fundo-solido', tema.sidebarFundo);
  s.setProperty('--tema-sidebar-transparencia', String(tema.sidebarTransparencia));
  s.setProperty('--tema-sidebar-texto', tema.sidebarTexto);
  s.setProperty('--tema-sidebar-texto-suave', tema.sidebarTextoSuave);
  s.setProperty('--tema-sidebar-ativo', tema.sidebarAtivo);
  s.setProperty('--tema-sidebar-ativo-texto', tema.sidebarAtivoTexto);
  s.setProperty('--tema-sidebar-hover', tema.sidebarHover);
  s.setProperty('--tema-sidebar-hover-texto', tema.sidebarHoverTexto);
  s.setProperty('--tema-sidebar-borda', tema.sidebarBorda);
  s.setProperty('--tema-sidebar-largura', `${tema.sidebarLargura}px`);
  s.setProperty('--tema-card-borda', tema.cardBorda);
  s.setProperty('--tema-card-borda-espessura', `${tema.cardBordaEspessura}px`);
  s.setProperty('--tema-card-raio', `${tema.cardRaio}px`);
  s.setProperty('--tema-campo-fundo', tema.campoFundo);
  s.setProperty('--tema-campo-borda', tema.campoBorda);
  s.setProperty('--tema-campo-texto', tema.campoTexto);
  s.setProperty('--tema-campo-placeholder', tema.campoPlaceholder);
  s.setProperty('--tema-campo-foco', tema.campoFoco);
  s.setProperty('--tema-campo-borda-espessura', `${tema.campoBordaEspessura}px`);
  s.setProperty('--tema-campo-raio', `${tema.campoRaio}px`);
  // Escalas existentes do painel: telas já escritas adotam o tema sem reescrita.
  s.setProperty('--color-gray-50', tema.fundo);
  s.setProperty('--color-gray-100', mistura(tema.fundo, tema.borda, 55));
  s.setProperty('--color-gray-200', tema.borda);
  s.setProperty('--color-gray-300', mistura(tema.borda, tema.textoSuave, 70));
  s.setProperty('--color-gray-400', mistura(tema.textoSuave, tema.fundo, 65));
  s.setProperty('--color-gray-500', tema.textoSuave);
  s.setProperty('--color-gray-600', mistura(tema.textoSuave, tema.texto, 55));
  s.setProperty('--color-gray-700', mistura(tema.texto, tema.textoSuave, 75));
  s.setProperty('--color-gray-800', mistura(tema.texto, tema.fundo, 88));
  s.setProperty('--color-gray-900', tema.textoTitulo);
  s.setProperty('--tinta', tema.texto);
  s.setProperty('--color-green-50', mistura(tema.acento, tema.card, 10));
  s.setProperty('--color-green-100', mistura(tema.acento, tema.card, 20));
  s.setProperty('--color-green-200', mistura(tema.acento, tema.card, 35));
  s.setProperty('--color-green-500', tema.acento);
  s.setProperty('--color-green-600', tema.acento);
  s.setProperty('--color-green-700', tema.botao);
  s.setProperty('--color-green-800', mistura(tema.botao, '#000000', 82));
  s.setProperty('--color-emerald-800', tema.menu);
  s.setProperty('--vidro', mistura(tema.card, 'transparent', 62));
  s.setProperty('--vidro-forte', mistura(tema.card, 'transparent', 88));
  s.setProperty('--vidro-borda', mistura(tema.borda, 'transparent', 80));
  s.setProperty('--linha-verde', mistura(tema.acento, 'transparent', 16));
  raiz.dataset.temaInterface = tema.nome;
}

export function iniciarTemaInterface() {
  if (typeof document === 'undefined') return;
  aplicarTema(carregarTema());
}

// ── Conversões precisas HEX ⇄ RGB ⇄ HSL ────────────────────────────────────
export interface Rgb { r: number; g: number; b: number }
export interface Hsl { h: number; s: number; l: number }

export function hexParaRgb(hex: string): Rgb {
  return {
    r: parseInt(hex.slice(1, 3), 16),
    g: parseInt(hex.slice(3, 5), 16),
    b: parseInt(hex.slice(5, 7), 16),
  };
}

export function rgbParaHex({ r, g, b }: Rgb): string {
  const canal = (v: number) => Math.min(255, Math.max(0, Math.round(v))).toString(16).padStart(2, '0');
  return `#${canal(r)}${canal(g)}${canal(b)}`;
}

export function rgbParaHsl({ r, g, b }: Rgb): Hsl {
  const [rn, gn, bn] = [r / 255, g / 255, b / 255];
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l: Math.round(l * 1000) / 10 };
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) * 60;
  else if (max === gn) h = ((bn - rn) / d + 2) * 60;
  else h = ((rn - gn) / d + 4) * 60;
  return { h: Math.round(h * 10) / 10, s: Math.round(s * 1000) / 10, l: Math.round(l * 1000) / 10 };
}

export function hslParaRgb({ h, s, l }: Hsl): Rgb {
  const hn = ((h % 360) + 360) % 360 / 360;
  const sn = Math.min(100, Math.max(0, s)) / 100;
  const ln = Math.min(100, Math.max(0, l)) / 100;
  if (sn === 0) {
    const v = Math.round(ln * 255);
    return { r: v, g: v, b: v };
  }
  const q = ln < 0.5 ? ln * (1 + sn) : ln + sn - ln * sn;
  const p = 2 * ln - q;
  const canal = (t: number) => {
    let tn = t;
    if (tn < 0) tn += 1;
    if (tn > 1) tn -= 1;
    if (tn < 1 / 6) return p + (q - p) * 6 * tn;
    if (tn < 1 / 2) return q;
    if (tn < 2 / 3) return p + (q - p) * (2 / 3 - tn) * 6;
    return p;
  };
  return {
    r: Math.round(canal(hn + 1 / 3) * 255),
    g: Math.round(canal(hn) * 255),
    b: Math.round(canal(hn - 1 / 3) * 255),
  };
}

export const hexParaHsl = (hex: string): Hsl => rgbParaHsl(hexParaRgb(hex));
export const hslParaHex = (hsl: Hsl): string => rgbParaHex(hslParaRgb(hsl));

// ── Contraste (WCAG) ────────────────────────────────────────────────────────
function luminancia(hex: string): number {
  const canal = (i: number) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * canal(1) + 0.7152 * canal(3) + 0.0722 * canal(5);
}

export function razaoContraste(a: string, b: string): number {
  if (!corValida(a) || !corValida(b)) return 1;
  const [maior, menor] = [luminancia(a), luminancia(b)].sort((x, y) => y - x);
  return (maior + 0.05) / (menor + 0.05);
}

export interface AvisoContraste { par: string; razao: number; ok: boolean }

export function avisosContraste(tema: TemaInterface): AvisoContraste[] {
  const pares: [string, string, string][] = [
    ['Texto no fundo', tema.texto, tema.fundo],
    ['Títulos no fundo', tema.textoTitulo, tema.fundo],
    ['Texto nos cards', tema.texto, tema.card],
    ['Texto secundário nos cards', tema.textoSuave, tema.card],
    ['Texto na sidebar', tema.sidebarTexto, tema.sidebarFundo],
    ['Texto secundário na sidebar', tema.sidebarTextoSuave, tema.sidebarFundo],
    ['Item selecionado da sidebar', tema.sidebarAtivoTexto, tema.sidebarAtivo],
    ['Item da sidebar ao passar o mouse', tema.sidebarHoverTexto, tema.sidebarHover],
    ['Texto nos botões', tema.botaoTexto, tema.botao],
    ['Acento nos cards', tema.acento, tema.card],
  ];
  return pares.map(([par, frente, tras]) => {
    const razao = razaoContraste(frente, tras);
    return { par, razao, ok: razao >= 4.5 };
  });
}

/** Mistura duas cores hex em RGB (pct = peso da primeira, 0–100, aceita decimal). */
export function misturarCores(a: string, b: string, pct: number): string {
  if (!corValida(a) || !corValida(b)) return a;
  const peso = Math.min(100, Math.max(0, pct)) / 100;
  const ca = hexParaRgb(a);
  const cb = hexParaRgb(b);
  return rgbParaHex({
    r: ca.r * peso + cb.r * (1 - peso),
    g: ca.g * peso + cb.g * (1 - peso),
    b: ca.b * peso + cb.b * (1 - peso),
  });
}

/** Mistura em HSL pelo caminho curto do círculo de matiz (transição de cor mais natural). */
export function misturarCoresHsl(a: string, b: string, pct: number): string {
  if (!corValida(a) || !corValida(b)) return a;
  const peso = Math.min(100, Math.max(0, pct)) / 100;
  const ha = hexParaHsl(a);
  const hb = hexParaHsl(b);
  let dh = hb.h - ha.h;
  if (dh > 180) dh -= 360;
  if (dh < -180) dh += 360;
  return hslParaHex({
    h: ha.h + dh * (1 - peso),
    s: ha.s * peso + hb.s * (1 - peso),
    l: ha.l * peso + hb.l * (1 - peso),
  });
}

export function exportarTema(tema: TemaInterface): string {
  return JSON.stringify({ matopibaLogTema: 3, ...tema }, null, 2);
}

export function importarTema(texto: string): TemaInterface | null {
  try { return normalizarTema(JSON.parse(texto)); } catch { return null; }
}
