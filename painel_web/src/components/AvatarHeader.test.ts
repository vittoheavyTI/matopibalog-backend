import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

describe('Avatar do cabeçalho', () => {
  const layout = readFileSync(resolve(process.cwd(), 'src/components/Layout.tsx'), 'utf8');
  const css = readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8');

  it('sem campo retangular de hover: fundo transparente, relevo só no avatar', () => {
    expect(layout).toContain('avatar-header-botao');
    expect(layout).not.toContain('hover:bg-gray-50 p-2 rounded-lg');
    expect(css).toContain('background: transparent;');
    expect(css).toContain('inset 0 1px 0');
    expect(css).toContain('translateY(-1px) scale(1.04)');
    expect(css).toContain('var(--tema-acento');
  });

  it('cabeçalho harmoniza com a sidebar flutuante (margem, raio, borda)', () => {
    expect(layout).toContain('cabecalho-superior-matopiba');
    expect(layout).not.toContain('border-b border-gray-200 flex items-center justify-between');
    expect(css).toContain('.cabecalho-superior-matopiba');
    expect(css).toContain('margin: 10px 10px 0 0;');
    expect(css).toContain('border-radius: var(--tema-card-raio, 8px);'); // direção B: raio contido
  });

  it('menu do usuário acessível e responsivo', () => {
    expect(layout).toContain('aria-haspopup="menu"');
    expect(layout).toContain('aria-expanded={isDropdownOpen}');
    expect(layout).toContain('role="menu"');
    expect(layout).toContain('max-w-[calc(100vw-24px)]');
    expect(layout).toContain("event.key === 'Escape'");
  });
});
