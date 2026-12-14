// Verificação de versão do painel (anti-cache do GitHub Pages).
//
// O Pages serve o index.html com cache de ~10 min; após um deploy, o
// navegador pode reaproveitar o HTML antigo, que aponta para os assets
// (com hash) da versão anterior — a tela "não muda" mesmo com o merge
// feito. Para furar isso sem service worker: o build grava
// /version.json com o SHA do deploy e o build embute o próprio SHA
// (__BUILD_SHA__). Ao carregar e ao voltar o foco para a aba, buscamos
// o version.json com cache: 'no-store'; se o SHA diferir, recarregamos
// uma única vez (trava em sessionStorage para nunca entrar em loop), sempre
// com cache-bust na raiz: reload simples reaproveita o HTML antigo em cache
// (max-age=600 do Pages), cujo bundle com hash já foi apagado pelo deploy —
// a aba fica presa no splash estático (incidente 2026-12-13, Reforma
// Tributária após o PR #582).

declare const __BUILD_SHA__: string | undefined;

const STORAGE_KEY = 'matopiba:version-reload-sha';
export const CACHE_BUST_PARAM = '__v';

/**
 * Destino de uma recarga que fura o cache do HTML.
 *
 * Deep-link (ex.: /financeiro/reforma-tributaria) cai no 404.html do Pages,
 * que volta para '/' sem query — cache-bust no deep-link se perderia e a
 * raiz viria do cache antigo. Por isso guardamos a rota atual em
 * sessionStorage.redirect (o spa-redirect.js restaura) e navegamos para a
 * raiz com ?__v=<token>, que o Pages serve fresco.
 */
export function destinoRecargaCacheBust(
  urlAtual: string,
  token: string,
): { redirect: string | null; destino: string } {
  const url = new URL(urlAtual);
  url.searchParams.set(CACHE_BUST_PARAM, token);
  const destinoRaiz = `/?${CACHE_BUST_PARAM}=${encodeURIComponent(token)}`;
  if (url.pathname === '/') return { redirect: null, destino: destinoRaiz };
  return { redirect: url.toString(), destino: destinoRaiz };
}

/** Recarrega furando o cache do HTML, preservando a rota atual. */
export function recarregarComCacheBust(token: string): void {
  try {
    const { redirect, destino } = destinoRecargaCacheBust(window.location.href, token);
    if (redirect) sessionStorage.redirect = redirect;
    window.location.replace(destino);
  } catch {
    window.location.reload();
  }
}

/** Remove o ?__v= da URL depois que o build novo já bootou. */
function limparCacheBustDaUrl(): void {
  try {
    const url = new URL(window.location.href);
    if (!url.searchParams.has(CACHE_BUST_PARAM)) return;
    url.searchParams.delete(CACHE_BUST_PARAM);
    window.history.replaceState(null, '', url.pathname + url.search + url.hash);
  } catch {
    // URL estranha: mantém como está.
  }
}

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

let checkEmVoo = false;
let ultimoCheck = 0;

async function checkOnce(): Promise<void> {
  const current = buildSha();
  if (!current || current === 'dev') return;
  // Dedupe: focus + visibilitychange disparam juntos ao voltar à aba e cada
  // um buscava o version.json. Um em voo, ou check há menos de 60s, basta —
  // deploy novo continua detectado no próximo retorno após o intervalo.
  const agora = Date.now();
  if (checkEmVoo || agora - ultimoCheck < 60_000) return;
  checkEmVoo = true;
  ultimoCheck = agora;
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
      recarregarComCacheBust(remoteSha as string);
    }
  } catch {
    // Sem rede / version.json ausente (dev): não faz nada.
  } finally {
    checkEmVoo = false;
  }
}

export function initVersionCheck(): void {
  limparCacheBustDaUrl();
  void checkOnce();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void checkOnce();
  });
  window.addEventListener('focus', () => void checkOnce());
}
