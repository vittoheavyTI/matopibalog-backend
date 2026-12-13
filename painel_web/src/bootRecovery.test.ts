import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Regressão 2026-12-13 (Reforma Tributária presa no splash após o PR #582):
// HTML antigo em cache apontava para bundle apagado, o React nunca montava
// e nenhuma trava existente (versionCheck/lazyComRecarga) rodava, porque
// ambas vivem dentro do bundle que não carregou.
const aqui = dirname(fileURLToPath(import.meta.url));
const ler = (...partes: string[]) => readFileSync(join(aqui, ...partes), 'utf8');

describe('boot recovery — splash estático nunca infinito', () => {
  it('index.html carrega o watchdog externo (CSP script-src self)', () => {
    const html = ler('..', 'index.html');
    expect(html).toContain('<script src="/boot-recovery.js"></script>');
  });

  it('watchdog detecta bundle apagado e splash travado, com teto de tentativas', () => {
    const js = ler('..', 'public', 'boot-recovery.js');
    expect(js).toContain('matopibaBoot');
    expect(js).toContain('.splash-inicial');
    expect(js).toContain('MAX_TENTATIVAS = 2');
    expect(js).toContain('sessionStorage.redirect');
    expect(js).toContain('/?__v=');
    expect(js).toContain('Tentar novamente');
  });

  it('main.tsx marca o boot para o watchdog não disparar à toa', () => {
    expect(ler('main.tsx')).toContain('dataset.matopibaBoot');
  });

  it('recargas pós-deploy furam o cache, nunca reload simples', () => {
    expect(ler('utils', 'versionCheck.ts')).toContain('recarregarComCacheBust(remoteSha');
    expect(ler('utils', 'lazyComRecarga.ts')).toContain('recarregarComCacheBust(`chunk-');
    expect(ler('utils', 'lazyComRecarga.ts')).not.toContain('window.location.reload()');
  });
});
