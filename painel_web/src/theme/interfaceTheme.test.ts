import { beforeEach, describe, expect, it } from 'vitest';
import {
  TEMAS_PRONTOS, TEMA_PADRAO, aplicarTema, avisosContraste, carregarTema,
  exportarTema, hexParaHsl, hexParaRgb, hslParaHex, importarTema, misturarCores,
  misturarCoresHsl, normalizarTema, razaoContraste, rgbParaHex, salvarTema,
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
    expect(migrado?.sidebarTransparencia).toBe(TEMA_PADRAO.sidebarTransparencia);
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
});
