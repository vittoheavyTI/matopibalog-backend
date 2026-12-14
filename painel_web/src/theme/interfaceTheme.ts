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
  // Títulos de grupo e comportamento dos submenus (2026-12-11)
  sidebarTituloTexto: string;
  sidebarTituloFundo: string;
  sidebarSubmenus: 'sempre' | 'expansivel'; // itens ocultos até abrir o título
  sidebarSubmenuModo: 'unico' | 'multiplo'; // abrir um recolhe o anterior ou mantém
  sidebarAltoRelevo: boolean; // menus e títulos em alto-relevo
  sidebarTituloNegrito: boolean; // títulos de seção em negrito (diferencia dos itens)
  sidebarHoverSalto: boolean; // item salta para a frente ao passar o mouse
  sidebarRaio: number; // px, arredondamento de itens e títulos
  sidebarFonte: string; // família da fonte de menus e títulos
  sidebarFonteTamanho: number; // px
  sidebarVidro: boolean; // efeito Glass: vidro fosco com blur e brilho
  sidebarVidroIntensidade: number; // 0-100: blur, saturação e brilho da borda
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

export type CampoNumeroTema = 'sidebarTransparencia' | 'sidebarLargura' | 'sidebarRaio' | 'sidebarFonteTamanho' | 'sidebarVidroIntensidade' | 'cardBordaEspessura' | 'cardRaio' | 'campoBordaEspessura' | 'campoRaio';
export type CampoOpcaoTema = 'sidebarSubmenus' | 'sidebarSubmenuModo' | 'sidebarFonte';
export type CampoInterruptorTema = 'sidebarAltoRelevo' | 'sidebarHoverSalto' | 'sidebarVidro' | 'sidebarTituloNegrito';
export type CampoCorTema = Exclude<keyof TemaInterface, 'nome' | CampoNumeroTema | CampoOpcaoTema | CampoInterruptorTema>;
export type CampoTema = CampoCorTema | CampoNumeroTema | CampoOpcaoTema | CampoInterruptorTema;

export const FONTES_SIDEBAR = [
  { id: 'sistema', rotulo: 'Fonte do sistema', familia: 'inherit' },
  { id: 'moderna', rotulo: 'Moderna (Segoe UI)', familia: "'Segoe UI', system-ui, sans-serif" },
  { id: 'classica', rotulo: 'Clássica (Georgia)', familia: "Georgia, 'Times New Roman', serif" },
  { id: 'redonda', rotulo: 'Redonda (Trebuchet)', familia: "'Trebuchet MS', Verdana, sans-serif" },
  { id: 'tecnica', rotulo: 'Técnica (Consolas)', familia: "Consolas, 'Courier New', monospace" },
] as const;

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
  { campo: 'sidebarTituloTexto', rotulo: 'Fonte dos títulos de grupo', ajuda: 'Letra dos títulos que agrupam os menus', secao: 'sidebar' },
  { campo: 'sidebarTituloFundo', rotulo: 'Fundo dos títulos de grupo', ajuda: 'Campo atrás de cada título de grupo — ou sem cor', secao: 'sidebar' },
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
    sidebarTituloTexto: base.textoSuave,
    sidebarTituloFundo: 'transparent', // sem cor por padrão (pedido de Jordão); cor é opção
    sidebarSubmenus: 'sempre',
    sidebarSubmenuModo: 'unico',
    sidebarAltoRelevo: false,
    sidebarTituloNegrito: true,
    sidebarHoverSalto: false,
    sidebarRaio: 24, // >=22 já é pílula na altura do item
    sidebarFonte: 'sistema',
    sidebarFonteTamanho: 14,
    sidebarVidro: true,
    sidebarVidroIntensidade: 55,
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

