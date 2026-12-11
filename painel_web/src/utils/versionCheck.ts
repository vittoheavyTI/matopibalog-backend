// Verificação de versão do painel (anti-cache do GitHub Pages).
//
// O Pages serve o index.html com cache de ~10 min; após um deploy, o
// navegador pode reaproveitar o HTML antigo, que aponta para os assets
// (com hash) da versão anterior — a tela "não muda" mesmo com o merge
// feito. Para furar isso sem service worker: o workflow grava
// /version.json com o SHA do deploy e o build embute o próprio SHA
// (__BUILD_SHA__). Ao carregar e ao voltar o foco para a aba, buscamos
// o version.json com cache: 'no-store'; se o SHA diferir, recarregamos
// uma única vez (trava em sessionStorage para nunca entrar em loop).

declare const __BUILD_SHA__: string | undefined;

const STORAGE_KEY = 'matopiba:version-reload-sha';

export function buildSha(): string {
  try {
    return typeof __BUILD_SHA__ === 'string' ? __BUILD_SHA__ : '';
  } catch {
    return '';
  }
}

/** Decide se deve recarregar: SHA remoto válido, diferente do build e
 *  ainda não tentamos recarregar para esse SHA nesta sessão. */
export function shouldReloadForVersion(
  currentSha: string,
  remoteSha: unknown,
  alreadyTriedSha: string | null,
): boolean {
  if (!currentSha || currentSha === 'dev') return false;
  if (typeof remoteSha !== 'string' || !remoteSha) return false;
  if (remoteSha === currentSha) return false;
  if (alreadyTriedSha === remoteSha) return false;
  return true;
}

async function checkOnce(): Promise<void> {
  const current = buildSha();
  if (!current || current === 'dev') return;
  try {
    const res = await fetch('/version.json', { cache: 'no-store' });
    if (!res.ok) return;
    const data: unknown = await res.json().catch(() => null);
    const remoteSha =
      data && typeof data === 'object' && 'sha' in data
        ? (data as { sha: unknown }).sha
        : null;
    const tried = sessionStorage.getItem(STORAGE_KEY);
    if (shouldReloadForVersion(current, remoteSha, tried)) {
      sessionStorage.setItem(STORAGE_KEY, remoteSha as string);
      window.location.reload();
    }
  } catch {
    // Sem rede / version.json ausente (dev): não faz nada.
  }
}

export function initVersionCheck(): void {
  void checkOnce();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void checkOnce();
  });
  window.addEventListener('focus', () => void checkOnce());
}
