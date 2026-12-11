import { describe, expect, it } from 'vitest';
import { shouldReloadForVersion } from './versionCheck';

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
