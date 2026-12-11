// Tema personalizável da interface (macrofrente 2026-12-11).
// Tokens globais: a escolha do operador vale para a plataforma inteira
// (fundo, menus/sidebar, cards, texto, acento e botões), não só para a
// página de edição. Persistência local por navegador; exportar/importar
// JSON leva o tema para outro aparelho sem tocar no backend.

export interface TemaInterface {
  nome: string;
  fundo: string;
  menu: string;
  card: string;
  texto: string;
  textoSuave: string;
  acento: string;
  botao: string;
  borda: string;
}

export type CampoTema = Exclude<keyof TemaInterface, 'nome'>;

export const CAMPOS_TEMA: { campo: CampoTema; rotulo: string; ajuda: string }[] = [
  { campo: 'fundo', rotulo: 'Fundo da tela', ajuda: 'Área atrás dos cards' },
  { campo: 'menu', rotulo: 'Menus e sidebar', ajuda: 'Barra lateral e cabeçalho' },
  { campo: 'card', rotulo: 'Cards e superfícies', ajuda: 'Painéis, tabelas e modais' },
  { campo: 'texto', rotulo: 'Texto principal', ajuda: 'Títulos e conteúdo' },
  { campo: 'textoSuave', rotulo: 'Texto secundário', ajuda: 'Legendas e ajudas' },
  { campo: 'acento', rotulo: 'Acento', ajuda: 'Item ativo, foco e destaques' },
  { campo: 'botao', rotulo: 'Botões principais', ajuda: 'Ações primárias' },
  { campo: 'borda', rotulo: 'Bordas', ajuda: 'Divisórias e contornos' },
];

export const TEMA_PADRAO: TemaInterface = {
  nome: 'Clara Matopiba',
  fundo: '#f6f4ef',
  menu: '#eef5ee',
  card: '#ffffff',
  texto: '#1c2b22',
  textoSuave: '#57503f',
  acento: '#1f6630',
  botao: '#185428',
  borda: '#ddd6c6',
};

export const TEMAS_PRONTOS: TemaInterface[] = [
  TEMA_PADRAO,
  { nome: 'Petróleo noturno', fundo: '#0a2e29', menu: '#103b34', card: '#123f37', texto: '#eef6f1', textoSuave: '#b7cec2', acento: '#84bf88', botao: '#2e7d3a', borda: '#1f5a4b' },
  { nome: 'Cerrado seco', fundo: '#f3ead9', menu: '#e9dcc0', card: '#fffaf0', texto: '#33291a', textoSuave: '#6b5b40', acento: '#9a6a1f', botao: '#7c5410', borda: '#d8c49a' },
  { nome: 'Azul noite', fundo: '#0f172a', menu: '#16213c', card: '#1b2947', texto: '#e8eefc', textoSuave: '#a9b8d8', acento: '#7db4ff', botao: '#2563eb', borda: '#2c3d63' },
  { nome: 'Grafite moderno', fundo: '#17181c', menu: '#202127', card: '#26272f', texto: '#f2f2f5', textoSuave: '#b8b9c4', acento: '#a3e635', botao: '#4d7c0f', borda: '#3a3b45' },
  { nome: 'Branco gelo', fundo: '#eef2f5', menu: '#e2eaf0', card: '#ffffff', texto: '#16222c', textoSuave: '#4d6070', acento: '#0e7490', botao: '#155e75', borda: '#c3d2dd' },
  { nome: 'Terra e estrada', fundo: '#f7efe6', menu: '#efe0d2', card: '#fffdf9', texto: '#38251a', textoSuave: '#74584a', acento: '#b45309', botao: '#92400e', borda: '#e0cbb6' },
  { nome: 'Verde vivo', fundo: '#eef7ea', menu: '#dff0d6', card: '#ffffff', texto: '#17301a', textoSuave: '#48614c', acento: '#16a34a', botao: '#15803d', borda: '#bcd8b2' },
  { nome: 'Roxo contido', fundo: '#f4f1fa', menu: '#e9e2f5', card: '#ffffff', texto: '#2a2140', textoSuave: '#5d5478', acento: '#7c3aed', botao: '#6d28d9', borda: '#d4c8ec' },
];

export const CHAVE_TEMA = 'matopibalog_tema_interface';

const HEX = /^#[0-9a-fA-F]{6}$/;
export const corValida = (v: unknown): v is string => typeof v === 'string' && HEX.test(v);

export function normalizarTema(bruto: unknown): TemaInterface | null {
  if (!bruto || typeof bruto !== 'object') return null;
  const o = bruto as Record<string, unknown>;
  const tema = { ...TEMA_PADRAO, nome: typeof o.nome === 'string' && o.nome.trim() ? o.nome.trim().slice(0, 60) : 'Tema personalizado' };
  for (const { campo } of CAMPOS_TEMA) {
    if (!corValida(o[campo])) return null;
    tema[campo] = (o[campo] as string).toLowerCase();
  }
  return tema;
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
  s.setProperty('--tema-texto-suave', tema.textoSuave);
  s.setProperty('--tema-acento', tema.acento);
  s.setProperty('--tema-botao', tema.botao);
  s.setProperty('--tema-borda', tema.borda);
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
  s.setProperty('--color-gray-900', tema.texto);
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
    ['Texto nos cards', tema.texto, tema.card],
    ['Texto no menu', tema.texto, tema.menu],
    ['Texto secundário nos cards', tema.textoSuave, tema.card],
    ['Branco nos botões', '#ffffff', tema.botao],
    ['Acento nos cards', tema.acento, tema.card],
  ];
  return pares.map(([par, frente, tras]) => {
    const razao = razaoContraste(frente, tras);
    return { par, razao, ok: razao >= 4.5 };
  });
}

/** Mistura duas cores hex (pct = peso da primeira, 0–100). */
export function misturarCores(a: string, b: string, pct: number): string {
  if (!corValida(a) || !corValida(b)) return a;
  const peso = Math.min(100, Math.max(0, pct)) / 100;
  const canal = (i: number) => Math.round(
    parseInt(a.slice(i, i + 2), 16) * peso + parseInt(b.slice(i, i + 2), 16) * (1 - peso),
  ).toString(16).padStart(2, '0');
  return `#${canal(1)}${canal(3)}${canal(5)}`;
}

export function exportarTema(tema: TemaInterface): string {
  return JSON.stringify({ matopibaLogTema: 1, ...tema }, null, 2);
}

export function importarTema(texto: string): TemaInterface | null {
  try { return normalizarTema(JSON.parse(texto)); } catch { return null; }
}
