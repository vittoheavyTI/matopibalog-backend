import { beforeEach, describe, expect, it } from 'vitest';
import {
  TEMAS_PRONTOS, TEMA_PADRAO, aplicarTema, avisosContraste, carregarTema,
  exportarTema, importarTema, misturarCores, razaoContraste, salvarTema,
} from './interfaceTheme';

describe('tema personalizável da interface', () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute('style');
  });

  it('temas prontos são válidos e o padrão passa no contraste AA principal', () => {
    expect(TEMAS_PRONTOS.length).toBeGreaterThanOrEqual(8);
    const principais = avisosContraste(TEMA_PADRAO).filter((a) =>
      ['Texto no fundo', 'Texto nos cards', 'Texto no menu', 'Branco nos botões'].includes(a.par));
    expect(principais.every((a) => a.ok)).toBe(true);
  });

  it('aplica tokens globais no documento', () => {
    aplicarTema(TEMAS_PRONTOS[1]);
    const s = document.documentElement.style;
    expect(s.getPropertyValue('--tema-fundo')).toBe(TEMAS_PRONTOS[1].fundo);
    expect(s.getPropertyValue('--tema-menu')).toBe(TEMAS_PRONTOS[1].menu);
    expect(s.getPropertyValue('--color-gray-50')).toBe(TEMAS_PRONTOS[1].fundo);
    expect(s.getPropertyValue('--color-green-700')).toBe(TEMAS_PRONTOS[1].botao);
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
