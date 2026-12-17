import { describe, expect, it } from 'vitest';
import { destinoRecargaCacheBust, lerTravaVersao, shouldReloadForVersion } from './versionCheck';

describe('shouldReloadForVersion', () => {
  it('recarrega quando o SHA remoto difere do build', () => {
    expect(shouldReloadForVersion('aaa', 'bbb', null)).toBe(true);
  });

  it('não recarrega quando é a mesma versão', () => {
    expect(shouldReloadForVersion('aaa', 'aaa', null)).toBe(false);
  });

  it('não entra em loop, mas a trava não é permanente (incidente 2026-12-14)', () => {
    const agora = 1_000_000;
    // Tentativa recente: espera.
    expect(shouldReloadForVersion('aaa', 'bbb', { sha: 'bbb', tentativas: 1, ultima: agora - 1_000 }, agora)).toBe(false);
    // Passada a espera, tenta de novo (recarga caiu em HTML antigo).
    expect(shouldReloadForVersion('aaa', 'bbb', { sha: 'bbb', tentativas: 1, ultima: agora - 31_000 }, agora)).toBe(true);
    // Teto de tentativas: para, sem loop infinito.
    expect(shouldReloadForVersion('aaa', 'bbb', { sha: 'bbb', tentativas: 3, ultima: 0 }, agora)).toBe(false);
    // Trava legada (só o SHA, formato antigo) não prende a aba para sempre.
    expect(shouldReloadForVersion('aaa', 'bbb', 'bbb', agora)).toBe(true);
    expect(lerTravaVersao('bbb')).toEqual({ sha: 'bbb', tentativas: 1, ultima: 0 });
    // SHA novo ignora trava de SHA anterior.
    expect(shouldReloadForVersion('aaa', 'ccc', { sha: 'bbb', tentativas: 3, ultima: agora }, agora)).toBe(true);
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

// Regressão 2026-12-17: aba focada aberta antes do PR #760 afirmou
// "código enviado" no bundle antigo. SHA remoto diferente com trava
// esgotada/recente = desatualizado (ação sensível para), nunca "atual".
describe('decidirAcaoVersao', () => {
  it('classifica atual, recarregar, desatualizado e ignorar', async () => {
    const { decidirAcaoVersao } = await import('./versionCheck');
    const agora = 1_000_000;
    expect(decidirAcaoVersao('aaa', 'aaa', null, agora)).toBe('atual');
    expect(decidirAcaoVersao('aaa', 'bbb', null, agora)).toBe('recarregar');
    expect(decidirAcaoVersao('aaa', 'bbb', { sha: 'bbb', tentativas: 3, ultima: 0 }, agora)).toBe('desatualizado');
    expect(decidirAcaoVersao('aaa', 'bbb', { sha: 'bbb', tentativas: 1, ultima: agora - 1_000 }, agora)).toBe('desatualizado');
    expect(decidirAcaoVersao('dev', 'bbb', null, agora)).toBe('ignorar');
    expect(decidirAcaoVersao('aaa', null, null, agora)).toBe('ignorar');
  });
});
