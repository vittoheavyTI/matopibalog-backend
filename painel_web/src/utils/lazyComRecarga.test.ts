import { describe, expect, it } from 'vitest';
import { isChunkLoadError, shouldReloadForChunk } from './lazyComRecarga';

// Regressão 2026-12-12: Estrutura Operacional e Mesa de Frete em branco após
// deploy — aba antiga pedindo chunk apagado do GitHub Pages.
describe('lazyComRecarga — chunk apagado após deploy', () => {
  it('reconhece as mensagens de chunk dos navegadores', () => {
    expect(isChunkLoadError(new Error('Failed to fetch dynamically imported module: https://matopibalog.com.br/assets/Operacional-abc.js'))).toBe(true);
    expect(isChunkLoadError(new Error('error loading dynamically imported module'))).toBe(true);
    expect(isChunkLoadError(new Error('Importing a module script failed.'))).toBe(true);
    const chunk = new Error('Loading chunk 42 failed.');
    chunk.name = 'ChunkLoadError';
    expect(isChunkLoadError(chunk)).toBe(true);
  });

  it('não confunde erro comum de página/API com chunk', () => {
    expect(isChunkLoadError(new Error('Request failed with status code 500'))).toBe(false);
    expect(isChunkLoadError(new TypeError('unidades.map is not a function'))).toBe(false);
    expect(isChunkLoadError(null)).toBe(false);
    expect(isChunkLoadError('Failed to fetch dynamically imported module')).toBe(false);
  });

  it('recarrega uma única vez por build (sem loop)', () => {
    const erro = new Error('Failed to fetch dynamically imported module');
    expect(shouldReloadForChunk(erro, false)).toBe(true);
    expect(shouldReloadForChunk(erro, true)).toBe(false);
    expect(shouldReloadForChunk(new Error('outro erro'), false)).toBe(false);
  });
});
