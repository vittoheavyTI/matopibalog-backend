import { describe, expect, it } from 'vitest';
import { destinoRecargaCacheBust, shouldReloadForVersion } from './versionCheck';

describe('shouldReloadForVersion', () => {
  it('recarrega quando o SHA remoto difere do build', () => {
    expect(shouldReloadForVersion('aaa', 'bbb', null)).toBe(true);
  });

  it('não recarrega quando é a mesma versão', () => {
    expect(shouldReloadForVersion('aaa', 'aaa', null)).toBe(false);
  });

  it('não entra em loop: já tentou recarregar para esse SHA', () => {
    expect(shouldReloadForVersion('aaa', 'bbb', 'bbb')).toBe(false);
  });

  it('ignora build de desenvolvimento e SHA ausente/inválido', () => {
    expect(shouldReloadForVersion('dev', 'bbb', null)).toBe(false);
    expect(shouldReloadForVersion('', 'bbb', null)).toBe(false);
    expect(shouldReloadForVersion('aaa', null, null)).toBe(false);
    expect(shouldReloadForVersion('aaa', '', null)).toBe(false);
    expect(shouldReloadForVersion('aaa', 123, null)).toBe(false);
  });
});

// Regressão 2026-12-13: aba antiga + HTML em cache (max-age=600) apontando
// para bundle apagado pós-deploy travou no splash em /financeiro/reforma-tributaria.
// Reload simples reaproveita o HTML velho; a recarga precisa furar o cache.
describe('destinoRecargaCacheBust', () => {
  it('deep-link: guarda a rota e navega para a raiz com cache-bust', () => {
    const r = destinoRecargaCacheBust('https://matopibalog.com.br/financeiro/reforma-tributaria?aba=1#topo', 'abc123');
    expect(r.destino).toBe('/?__v=abc123');
    expect(r.redirect).toBe('https://matopibalog.com.br/financeiro/reforma-tributaria?aba=1&__v=abc123#topo');
  });

  it('raiz: só o cache-bust, sem redirect', () => {
    const r = destinoRecargaCacheBust('https://matopibalog.com.br/', 'abc123');
    expect(r).toEqual({ redirect: null, destino: '/?__v=abc123' });
  });

  it('substitui __v anterior em vez de acumular', () => {
    const r = destinoRecargaCacheBust('https://matopibalog.com.br/frota?__v=velho', 'novo');
    expect(r.redirect).toContain('__v=novo');
    expect(r.redirect).not.toContain('velho');
  });
});