// Direção B aprovada por Jordão (2026-12-14, prévia isolada
// previa-matopiba-sem-cara-de-ia): sidebar verde-sálvia médio, fundo areia
// claro um tom abaixo dos cartões branco quente, relevo tátil ligado e
// Glass desligado por padrão (continua opcional na Edição da Interface).
// Tema salvo ANTES desta direção (v<=4) é migrado uma única vez para ela
// (incidente 2026-12-14: navegador normal preso na versão antiga e anônima
// na nova — era o tema salvo mascarando o padrão). Preferências de
// comportamento são preservadas e o tema antigo fica em backup local.
export const TEMA_PADRAO: TemaInterface = {
  ...completarTema({
    nome: 'Sálvia e areia',
    fundo: '#e9e1cf',
    menu: '#fffcf4',
    card: '#fffcf4',
    texto: '#232a24',
    textoSuave: '#47524a',
    acento: '#17663a',
    // Botão de função = verde da seleção da sidebar (pedido de Jordão
    // 2026-12-14): mesmo valor de sidebarAtivo, sem dois verdes padrão.
    botao: '#17453a',
    borda: '#d0c2a2',
  }),
  sidebarFundo: '#4e6253',
  sidebarTransparencia: 0,
  sidebarTexto: '#eef3ec',
  sidebarTextoSuave: '#e2ecdf',
  sidebarAtivo: '#17453a',
  sidebarAtivoTexto: '#ffffff',
  sidebarHover: '#435647',
  sidebarHoverTexto: '#eef3ec',
  sidebarBorda: '#71806f',
  sidebarTituloTexto: '#d8e6d5',
  sidebarTituloFundo: 'transparent',
  sidebarAltoRelevo: true,
  sidebarRaio: 6,
  sidebarVidro: false,
  cardBorda: '#d0c2a2',
  cardRaio: 8,
  campoFundo: '#f2ead8',
  campoBorda: '#ac9a72',
  campoTexto: '#232a24',
  campoPlaceholder: '#5c665a',
  campoFoco: '#9a6206',
  campoRaio: 6,
};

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
  if (o.sidebarTituloFundo === 'transparent') base.sidebarTituloFundo = 'transparent';
  base.sidebarTransparencia = numeroLimitado(o.sidebarTransparencia, 0, 90, base.sidebarTransparencia);
  base.sidebarLargura = numeroLimitado(o.sidebarLargura, 200, 300, base.sidebarLargura);
  base.cardBordaEspessura = numeroLimitado(o.cardBordaEspessura, 0, 4, base.cardBordaEspessura);
  base.cardRaio = numeroLimitado(o.cardRaio, 0, 36, base.cardRaio);
  base.campoBordaEspessura = numeroLimitado(o.campoBordaEspessura, 0, 4, base.campoBordaEspessura);
  base.campoRaio = numeroLimitado(o.campoRaio, 0, 28, base.campoRaio);
  base.sidebarRaio = numeroLimitado(o.sidebarRaio, 0, 40, base.sidebarRaio);
  base.sidebarFonteTamanho = numeroLimitado(o.sidebarFonteTamanho, 12, 17, base.sidebarFonteTamanho);
  if (o.sidebarSubmenus === 'expansivel' || o.sidebarSubmenus === 'sempre') base.sidebarSubmenus = o.sidebarSubmenus;
  if (o.sidebarSubmenuModo === 'multiplo' || o.sidebarSubmenuModo === 'unico') base.sidebarSubmenuModo = o.sidebarSubmenuModo;
  if (typeof o.sidebarAltoRelevo === 'boolean') base.sidebarAltoRelevo = o.sidebarAltoRelevo;
  if (typeof o.sidebarTituloNegrito === 'boolean') base.sidebarTituloNegrito = o.sidebarTituloNegrito;
  if (typeof o.sidebarHoverSalto === 'boolean') base.sidebarHoverSalto = o.sidebarHoverSalto;
  if (typeof o.sidebarVidro === 'boolean') base.sidebarVidro = o.sidebarVidro;
  base.sidebarVidroIntensidade = numeroLimitado(o.sidebarVidroIntensidade, 0, 100, base.sidebarVidroIntensidade);
  if (FONTES_SIDEBAR.some((f) => f.id === o.sidebarFonte)) base.sidebarFonte = o.sidebarFonte as string;
  return base;
}

// ── Configurações independentes por aparelho (2026-12-11) ───────────────────
// O Computador é a base (tema completo). Tablet e Celular guardam só as
// DIFERENÇAS em relação ao Computador: o que não foi mexido no aparelho menor
// é herdado da base — mudar a base depois reflete nos aparelhos que herdam.
// Restaurar um aparelho menor apaga as diferenças dele (volta a herdar);
// restaurar o Computador volta a base ao padrão sem apagar as diferenças.
// Temas salvos antigos (v1–v3, tema único) viram a base do Computador.
export type Dispositivo = 'desktop' | 'tablet' | 'celular';

