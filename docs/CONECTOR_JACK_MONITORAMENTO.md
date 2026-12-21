# Conector de monitoramento do Jack

Pedido do Jordão (2026-12-21): o Jack monitora por dentro — chamados e
incidentes — e atua autonomamente **somente em algo quebrado** (corrigir e
reportar), sem implantar funcionalidade nova e sem pedir autorização
rotineira. Gates do dono continuam valendo: gasto, exclusão destrutiva,
segredos, cobrança real, emissão fiscal real, mudança material de produto.

## Superfície (backend)

Base: `/monitoramento-jack`

| Rota | Quem | O quê |
|---|---|---|
| `GET /resumo` | token ou analista/super-admin | Chamados abertos (sem responsável, SLA estourado/vencendo), incidentes 24h agrupados |
| `GET /chamados` | idem | Fila aberta, campos mínimos (sem descrição/contato do solicitante) |
| `GET /incidentes` | idem | Incidentes abertos das últimas N horas |
| `POST /acoes` | idem (assumir: só usuário logado) | Registra atuação auditada: `observacao`, `assumir_chamado`, `nota_interna`, `relatorio_correcao` |
| `POST /provisionar-usuario-jack` | **só super-admin logado** | Cria/garante o usuário analista do Jack (idempotente, nunca troca senha de existente) |

## Autenticação

1. **Token de serviço**: header `X-Jack-Monitor-Token` igual a
   `JACK_MONITOR_TOKEN` no Railway (mín. 32 caracteres, comparação em tempo
   constante). Sem a variável, o token fica **desligado** (fail-closed).
   Gerar e guardar o token é ato do dono (segredo): nunca em código, chat
   ou documento.
2. **Usuário logado**: super-admin ou analista de suporte
   (`tickets.view_all`). Assumir chamado exige o usuário Jack logado, para o
   responsável na fila ser real.

## Usuário analista do Jack

- Nome: `Jack — Analista de Suporte`
- E-mail padrão: `vittoheavymetal+jack-suporte@gmail.com` (trocável no corpo
  da chamada de provisionamento)
- Perfil: `analista_senior_gerente_suporte_ti` (migration 120) na
  empresa-âncora informada; **não** é super-admin, sem billing/segredos/
  exclusão/regra de SLA.
- Senha inicial aleatória nunca exibida; link de definição vai por e-mail.
  Se o e-mail não sair, o super-admin reenvia pela tela de usuários.
- Cliente nunca vê perfil interno de suporte (regra vigente).

## Auditoria

Toda atuação em `POST /acoes` grava em `jack_monitor_acoes` (migration
141, RLS fechada, só service_role) e, havendo chamado, evento
`jack_<tipo>` no histórico do chamado. Nota interna nunca aparece para o
cliente. Relatório ao Jordão continua sendo o fechamento de cada atuação.

## Ativação (ordem)

1. Merge + deploy (Railway) desta frente.
2. Aplicar a migration **141** uma única vez (SQL Editor, pré/pós-checagem)
   e registrar em `docs/MIGRATIONS_APLICADAS.md`.
3. Super-admin logado chama `POST /monitoramento-jack/provisionar-usuario-jack`
   com a empresa-âncora; Jack define a senha pelo e-mail.
4. Dono gera `JACK_MONITOR_TOKEN` (≥32 chars) no Railway e guarda no cofre;
   o monitoramento periódico usa o token só para leitura/registro.
5. Conferir `GET /resumo` com token e logado como Jack; registrar uma
   `observacao` de teste e ver o rastro em `jack_monitor_acoes`.
