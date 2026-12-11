# Latência — macrofrente (2026-12-11)

## Medição (produção, antes)
- HTML: ~0,35s; health API: ~0,40–0,59s.
- Bundle JS único: 2.452.333 bytes (649 kB gzip) — todas as páginas
  (painel, portal embarcador, parceiro, admin) baixadas no primeiro acesso.

## Correções
- Code-splitting por rota (`React.lazy` + `Suspense` com skeleton):
  bundle inicial ~357 kB (114 kB gzip); cada página vira chunk próprio
  (ex.: Dashboard 37 kB, Frota 54 kB, Financeiro 51 kB).
- Cache curto de GET (15s) + deduplicação de requisições idênticas em voo
  em `src/api.ts`; qualquer mutação invalida o cache; auth nunca cacheada;
  erros não entram no cache.
- Consultas de página já eram majoritariamente paralelas (`Promise.all`);
  o gargalo dominante era o payload inicial, não sequência de consultas.

## Pendente/mediar depois
- Latência autenticada página a página em produção (tempo até conteúdo útil).
- Payloads de listagens grandes (paginação/campos) se a medição apontar.