export const DISPOSITIVOS: { id: Dispositivo; rotulo: string; faixa: string }[] = [
  { id: 'desktop', rotulo: 'Computador', faixa: 'telas a partir de 1200px' },
  { id: 'tablet', rotulo: 'Tablet', faixa: 'telas de 768px a 1199px' },
  { id: 'celular', rotulo: 'Celular', faixa: 'telas até 767px' },
];

export function detectarDispositivo(largura: number = typeof window !== 'undefined' ? window.innerWidth : 1280): Dispositivo {
  if (largura < 768) return 'celular';
  if (largura < 1200) return 'tablet';
  return 'desktop';
}

export interface TemasPorDispositivo {
  desktop: TemaInterface;
  tablet?: Partial<TemaInterface>;
  celular?: Partial<TemaInterface>;
}

const CAMPOS_NUMERO: [CampoNumeroTema, number, number][] = [
  ['sidebarTransparencia', 0, 90], ['sidebarLargura', 200, 300],
  ['sidebarRaio', 0, 40], ['sidebarFonteTamanho', 12, 17], ['sidebarVidroIntensidade', 0, 100],
  ['cardBordaEspessura', 0, 4], ['cardRaio', 0, 36],
  ['campoBordaEspessura', 0, 4], ['campoRaio', 0, 28],
];

/** Só campos válidos do tema (diferenças de um aparelho menor). */
export function normalizarTemaParcial(bruto: unknown): Partial<TemaInterface> | undefined {
  if (!bruto || typeof bruto !== 'object') return undefined;
  const o = bruto as Record<string, unknown>;
  const parcial: Partial<TemaInterface> = {};
  if (typeof o.nome === 'string' && o.nome.trim()) parcial.nome = o.nome.trim().slice(0, 60);
  for (const { campo } of CAMPOS_TEMA) {
    if (corValida(o[campo])) parcial[campo] = (o[campo] as string).toLowerCase();
  }
  if (o.sidebarTituloFundo === 'transparent') parcial.sidebarTituloFundo = 'transparent';
  for (const [campo, min, max] of CAMPOS_NUMERO) {
    if (o[campo] !== undefined && Number.isFinite(Number(o[campo]))) {
      parcial[campo] = numeroLimitado(o[campo], min, max, 0);
    }
  }
  if (o.sidebarSubmenus === 'expansivel' || o.sidebarSubmenus === 'sempre') parcial.sidebarSubmenus = o.sidebarSubmenus;
  if (o.sidebarSubmenuModo === 'multiplo' || o.sidebarSubmenuModo === 'unico') parcial.sidebarSubmenuModo = o.sidebarSubmenuModo;
  if (typeof o.sidebarAltoRelevo === 'boolean') parcial.sidebarAltoRelevo = o.sidebarAltoRelevo;
  if (typeof o.sidebarTituloNegrito === 'boolean') parcial.sidebarTituloNegrito = o.sidebarTituloNegrito;
  if (typeof o.sidebarHoverSalto === 'boolean') parcial.sidebarHoverSalto = o.sidebarHoverSalto;
  if (typeof o.sidebarVidro === 'boolean') parcial.sidebarVidro = o.sidebarVidro;
  if (FONTES_SIDEBAR.some((f) => f.id === o.sidebarFonte)) parcial.sidebarFonte = o.sidebarFonte as string;
  return Object.keys(parcial).length > 0 ? parcial : undefined;
}

export function normalizarTemas(bruto: unknown): TemasPorDispositivo | null {
  if (!bruto || typeof bruto !== 'object') return null;
  const o = bruto as Record<string, unknown>;
  // v4: { desktop, tablet?, celular? } · v1–v3: tema único = base Computador.
  const desktop = normalizarTema(o.desktop ?? bruto);
  if (!desktop) return null;
  const temas: TemasPorDispositivo = { desktop };
  const tablet = normalizarTemaParcial(o.tablet);
  const celular = normalizarTemaParcial(o.celular);
  if (tablet) temas.tablet = tablet;
  if (celular) temas.celular = celular;
  return temas;
}

