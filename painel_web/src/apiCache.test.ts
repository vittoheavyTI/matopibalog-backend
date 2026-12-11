import { describe, it, expect } from 'vitest';
import { chaveCacheGet, podeCachearGet, GET_CACHE_TTL_MS } from './api';

describe('cache de GET (latência)', () => {
  it('chave distingue url e params', () => {
    expect(chaveCacheGet('/fretes', { a: 1 })).not.toBe(chaveCacheGet('/fretes', { a: 2 }));
    expect(chaveCacheGet('/fretes')).toBe(chaveCacheGet('/fretes', {}));
  });
  it('nunca cacheia auth', () => {
    expect(podeCachearGet('/auth/me')).toBe(false);
    expect(podeCachearGet('/fleet/overview')).toBe(true);
  });
  it('TTL curto', () => { expect(GET_CACHE_TTL_MS).toBeLessThanOrEqual(30000); });
});
