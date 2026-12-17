// Verificação de versão do painel (anti-cache do GitHub Pages).
//
// O Pages serve o index.html com cache de ~10 min; após um deploy, o
// navegador pode reaproveitar o HTML antigo, que aponta para os assets
// (com hash) da versão anterior — a tela "não muda" mesmo com o merge
// feito. Para furar isso sem service worker: o build grava
// /version.json com o SHA do deploy e o build embute o próprio SHA
// (__BUILD_SHA__). Ao carregar e ao voltar o foco para a aba, buscamos
// o version.json com cache-bust + 'no-store'; se o SHA diferir, recarregamos
// com tentativas limitadas e espaçadas (trava em sessionStorage com prazo:
// a trava permanente anterior sobrevivia ao Ctrl+Shift+R na mesma aba e
// prendia o usuário na versão antiga — incidente 2026-12-14), sempre
// com cache-bust na raiz: reload simples reaproveita o HTML antigo em cache
// (max-age=600 do Pages), cujo bundle com hash já foi apagado pelo deploy —
// a aba fica presa no splash estático (incidente 2026-12-13, Reforma
// Tributária após o PR #582).

declare const __BUILD_SHA__: string | undefined;

const STORAGE_KEY = 'matopiba:version-reload-sha';
const SW_LEGADO_KEY = 'matopiba:sw-legado-limpo';
export const MAX_TENTATIVAS_VERSAO = 3;
export const ESPERA_ENTRE_TENTATIVAS_MS = 30_000;
// Aba focada durante o deploy não dispara focus/visibilitychange: sem
// checagem periódica ela segue no bundle antigo indefinidamente (falso
// sucesso do OTP em 2026-12-17: aba aberta antes do PR #760 afirmou
// "código enviado" sem olhar a resposta do backend novo).
export const INTERVALO_CHECK_VERSAO_MS = 65_000;

export interface TravaVersao { sha: string; tentativas: number; ultima: number }

/** Lê a trava (formato novo JSON ou legado: só o SHA, sem prazo). */
export function lerTravaVersao(bruto: string | null): TravaVersao | null {
  if (!bruto) return null;
  try {
    const o: unknown = JSON.parse(bruto);
    if (o && typeof o === 'object' && typeof (o as TravaVersao).sha === 'string') {
      const trava = o as TravaVersao;
      return {
        sha: trava.sha,
        tentativas: Number(trava.tentativas) || 1,
        ultima: Number(trava.ultima) || 0,
      };
    }
  } catch { /* formato legado abaixo */ }
  // Legado (só o SHA): conta como 1 tentativa antiga — libera nova
  // tentativa em vez de prender a aba para sempre.
  return { sha: bruto, tentativas: 1, ultima: 0 };
}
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

/** Decide se deve recarregar: SHA remoto válido e diferente do build,
 *  respeitando o limite de tentativas espaçadas para esse SHA. Sem trava
 *  permanente: se a recarga caiu num HTML ainda antigo (CDN inconsistente),
 *  tenta de novo após a espera, até o teto — nunca loop, nunca prisão. */
export function shouldReloadForVersion(
  currentSha: string,
  remoteSha: unknown,
  trava: TravaVersao | string | null,
  agora: number = Date.now(),
): boolean {
  if (!currentSha || currentSha === 'dev') return false;
  if (typeof remoteSha !== 'string' || !remoteSha) return false;
  if (remoteSha === currentSha) return false;
  const anterior = typeof trava === 'string' || trava === null ? lerTravaVersao(trava) : trava;
  if (!anterior || anterior.sha !== remoteSha) return true;
  if (anterior.tentativas >= MAX_TENTATIVAS_VERSAO) return false;
  return agora - anterior.ultima >= ESPERA_ENTRE_TENTATIVAS_MS;
}

export type AcaoVersao = 'atual' | 'recarregar' | 'desatualizado' | 'ignorar';

/** Decisão completa: 'desatualizado' = SHA remoto difere, mas a trava
 *  espaçada/teto impede recarregar agora — ação sensível deve parar em
 *  vez de rodar no bundle antigo e afirmar sucesso que não houve. */
export function decidirAcaoVersao(
  currentSha: string,
  remoteSha: unknown,
  trava: TravaVersao | string | null,
  agora: number = Date.now(),
): AcaoVersao {
  if (!currentSha || currentSha === 'dev') return 'ignorar';
  if (typeof remoteSha !== 'string' || !remoteSha) return 'ignorar';
  if (remoteSha === currentSha) return 'atual';
  return shouldReloadForVersion(currentSha, remoteSha, trava, agora)
    ? 'recarregar'
    : 'desatualizado';
}