export const VERSAO_TEMA_ATUAL = 5;
export const CHAVE_TEMA_BACKUP_PRE_SALVIA = `${CHAVE_TEMA}_backup_pre_salvia`;

// Preferências que não são cor: sobrevivem à migração para a direção B.
const CAMPOS_COMPORTAMENTO = [
  'sidebarLargura', 'sidebarSubmenus', 'sidebarSubmenuModo',
  'sidebarFonte', 'sidebarFonteTamanho', 'sidebarHoverSalto',
] as const;

/** Migra tema salvo pré-direção-B: cores/raios/Glass viram o padrão novo,
 *  comportamento do operador é preservado. Pura, para teste. */
export function migrarTemasPreSalvia(temas: TemasPorDispositivo): TemasPorDispositivo {
  const desktop: TemaInterface = { ...TEMA_PADRAO };
  for (const campo of CAMPOS_COMPORTAMENTO) {
    (desktop as unknown as Record<string, unknown>)[campo] = temas.desktop[campo];
  }
  const migrados: TemasPorDispositivo = { desktop };
  for (const aparelho of ['tablet', 'celular'] as const) {
    const dif = temas[aparelho];
    if (!dif) continue;
    const comportamento: Partial<TemaInterface> = {};
    for (const campo of CAMPOS_COMPORTAMENTO) {
      if (dif[campo] !== undefined) {
        (comportamento as Record<string, unknown>)[campo] = dif[campo];
      }
    }
    if (Object.keys(comportamento).length > 0) migrados[aparelho] = comportamento;
  }
  return migrados;
}

export function carregarTemas(): TemasPorDispositivo {
  try {
    const salvo = localStorage.getItem(CHAVE_TEMA);
    if (!salvo) return { desktop: TEMA_PADRAO };
    const bruto: unknown = JSON.parse(salvo);
    const temas = normalizarTemas(bruto);
    if (!temas) return { desktop: TEMA_PADRAO };
    const versao = bruto && typeof bruto === 'object'
      ? Number((bruto as Record<string, unknown>).matopibaLogTema) || 0
      : 0;
    if (versao >= VERSAO_TEMA_ATUAL) return temas;
    // Migração única pré-Sálvia: backup do tema antigo (reversível) e
    // grava já na versão nova para nunca repetir nem prender o usuário
    // na aparência antiga atrás de Ctrl+Shift+R / ?__v=.
    try {
      if (!localStorage.getItem(CHAVE_TEMA_BACKUP_PRE_SALVIA)) {
        localStorage.setItem(CHAVE_TEMA_BACKUP_PRE_SALVIA, salvo);
      }
    } catch { /* backup é best-effort; a migração segue */ }
    const migrados = migrarTemasPreSalvia(temas);
    salvarTemas(migrados);
    return migrados;
  } catch { /* armazenamento indisponível: padrão */ }
  return { desktop: TEMA_PADRAO };
}

/** Tema que vale num aparelho: base do Computador + diferenças dele. */
export function temaEfetivo(temas: TemasPorDispositivo, dispositivo: Dispositivo): TemaInterface {
  if (dispositivo === 'desktop') return temas.desktop;
  return { ...temas.desktop, ...(temas[dispositivo] ?? {}) };
}

export function carregarTema(dispositivo: Dispositivo = detectarDispositivo()): TemaInterface {
  return temaEfetivo(carregarTemas(), dispositivo);
}

export function salvarTemas(temas: TemasPorDispositivo) {
  try {
    localStorage.setItem(CHAVE_TEMA, JSON.stringify({ matopibaLogTema: VERSAO_TEMA_ATUAL, ...temas }));
  } catch { /* segue aplicado na sessão */ }
}

/** Diferenças de um tema em relação à base (só o que realmente muda). */
export function diferencasTema(tema: TemaInterface, base: TemaInterface): Partial<TemaInterface> | undefined {
  const dif: Partial<TemaInterface> = {};
  for (const chave of Object.keys(tema) as (keyof TemaInterface)[]) {
    if (tema[chave] !== base[chave]) (dif as Record<string, unknown>)[chave] = tema[chave];
  }
  return Object.keys(dif).length > 0 ? dif : undefined;
}

