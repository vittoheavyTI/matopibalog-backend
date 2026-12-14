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

## Login /auth/me (2026-12-14, PR #623)

- Medido em produção com usuário de teste: `POST /auth/login` ~1,0–1,4s e
  `GET /auth/me` ~3,2–4,5s (total ~4,2–5,8s). Causa: termos, permissões,
  governança do portal e trial em série, com leituras duplicadas de
  `usuarios`. Bundle não era o gargalo (~142 KiB gzip inicial).
- Correção mergeada (`f6cbaa9`) e propagada: consultas independentes em
  paralelo e perfil já carregado reaproveitado, sem mudar semântica de
  autoridade. Depois: `/auth/me` ~1,3–1,8s, total ~2,4–3,0s.
- Lote 2 em andamento (PRs #628/#629 abertos): rota pública sem splash com
  token velho, chamadas não-críticas pós-login em idle, dedupe de
  version-check/server-time, TTL da config pública e timeout fail-fast nas
  consultas de auth. Não declarar concluído antes de merge, propagação e
  medição antes/depois.
- Regra: caminho de login/autoridade não ganha consulta sequencial nova sem
  justificativa. Detalhe em `docs/agents/AGENTS.md` §19.