/**
 * Remove service worker e Cache Storage legados desta origem.
 * O painel não registra service worker; se o perfil do navegador tiver um
 * (experimento antigo/outro app no mesmo domínio), ele segura o shell
 * antigo atrás de Ctrl+Shift+R e ?__v=. Só apaga caches do navegador —
 * nunca localStorage/dados do usuário. Retorna quantos SW saíram.
 */
export async function limparServiceWorkersLegados(): Promise<number> {
  try {
    if (!('serviceWorker' in navigator)) return 0;
    const registros = await navigator.serviceWorker.getRegistrations();
    if (registros.length === 0) return 0;
    await Promise.all(registros.map((r) => r.unregister().catch(() => false)));
    if ('caches' in window) {
      const chaves = await caches.keys().catch(() => [] as string[]);
      await Promise.all(chaves.map((k) => caches.delete(k).catch(() => false)));
    }
    return registros.length;
  } catch {
    return 0;
  }
}

let checkEmVoo = false;
let ultimoCheck = 0;

/** Retorna false só quando o bundle está comprovadamente desatualizado
 *  (recarga disparada ou travada); sem rede/dev retorna true para não
 *  bloquear o fluxo — a chamada seguinte falha por si se estiver offline. */
async function checkOnce(forcar = false): Promise<boolean> {
  const current = buildSha();
  if (!current || current === 'dev') return true;
  // Dedupe: focus + visibilitychange disparam juntos ao voltar à aba e cada
  // um buscava o version.json. Um em voo, ou check há menos de 60s, basta —
  // deploy novo continua detectado no próximo retorno após o intervalo.
  // `forcar` (ação sensível) ignora o dedupe de tempo.
  const agora = Date.now();
  if (checkEmVoo) return true;
  if (!forcar && agora - ultimoCheck < 60_000) return true;
  checkEmVoo = true;
  ultimoCheck = agora;
  try {
    // Cache-bust na query além do no-store: fura também intermediário ou
    // service worker legado que ignore o no-store.
    const res = await fetch(`/version.json?__v=${agora}`, { cache: 'no-store' });
    if (!res.ok) return true;
    const data: unknown = await res.json().catch(() => null);
    const remoteSha =
      data && typeof data === 'object' && 'sha' in data
        ? (data as { sha: unknown }).sha
        : null;
    const trava = lerTravaVersao(sessionStorage.getItem(STORAGE_KEY));
    const acao = decidirAcaoVersao(current, remoteSha, trava, agora);
    if (acao === 'atual') {
      // Build atual confirmado: zera a trava para o próximo deploy.
      sessionStorage.removeItem(STORAGE_KEY);
      return true;
    }
    if (acao === 'recarregar') {
      const tentativas = trava && trava.sha === remoteSha ? trava.tentativas + 1 : 1;
      sessionStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ sha: remoteSha, tentativas, ultima: agora }),
      );
      recarregarComCacheBust(`${remoteSha as string}-${tentativas}`);
      return false;
    }
    return acao !== 'desatualizado';
  } catch {
    // Sem rede / version.json ausente (dev): não bloqueia.
    return true;
  } finally {
    checkEmVoo = false;
  }
}

/** Antes de ação sensível (ex.: pedir OTP): garante que a tela não é um
 *  bundle antigo capaz de afirmar sucesso sem a resposta nova do backend. */
export function garantirVersaoAtual(): Promise<boolean> {
  return checkOnce(true);
}

export function initVersionCheck(): void {
  limparCacheBustDaUrl();
  // Shell antigo preso por service worker legado: limpa e recarrega uma
  // vez por sessão (guarda própria, sem loop).
  void limparServiceWorkersLegados().then((removidos) => {
    if (removidos === 0) return;
    try {
      if (sessionStorage.getItem(SW_LEGADO_KEY)) return;
      sessionStorage.setItem(SW_LEGADO_KEY, '1');
    } catch { return; }
    recarregarComCacheBust(`sw-legado-${Date.now()}`);
  });
  void checkOnce();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void checkOnce();
  });
  window.addEventListener('focus', () => void checkOnce());
  // Aba que fica focada durante o deploy: checagem periódica pega a versão
  // nova sem depender de foco/visibilidade.
  window.setInterval(() => void checkOnce(), INTERVALO_CHECK_VERSAO_MS);
}
