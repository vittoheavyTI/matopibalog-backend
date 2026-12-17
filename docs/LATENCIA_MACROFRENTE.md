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
- Lote 2 mergeado (PR #629): rota pública sem splash com token velho,
  chamadas não-críticas pós-login em idle, cache da config pública e
  timeout fail-fast nas consultas de auth. Propagação e medição
  antes/depois em produção ainda a registrar; não declarar ganho sem medir.
- Regra: caminho de login/autoridade não ganha consulta sequencial nova sem
  justificativa. Detalhe em `docs/agents/AGENTS.md` §19.

## Rotas lentas pendências/contexto/admin (2026-12-15)

- Antes (produção): sino do super-admin com `/fleet/pendencias` 4210 ms,
  `/operacional/contexto` 3431 ms e `/admin/...` 3560 ms. Medição
  autenticada com conta de teste (permissões zeradas, respostas 403):
  pendências mediana 3023 ms, contexto 2944 ms, `/admin/motoristas`
  2139 ms, `/admin/motoristas/em-viagem` 2211 ms, `/admin/usuarios`
  2219 ms, `/auth/me` 1470 ms — ou seja, a pilha de middlewares custava
  segundos antes do handler. Sem token as mesmas rotas respondiam
  401 em ~150–470 ms e `/health` em ~180–410 ms.
- Causa: round-trips sequenciais relendo `usuarios`/governança e payload
  descartado (overview inteiro da Frota para a Central; `select *` em
  motoristas/usuários projetado depois). Correção e anti-ruído em
  `docs/agents/AGENTS.md` §63 (PR #684, merge `9d24c57`, propagado).
- Depois (mesma conta de teste, medianas de 5, duas rodadas): pendências
  3023 → ~2170 ms, contexto 2944 → 1597 ms, `/admin/motoristas`
  2139 → ~1260 ms, em-viagem 2211 → ~1140–1300 ms, `/admin/usuarios`
  2219 → ~1210 ms; `/auth/me` ~1400 ms (sem ganho claro). A base
  autenticada continua alta (~1,2 s até num 403): restam camadas de
  autoridade fail-closed (sessão, termos, permissão/entitlement) × RTT
  Railway↔Supabase de centenas de ms. Próximo corte exigiria cache de
  autoridade com TTL (decisão de segurança) ou aproximar regiões —
  não mascarar com limiar maior. Validação logada do super-admin nas
  telas reais segue pendente com o dono.

## Cache de autoridade TTL curto (2026-12-15)

- Antes (produção, conta Gestor de teste, medianas de 5): `/auth/me`
  1532 ms, `/admin/motoristas` 1734 ms, `/admin/usuarios` 1937 ms,
  `/fleet/pendencias` 2752 ms, `/operacional/contexto` 1122 ms (403),
  `/notificacoes` 923 ms.
- Implantado cache de autoridade de 30 s (sessão, legado, termos,
  permissões/entitlements, escopo) com invalidação em escrita — desenho e
  invariantes em `docs/agents/AGENTS.md` §66. Medição depois registrada
  no relatório da frente; região Railway segue não confirmada por esta
  via e nenhuma região foi movida.

## Meta <2s (2026-12-15, após cache §66)

- Medição produção, conta Gestor de teste, da VM do agente (RTT inflado vs
  navegador do dono): login 1824 ms; frio das rotas principais 395–1837 ms;
  quente (mediana) 460–1434 ms; rajada paralela do shell+dashboard
  924–1169 ms de parede. Exceções: abastecimentos/despesas/vales medianas
  ~1,2–1,8 s com picos 2041–2568 ms; `/fleet/overview` frio 2399 ms
  (quente ~775–961 ms); `/relatorios/torre-controle` pico 3489 ms numa
  rodada e ≤1476 ms na seguinte.
- Correção: escopo+ids em paralelo nos três lançamentos e mapa de
  unidades em paralelo (§68). Depois registrado no relatório da frente.

## Dashboard/Meu painel travando no editor (2026-12-15)

- Antes (produção, Gestor de teste): `/fleet/pendencias` frio 2968 ms /
  quente mediana 678 ms; `/admin/motoristas` quente 539 ms;
  `/admin/motoristas/em-viagem` quente ~1041 ms; `/dashboard/layout` 403
  para Gestor (painel é super-admin/Analista) em ~179 ms; rajada paralela
  das 4 rotas 927–1079 ms de parede. O travamento relatado não era a
  latência da rota: era loop fetch+render no `DashboardEditavel` (efeito
  dependente de `can` instável + estado novo a cada resposta; com cache
  de GET de 15s, render contínuo da grade; com erro, HTTP contínuo).
- Correção: `can` estável, efeito por booleano, igualdade de estado,
  Dashboard sem baixar a lista completa de motoristas (só `em-viagem`
  enriquecida) e cards ligados às rotas por perfil. Detalhe e matriz em
  `docs/agents/AGENTS.md` §69. Depois registrado no relatório da frente.

## POST /tickets 3,4–3,7 s (2026-12-16)

- Incidente do sino: `POST /tickets` 201 lento 4× entre 21:46 e 22:54
  (3407 ms, máx. 3698 ms, limiar 3000 ms). Cadeia medida no código:
  auth com cache de autoridade; depois, em série, gestor (se acesso),
  solicitante, definições de SLA e empresa/plano (3–4 round-trips
  Railway↔Supabase), insert, anexos um a um, evento `criado`,
  `notificarFila` (ids da fila em 2 ondas + dedupe/insert por
  destinatário em série) e `emailPartes` (consulta + Resend + log por
  destino em série); chamado de acesso somava e-mail do gestor, cópia
  e notificação, também em série. Auditoria de operador já roda no
  `finish`, fora da resposta.
- Correção sem fire-and-forget (notificação/e-mail/auditoria não podem
  sumir num restart): leituras pré-insert numa onda `Promise.all`;
  efeitos pós-criação (evento, fila, e-mails com log, gestor/cópia/
  notificação) sobrepostos com `Promise.allSettled` aguardado antes do
  201 — falha de um efeito é logada com o ticket e não vira 500 com o
  chamado já criado; fan-out por destinatário e anexos em paralelo.
  Medição depois registrada no relatório da frente.
