import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

// Ícone da aba = logomarca oficial (símbolo ML verde). Regressão: o site
// exibia o ícone roxo padrão do Vite (#863bff) na aba do navegador.
const raiz = path.resolve(__dirname, '..');
const indexHtml = fs.readFileSync(path.join(raiz, 'index.html'), 'utf8');
const faviconSvg = fs.readFileSync(
  path.join(raiz, 'public/favicon.svg'),
  'utf8',
);
const manifest = JSON.parse(
  fs.readFileSync(path.join(raiz, 'public/manifest.webmanifest'), 'utf8'),
);
const viteConfig = fs.readFileSync(path.join(raiz, 'vite.config.ts'), 'utf8');
const gerador = fs.readFileSync(
  path.join(raiz, 'iconesLogomarca.mjs'),
  'utf8',
);

describe('favicon com a logomarca', () => {
  it('não resta o ícone roxo do Vite', () => {
    expect(faviconSvg).not.toContain('863bff');
    expect(indexHtml).not.toContain('863bff');
    expect(faviconSvg).toContain('Matopiba Log');
    expect(faviconSvg).toContain('data:image/png;base64,');
  });

  it('index referencia todos os tamanhos com quebra de cache', () => {
    for (const href of [
      '/favicon.svg?v=ml1',
      '/favicon-32x32.png?v=ml1',
      '/favicon-16x16.png?v=ml1',
      '/favicon.ico?v=ml1',
      '/apple-touch-icon.png?v=ml1',
      '/manifest.webmanifest?v=ml1',
    ])
      expect(indexHtml).toContain(href);
  });

  it('manifest usa os ícones gerados da logomarca', () => {
    expect(manifest.name).toBe('Matopiba Log');
    expect(manifest.icons.map((i: { sizes: string }) => i.sizes)).toEqual([
      '192x192',
      '512x512',
      '512x512',
    ]);
    expect(manifest.icons[2].purpose).toBe('maskable');
  });

  it('build gera os PNG/ICO a partir da logomarca oficial do app', () => {
    expect(viteConfig).toContain('pluginIconesLogomarca');
    expect(gerador).toContain('app_android/assets/Logo_icon.png');
    for (const nome of [
      'favicon-16x16.png',
      'favicon-32x32.png',
      'favicon-48x48.png',
      'apple-touch-icon.png',
      'icon-192.png',
      'icon-512.png',
      'icon-maskable-512.png',
      'favicon.ico',
    ])
      expect(gerador).toContain(nome);
  });
});
