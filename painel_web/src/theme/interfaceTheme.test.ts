import { beforeEach, describe, expect, it } from 'vitest';
import {
  TEMAS_PRONTOS, TEMA_PADRAO, aplicarTema, avisosContraste, carregarTema,
  exportarTema, hexParaHsl, hexParaRgb, hslParaHex, importarTema, misturarCores,
  misturarCoresHsl, normalizarTema, razaoContraste, rgbParaHex, salvarTema,
  apagarTemaSalvo, carregarTemas, detectarDispositivo, exportarTemas, importarTemas,
  temaEfetivo, CHAVE_TEMA, CHAVE_TEMA_BACKUP_PRE_SALVIA,
} from './interfaceTheme';

describe('tema personalizável da interface', () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute('style');
  });

  it('temas prontos são válidos e o padrão passa no contraste AA principal', () => {
    expect(TEMAS_PRONTOS.length).toBeGreaterThanOrEqual(8);
    const principais = avisosContraste(TEMA_PADRAO).filter((a) =>
      ['Texto no fundo', 'Texto nos cards', 'Texto na sidebar', 'Texto nos botões'].includes(a.par));
    expect(principais.every((a) => a.ok)).toBe(true);
  });

  it('aplica tokens globais no documento', () => {
    aplicarTema(TEMAS_PRONTOS[1]);
    const s = document.documentElement.style;
    expect(s.getPropertyValue('--tema-fundo')).toBe(TEMAS_PRONTOS[1].fundo);
    expect(s.getPropertyValue('--tema-menu')).toBe(TEMAS_PRONTOS[1].menu);
    expect(s.getPropertyValue('--color-gray-50')).toBe(TEMAS_PRONTOS[1].fundo);
    expect(s.getPropertyValue('--color-green-700')).toBe(TEMAS_PRONTOS[1].botao);
    // Sidebar: cor uniforme (sem gradiente) com opacidade única da transparência.
    expect(s.getPropertyValue('--tema-sidebar-fundo')).toContain('color-mix');
    expect(s.getPropertyValue('--tema-sidebar-fundo')).toContain(TEMAS_PRONTOS[1].sidebarFundo);
    expect(s.getPropertyValue('--tema-sidebar-fundo')).not.toContain('linear-gradient');
    expect(s.getPropertyValue('--tema-sidebar-largura')).toBe(`${TEMAS_PRONTOS[1].sidebarLargura}px`);
  });

  it('migra tema v1 sem campos de sidebar derivando das cores antigas', () => {
    const v1 = {
      nome: 'Antigo', fundo: '#111111', menu: '#222222', card: '#333333',
      texto: '#eeeeee', textoSuave: '#bbbbbb', acento: '#00aa00', botao: '#008800', borda: '#444444',
    };
    const migrado = normalizarTema(v1);
    expect(migrado?.sidebarFundo).toBe('#222222');
    expect(migrado?.sidebarTexto).toBe('#eeeeee');
    expect(migrado?.sidebarTransparencia).toBe(22); // derivado na migração v1, não o padrão B (0)
    expect(migrado?.botaoTexto).toBe('#ffffff');
  });

  it('converte HEX/RGB/HSL com precisão e mistura em HSL', () => {
    expect(hexParaRgb('#185428')).toEqual({ r: 24, g: 84, b: 40 });
    expect(rgbParaHex({ r: 24, g: 84, b: 40 })).toBe('#185428');
    expect(hslParaHex(hexParaHsl('#185428'))).toBe('#185428');
    expect(misturarCores('#000000', '#ffffff', 33.3)).toBe('#aaaaaa');
    // HSL pelo caminho curto: vermelho + azul não passa pelo verde.
    const roxo = misturarCoresHsl('#ff0000', '#0000ff', 50);
    expect(hexParaRgb(roxo).g).toBeLessThan(40);
  });

  it('salva, carrega, exporta e importa (JSON inválido é recusado)', () => {
    salvarTema(TEMAS_PRONTOS[2]);
    expect(carregarTema().nome).toBe(TEMAS_PRONTOS[2].nome);
    expect(importarTema(exportarTema(TEMAS_PRONTOS[3]))?.nome).toBe(TEMAS_PRONTOS[3].nome);
    expect(importarTema('{"fundo":"vermelho"}')).toBeNull();
    expect(importarTema('não é json')).toBeNull();
  });

  it('mistura cores e mede contraste', () => {
    expect(misturarCores('#000000', '#ffffff', 50)).toBe('#808080');
    expect(misturarCores('#185428', '#ffffff', 100)).toBe('#185428');
    expect(razaoContraste('#000000', '#ffffff')).toBeCloseTo(21, 0);
    expect(razaoContraste('#ffffff', '#ffffff')).toBe(1);
  });

  it('detecta o aparelho pela largura', () => {
    expect(detectarDispositivo(390)).toBe('celular');
    expect(detectarDispositivo(767)).toBe('celular');
    expect(detectarDispositivo(834)).toBe('tablet');
    expect(detectarDispositivo(1199)).toBe('tablet');
    expect(detectarDispositivo(1280)).toBe('desktop');
  });

  it('tablet/celular guardam só diferenças e herdam o resto do Computador', () => {
    salvarTema({ ...TEMA_PADRAO, fundo: '#101010' }, 'desktop');
    salvarTema({ ...TEMA_PADRAO, fundo: '#101010', botao: '#ff0000', sidebarLargura: 260 }, 'celular');
    const temas = carregarTemas();
    // Só as diferenças ficam gravadas no celular.
    expect(temas.celular).toEqual({ botao: '#ff0000', sidebarLargura: 260 });
    expect(temas.tablet).toBeUndefined();
    // Efetivo: diferença própria + herança da base.
    expect(carregarTema('celular').botao).toBe('#ff0000');
    expect(carregarTema('celular').fundo).toBe('#101010');
    expect(carregarTema('tablet').fundo).toBe('#101010');
    // Mudar a base depois reflete no que o celular herda, sem apagar a diferença.
    salvarTema({ ...TEMA_PADRAO, fundo: '#202020' }, 'desktop');
    expect(carregarTema('celular').fundo).toBe('#202020');
    expect(carregarTema('celular').botao).toBe('#ff0000');
    // Voltar ao valor da base apaga a diferença.
    salvarTema({ ...carregarTema('celular'), botao: TEMA_PADRAO.botao, sidebarLargura: TEMA_PADRAO.sidebarLargura }, 'celular');
    expect(carregarTemas().celular).toBeUndefined();
  });

  it('restaurar é por aparelho e tema da versão atual vira base do Computador', () => {
    localStorage.setItem(CHAVE_TEMA, JSON.stringify({ matopibaLogTema: 5, desktop: TEMAS_PRONTOS[2] }));
    expect(carregarTema('desktop').nome).toBe(TEMAS_PRONTOS[2].nome);
    expect(carregarTema('celular').nome).toBe(TEMAS_PRONTOS[2].nome);
    salvarTema({ ...TEMAS_PRONTOS[2], botao: '#ff0000' }, 'tablet');
    apagarTemaSalvo('tablet'); // volta a herdar
    expect(carregarTemas().tablet).toBeUndefined();
    expect(carregarTema('desktop').nome).toBe(TEMAS_PRONTOS[2].nome);
    apagarTemaSalvo('desktop'); // base ao padrão, diferenças ficam
    expect(carregarTema('desktop').nome).toBe(TEMA_PADRAO.nome);
  });

  it('exporta/importa os três aparelhos e aceita arquivo antigo', () => {
    salvarTema({ ...TEMA_PADRAO, botao: '#ff0000' }, 'celular');
    const temas = importarTemas(exportarTemas(carregarTemas()));
    expect(temas && temaEfetivo(temas, 'celular').botao).toBe('#ff0000');
    expect(importarTemas(exportarTema(TEMAS_PRONTOS[1]))?.desktop.nome).toBe(TEMAS_PRONTOS[1].nome);
  });

  it('tema salvo pré-Sálvia (v4) migra uma vez para a direção B com backup', () => {
    // Shell antigo simulado: navegador normal com tema salvo antigo,
    // Glass ligado e largura própria (incidente 2026-12-14).
    const antigo = {
      matopibaLogTema: 4,
      desktop: { ...TEMAS_PRONTOS[2], sidebarVidro: true, sidebarLargura: 260, sidebarSubmenus: 'expansivel' },
      celular: { fundo: '#101010', sidebarLargura: 210 },
    };
    localStorage.setItem(CHAVE_TEMA, JSON.stringify(antigo));
    const temas = carregarTemas();
    expect(temas.desktop.nome).toBe(TEMA_PADRAO.nome);
    expect(temas.desktop.sidebarFundo).toBe('#4e6253');
    expect(temas.desktop.fundo).toBe('#e9e1cf');
    expect(temas.desktop.sidebarVidro).toBe(false);
    // Comportamento preservado; cor de aparelho menor não mascara mais.
    expect(temas.desktop.sidebarLargura).toBe(260);
    expect(temas.desktop.sidebarSubmenus).toBe('expansivel');
    expect(temas.celular).toEqual({ sidebarLargura: 210 });
    // Backup reversível e migração gravada na versão nova (não repete).
    expect(JSON.parse(localStorage.getItem(CHAVE_TEMA_BACKUP_PRE_SALVIA)!).desktop.nome)
      .toBe(TEMAS_PRONTOS[2].nome);
    expect(JSON.parse(localStorage.getItem(CHAVE_TEMA)!).matopibaLogTema).toBe(5);
    expect(carregarTemas().desktop.sidebarFundo).toBe('#4e6253');
    // Personalização posterior à migração é respeitada.
    salvarTema({ ...TEMA_PADRAO, fundo: '#101010' }, 'desktop');
    expect(carregarTema('desktop').fundo).toBe('#101010');
  });

  it('sidebar: submenus, alto-relevo, salto, raio, fonte e Glass normalizam e aplicam', () => {
    const tema = normalizarTema({
      ...TEMA_PADRAO,
      sidebarSubmenus: 'expansivel', sidebarSubmenuModo: 'multiplo',
      sidebarAltoRelevo: true, sidebarHoverSalto: true, sidebarRaio: 8,
      sidebarFonte: 'classica', sidebarFonteTamanho: 16,
      sidebarVidro: true, sidebarVidroIntensidade: 80,
      sidebarTituloTexto: '#123456', sidebarTituloFundo: '#abcdef',
    })!;
    expect(tema.sidebarSubmenus).toBe('expansivel');
    expect(tema.sidebarSubmenuModo).toBe('multiplo');
    aplicarTema(tema);
    const raiz = document.documentElement;
    expect(raiz.dataset.sidebarAltoRelevo).toBe('1');
    expect(raiz.dataset.sidebarHoverSalto).toBe('1');
    expect(raiz.dataset.sidebarVidro).toBe('1');
    expect(raiz.style.getPropertyValue('--tema-sidebar-raio')).toBe('8px');
    expect(raiz.style.getPropertyValue('--tema-sidebar-fonte')).toContain('Georgia');
    expect(raiz.style.getPropertyValue('--tema-sidebar-vidro-blur')).toBe('22px');
    // Glass aparece: véu de brilho + fundo mais translúcido que sem Glass.
    expect(raiz.style.getPropertyValue('--tema-sidebar-vidro-veu')).toContain('linear-gradient');
    const fundoComGlass = raiz.style.getPropertyValue('--tema-sidebar-fundo');
    aplicarTema({ ...tema, sidebarVidro: false });
    expect(raiz.style.getPropertyValue('--tema-sidebar-vidro-veu')).toBe('none');
    expect(raiz.style.getPropertyValue('--tema-sidebar-fundo')).not.toBe(fundoComGlass);
    // Valores inválidos caem no padrão, sem quebrar tema salvo antigo.
    const antigo = normalizarTema({ ...TEMA_PADRAO, sidebarSubmenus: 'x', sidebarFonte: 'y' })!;
    expect(antigo.sidebarSubmenus).toBe('sempre');
    expect(antigo.sidebarFonte).toBe('sistema');
  });

  it('padrão é a direção B: sálvia/areia, relevo ligado, Glass desligado, AA', () => {
    expect(TEMA_PADRAO.fundo).toBe('#e9e1cf');
    expect(TEMA_PADRAO.card).toBe('#fffcf4');
    expect(TEMA_PADRAO.sidebarFundo).toBe('#4e6253');
    expect(TEMA_PADRAO.sidebarAtivo).toBe('#17453a');
    expect(TEMA_PADRAO.sidebarHover).toBe('#435647');
    expect(TEMA_PADRAO.campoFundo).toBe('#f2ead8');
    expect(TEMA_PADRAO.sidebarAltoRelevo).toBe(true);
    expect(TEMA_PADRAO.sidebarVidro).toBe(false);
    expect(TEMA_PADRAO.cardRaio).toBe(8);
    expect(TEMA_PADRAO.campoRaio).toBe(6);
    expect(avisosContraste(TEMA_PADRAO).every((a) => a.ok)).toBe(true);
    aplicarTema(TEMA_PADRAO);
    const st = document.documentElement.style;
    // Sem Glass: superfície sólida na cor do cartão, sem véu/blur.
    expect(st.getPropertyValue('--vidro')).toBe('#fffcf4');
    expect(st.getPropertyValue('--tema-sidebar-vidro-veu')).toBe('none');
    expect(st.getPropertyValue('--color-white')).toBe('#fffcf4');
    // Relevo tátil e filete/foco da prévia B.
    expect(st.getPropertyValue('--sombra-painel')).toContain('inset 0 1px 0');
    expect(st.getPropertyValue('--sombra-pressionado')).toContain('inset 0 2px 5px');
    expect(st.getPropertyValue('--sombra-rebaixado')).toContain('inset 0 2px 4px');
    expect(st.getPropertyValue('--tema-filete')).toBe('#e0a92e');
    expect(st.getPropertyValue('--tema-foco-sidebar')).toBe('#ffd97a');
    // Desligar o alto-relevo volta ao plano (configurabilidade preservada).
    aplicarTema({ ...TEMA_PADRAO, sidebarAltoRelevo: false });
    expect(st.getPropertyValue('--sombra-painel')).toBe('none');
    // Tema personalizado salvo não é sobrescrito pelo novo padrão.
    salvarTema({ ...TEMA_PADRAO, fundo: '#101010', sidebarFundo: '#202020' }, 'desktop');
    expect(carregarTema('desktop').fundo).toBe('#101010');
    expect(carregarTema('desktop').sidebarFundo).toBe('#202020');
  });

  it('títulos de seção em negrito: padrão ligado, seletor persiste por aparelho', () => {
    // Padrão direção B já diferencia título de item (item é font-medium).
    expect(TEMA_PADRAO.sidebarTituloNegrito).toBe(true);
    expect(TEMAS_PRONTOS.every((t) => t.sidebarTituloNegrito)).toBe(true);
    // Tema salvo antigo, sem o campo, nasce ligado; desligado é respeitado.
    const { sidebarTituloNegrito: _omitido, ...antigo } = TEMA_PADRAO;
    expect(normalizarTema(antigo)!.sidebarTituloNegrito).toBe(true);
    expect(normalizarTema({ ...TEMA_PADRAO, sidebarTituloNegrito: false })!.sidebarTituloNegrito).toBe(false);
    // Aplica no documento (CSS [data-sidebar-titulo-negrito='1']).
    aplicarTema(TEMA_PADRAO);
    expect(document.documentElement.dataset.sidebarTituloNegrito).toBe('1');
    aplicarTema({ ...TEMA_PADRAO, sidebarTituloNegrito: false });
    expect(document.documentElement.dataset.sidebarTituloNegrito).toBe('0');
    // Por aparelho: celular desliga sem mexer na base do Computador.
    salvarTema({ ...carregarTema('celular'), sidebarTituloNegrito: false }, 'celular');
    expect(carregarTema('celular').sidebarTituloNegrito).toBe(false);
    expect(carregarTema('desktop').sidebarTituloNegrito).toBe(true);
  });

  it('botão de função padrão é o verde da seleção da sidebar (fonte única)', () => {
    expect(TEMA_PADRAO.botao).toBe(TEMA_PADRAO.sidebarAtivo);
    expect(TEMA_PADRAO.botao).toBe('#17453a');
    aplicarTema(TEMA_PADRAO);
    const st = document.documentElement.style;
    expect(st.getPropertyValue('--tema-botao')).toBe('#17453a');
    expect(st.getPropertyValue('--color-green-700')).toBe('#17453a');
    expect(avisosContraste(TEMA_PADRAO).every((a) => a.ok)).toBe(true);
  });

  it('fundo dos títulos de grupo: sem cor é o padrão e sobrevive salvar/carregar', () => {
    expect(TEMA_PADRAO.sidebarTituloFundo).toBe('transparent');
    const tema = normalizarTema({ ...TEMA_PADRAO, sidebarTituloFundo: 'transparent' })!;
    expect(tema.sidebarTituloFundo).toBe('transparent');
    salvarTema(tema, 'desktop');
    expect(carregarTema('desktop').sidebarTituloFundo).toBe('transparent');
    aplicarTema(tema);
    expect(document.documentElement.style.getPropertyValue('--tema-sidebar-titulo-fundo')).toBe('transparent');
    // Com cor continua aceito.
    expect(normalizarTema({ ...TEMA_PADRAO, sidebarTituloFundo: '#abcdef' })!.sidebarTituloFundo).toBe('#abcdef');
  });
});
