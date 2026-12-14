import { describe, it, expect } from 'vitest';
import { chaveCacheGet, podeCachearGet, GET_CACHE_TTL_MS, escopoCacheGet, ttlCacheGet } from './api';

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
  it('configurações e capabilities têm TTL maior (mutação limpa tudo)', () => {
    expect(ttlCacheGet('/configuracoes')).toBe(5 * 60_000);
    expect(ttlCacheGet('/configuracoes/empresa')).toBe(5 * 60_000);
    expect(ttlCacheGet('/configuracoes/public')).toBe(5 * 60_000);
    expect(ttlCacheGet('/ai/capabilities')).toBe(5 * 60_000);
    expect(ttlCacheGet('/fretes')).toBe(GET_CACHE_TTL_MS);
    expect(ttlCacheGet('/notificacoes/nao-lidas/count')).toBe(GET_CACHE_TTL_MS);
  });
  it('escopo separa conta e contexto operacional (sem vazar token cru)', () => {
    const a = escopoCacheGet('token-usuario-a');
    const b = escopoCacheGet('token-usuario-b');
    expect(a).not.toBe(b);
    expect(a).not.toContain('token-usuario-a');
    expect(chaveCacheGet('/fretes', {}, a)).not.toBe(chaveCacheGet('/fretes', {}, b));
    expect(escopoCacheGet('token-usuario-a', { 'X-Operational-Unit-Id': 'u1' }))
      .not.toBe(escopoCacheGet('token-usuario-a', { 'X-Operational-Unit-Id': 'u2' }));
    expect(escopoCacheGet(null)).toContain('anon');
  });
});
