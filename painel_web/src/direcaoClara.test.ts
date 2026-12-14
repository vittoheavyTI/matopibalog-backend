import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

// Direção B aprovada por Jordão (2026-12-14): sidebar sálvia, fundo areia,
// cartões branco quente com relevo tátil, Glass só opcional. Trava regressão
// para o vidro/gradiente genérico da direção anterior.
const css = fs.readFileSync(path.resolve(__dirname, 'index.css'), 'utf8');
const sidebar = fs.readFileSync(path.resolve(__dirname, 'components/Sidebar.tsx'), 'utf8');
const resumo = fs.readFileSync(path.resolve(__dirname, 'components/ResumoCard.tsx'), 'utf8');

describe('direção B — sálvia e areia', () => {
  it('tokens da paleta B e do relevo existem', () => {
    expect(css).toContain('--tema-fundo: #e9e1cf');
    expect(css).toContain('--tema-sidebar-fundo: #4e6253');
    expect(css).toContain('--tema-card: #fffcf4');
    expect(css).toContain('--tema-filete: #e0a92e');
    expect(css).toContain('--sombra-painel:');
    expect(css).toContain('--sombra-pressionado:');
    expect(css).toContain('--sombra-rebaixado:');
    expect(css).toContain('.vidro-matopiba');
    expect(css).toContain('.resumo-ancora-matopiba');
  });
  it('sem gradiente decorativo nem vidro por padrão', () => {
    expect(css).not.toContain('radial-gradient');
    expect(css).toContain("[data-sidebar-vidro='1'] .vidro-matopiba");
    expect(resumo).not.toContain('bg-gradient-to-r');
    expect(resumo).not.toContain('blur-2xl');
    expect(sidebar).toContain('sidebar-matopiba');
    expect(sidebar).toContain('var(--sombra-sidebar)');
  });
});
