import { lazy, type ComponentType } from 'react';
import { buildSha, recarregarComCacheBust } from './versionCheck';

// Carregamento de página (chunk) com recarga automática única.
//
// Causa da "página em branco" após deploy (Estrutura Operacional e Mesa de
// Frete, 2026-12-12): a aba aberta antes do deploy guarda o HTML/JS antigo,
// que aponta para chunks com hash da versão anterior. O GitHub Pages apaga
// os assets antigos, então o import() dinâmico da página falha
// ("Failed to fetch dynamically imported module") e, sem tratamento, o erro
// derruba a árvore React inteira — tela branca, sem sidebar nem mensagem.
//
// Correção: ao falhar o import de um chunk, recarregamos a página uma única
// vez por build (trava em sessionStorage) para buscar o HTML novo e os
// chunks atuais — com cache-bust na raiz, nunca reload simples: o HTML
// antigo em cache aponta para o bundle apagado e a aba trava no splash
// estático sem nem montar o React (incidente 2026-12-13). Se mesmo após recarregar o chunk falhar (rede fora, por
// exemplo), o erro sobe para o ErrorBoundary mostrar a tela de erro com
// botão de recarregar — nunca página em branco.

const STORAGE_PREFIX = 'matopiba:chunk-reload:';

/** Erro típico de chunk apagado após deploy (mensagens variam por navegador). */
export function isChunkLoadError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const name = (error as { name?: unknown }).name;
  if (name === 'ChunkLoadError') return true;
  const message = String((error as { message?: unknown }).message || '');
  return (
    /failed to fetch dynamically imported module/i.test(message) ||
    /error loading dynamically imported module/i.test(message) ||
    /importing a module script failed/i.test(message) ||
    /loading chunk [\w-]+ failed/i.test(message)
  );
}

/** Decide a recarga única: só para erro de chunk e uma vez por build/sessão. */
export function shouldReloadForChunk(error: unknown, alreadyTried: boolean): boolean {
  return isChunkLoadError(error) && !alreadyTried;
}

function chaveTrava(): string {
  return `${STORAGE_PREFIX}${buildSha() || 'sem-sha'}`;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function lazyComRecarga<T extends ComponentType<any>>(
  factory: () => Promise<{ default: T }>,
) {
  return lazy(async () => {
    try {
      return await factory();
    } catch (error) {
      let jaTentou = false;
      try {
        jaTentou = sessionStorage.getItem(chaveTrava()) === '1';
      } catch {
        jaTentou = true; // sem sessionStorage, não arrisca loop de recarga
      }
      if (shouldReloadForChunk(error, jaTentou)) {
        try {
          sessionStorage.setItem(chaveTrava(), '1');
        } catch {
          // segue para a recarga mesmo sem gravar a trava
        }
        recarregarComCacheBust(`chunk-${Date.now()}`);
        // Nunca resolve: a página está recarregando; o Suspense segura o
        // skeleton em vez de propagar o erro para a tela.
        return new Promise<{ default: T }>(() => {});
      }
      throw error;
    }
  });
}