export function salvarTema(tema: TemaInterface, dispositivo: Dispositivo = 'desktop') {
  const temas = carregarTemas();
  if (dispositivo === 'desktop') temas.desktop = tema;
  else {
    const dif = diferencasTema(tema, temas.desktop);
    if (dif) temas[dispositivo] = dif;
    else delete temas[dispositivo];
  }
  salvarTemas(temas);
  return temas;
}

/** Sem aparelho: apaga tudo. Com aparelho: restaura só ele. */
export function apagarTemaSalvo(dispositivo?: Dispositivo) {
  try {
    if (!dispositivo) { localStorage.removeItem(CHAVE_TEMA); return; }
    const temas = carregarTemas();
    if (dispositivo === 'desktop') temas.desktop = TEMA_PADRAO;
    else delete temas[dispositivo];
    salvarTemas(temas);
  } catch { /* noop */ }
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
  // Glass precisa APARECER: além do blur, o fundo fica mais translúcido
  // conforme a intensidade e ganha um véu de brilho diagonal. Sem isso, sobre
  // um fundo de tela parecido, o efeito era invisível (relato de Jordão).
  const vidroAtivo = tema.sidebarVidro ? tema.sidebarVidroIntensidade : 0;
  const opacidadeSidebar = Math.round(Math.max(18, (100 - tema.sidebarTransparencia) - vidroAtivo * 0.45));
  s.setProperty('--tema-sidebar-fundo', mistura(tema.sidebarFundo, 'transparent', opacidadeSidebar));
  s.setProperty('--tema-sidebar-vidro-veu', vidroAtivo > 0
    ? `linear-gradient(160deg, rgba(255,255,255,${(vidroAtivo / 100 * 0.38).toFixed(3)}) 0%, rgba(255,255,255,0) 42%, rgba(255,255,255,${(vidroAtivo / 100 * 0.16).toFixed(3)}) 100%)`
    : 'none');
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
  s.setProperty('--tema-sidebar-titulo-texto', tema.sidebarTituloTexto);
  s.setProperty('--tema-sidebar-titulo-fundo', tema.sidebarTituloFundo);
  s.setProperty('--tema-sidebar-raio', `${tema.sidebarRaio}px`);
  s.setProperty('--tema-sidebar-fonte', FONTES_SIDEBAR.find((f) => f.id === tema.sidebarFonte)?.familia ?? 'inherit');
  s.setProperty('--tema-sidebar-fonte-tamanho', `${tema.sidebarFonteTamanho}px`);
  raiz.dataset.sidebarAltoRelevo = tema.sidebarAltoRelevo ? '1' : '0';
  raiz.dataset.sidebarTituloNegrito = tema.sidebarTituloNegrito ? '1' : '0';
  raiz.dataset.sidebarHoverSalto = tema.sidebarHoverSalto ? '1' : '0';
  // Glass: intensidade escala blur (0-28px), saturação e brilho da borda.
  const vidro = tema.sidebarVidro ? tema.sidebarVidroIntensidade : 0;
  s.setProperty('--tema-sidebar-vidro-blur', `${Math.round(vidro * 0.28)}px`);
  s.setProperty('--tema-sidebar-vidro-saturacao', String(1 + vidro / 200));
  s.setProperty('--tema-sidebar-vidro-brilho', String(vidro / 100));
  raiz.dataset.sidebarVidro = tema.sidebarVidro ? '1' : '0';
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
  // emerald-800 é texto/superfície escura (avisos, destaques): deriva do
  // botão, nunca do cabeçalho — com cabeçalho claro o texto sumia.
  s.setProperty('--color-emerald-800', mistura(tema.botao, '#000000', 72));
  // Glass é opção do operador, não o padrão: sem ele, as superfícies
  // .vidro-* são cartões sólidos na cor do tema (direção B).
  const vidroLigado = tema.sidebarVidro && tema.sidebarVidroIntensidade > 0;
  s.setProperty('--vidro', vidroLigado ? mistura(tema.card, 'transparent', 62) : tema.card);
  s.setProperty('--vidro-forte', vidroLigado ? mistura(tema.card, 'transparent', 88) : tema.card);
  s.setProperty('--vidro-borda', vidroLigado ? mistura(tema.borda, 'transparent', 80) : tema.cardBorda);
  // bg-white das telas existentes vira o branco do tema (quente na direção
  // B); em tema escuro mantém branco para texto sobre cor não sumir.
  s.setProperty('--color-white', luminancia(tema.card) > 0.5 ? tema.card : '#ffffff');
  // Tokens da direção B: filete mostarda só no item ativo/âncora, foco
  // âmbar escuro no geral e amarelo claro sobre a sidebar sálvia.
  s.setProperty('--tema-filete', '#e0a92e');
  s.setProperty('--tema-foco', '#9a6206');
  s.setProperty('--tema-foco-sidebar', '#ffd97a');
  s.setProperty('--tema-superficie-2', mistura(tema.fundo, tema.borda, 50));
  s.setProperty('--tema-hover-linha', mistura(tema.card, tema.fundo, 55));
  // Relevo tátil contido (interruptor Alto-relevo da Edição da Interface):
  // borda clara em cima, escura embaixo, sombra curta direcionada; item
  // ativo pressionado e campos levemente rebaixados. Desligado = plano.
  const relevo = tema.sidebarAltoRelevo;
  s.setProperty('--relevo-borda-topo', relevo ? 'rgba(255,255,255,0.95)' : tema.cardBorda);
  s.setProperty('--relevo-borda-base', relevo ? mistura(tema.borda, '#7a6435', 55) : tema.cardBorda);
  s.setProperty('--sombra-painel', relevo
    ? 'inset 0 1px 0 rgba(255,255,255,0.85), 0 2px 6px rgba(46,40,24,0.15), 0 1px 2px rgba(46,40,24,0.1)'
    : 'none');
  s.setProperty('--sombra-botao', relevo
    ? 'inset 0 1px 0 rgba(255,255,255,0.28), 0 2px 5px rgba(20,60,45,0.35)'
    : 'none');
  s.setProperty('--sombra-rebaixado', relevo
    ? 'inset 0 2px 4px rgba(46,40,24,0.16), inset 0 -1px 0 rgba(255,255,255,0.75)'
    : 'none');
  s.setProperty('--sombra-pressionado', relevo
    ? 'inset 0 2px 5px rgba(0,0,0,0.3), inset 0 -1px 0 rgba(255,255,255,0.18)'
    : 'none');
  s.setProperty('--sombra-sidebar', relevo
    ? 'inset -1px 0 0 rgba(0,0,0,0.18), 3px 0 10px rgba(46,40,24,0.16)'
    : 'none');
  s.setProperty('--linha-verde', mistura(tema.acento, 'transparent', 16));
  raiz.dataset.temaInterface = tema.nome;
  // Sidebar (comportamento dos submenus) reage ao vivo, inclusive no rascunho.
  try { window.dispatchEvent(new CustomEvent('matopibalog:tema-aplicado', { detail: tema })); } catch { /* noop */ }
}

export function iniciarTemaInterface() {
  if (typeof document === 'undefined') return;
  aplicarTema(carregarTema());
  // Cruzar a faixa de aparelho (girar/redimensionar) troca o tema efetivo.
  // Na página de edição o rascunho manda: ela marca data-editando-tema.
  let atual = detectarDispositivo();
  window.addEventListener('resize', () => {
    const proximo = detectarDispositivo();
    if (proximo === atual) return;
    atual = proximo;
    if (document.documentElement.dataset.editandoTema) return;
    aplicarTema(carregarTema(proximo));
  });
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

/** Exporta os três aparelhos juntos (v4). */
export function exportarTemas(temas: TemasPorDispositivo): string {
  return JSON.stringify({ matopibaLogTema: VERSAO_TEMA_ATUAL, ...temas }, null, 2);
}

export function importarTema(texto: string): TemaInterface | null {
  try { return normalizarTema(JSON.parse(texto)); } catch { return null; }
}

/** Importa v4 (três aparelhos) ou v1–v3 (tema único vira base Computador). */
export function importarTemas(texto: string): TemasPorDispositivo | null {
  try { return normalizarTemas(JSON.parse(texto)); } catch { return null; }
}
