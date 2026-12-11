import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

// Direção clara aprovada por Jordão (2ª prévia): vidro leve, sem bloco
// escuro sólido, verde só como acento. Trava regressão para o sólido.
const css = fs.readFileSync(path.resolve(__dirname, 'index.css'), 'utf8');
const sidebar = fs.readFileSync(path.resolve(__dirname, 'components/Sidebar.tsx'), 'utf8');
const resumo = fs.readFileSync(path.resolve(__dirname, 'components/ResumoCard.tsx'), 'utf8');

describe('direção clara', () => {
  it('tokens de vidro e utilitários existem', () => {
    expect(css).toContain('--vidro: rgb(255 255 255 / 0.58)');
    expect(css).toContain('--vidro-forte: rgb(255 255 255 / 0.86)');
    expect(css).toContain('.vidro-matopiba');
    expect(css).toContain('.vidro-forte-matopiba');
  });
  it('sidebar e card âncora não voltam ao bloco escuro sólido', () => {
    expect(sidebar).not.toContain('rgba(16,59,52,0.96)');
    expect(resumo).not.toContain('from-[#103b34]');
    expect(resumo).toContain('vidro-forte-matopiba');
  });
});
