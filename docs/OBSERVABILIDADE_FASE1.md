# Observabilidade — Fase 1 (Ver)

Macrofrente pedida por Jordão em 2026-12-12/13: travas, logs de tudo,
autocorreção com agente de IA e ver a operação em tempo real para contatar o
cliente antes de ele ligar (suporte tardio derruba a confiança). Plano em 4
fases; esta é a **Fase 1 — Ver** (coleta de incidentes + painel + alerta).

## O que entrou

- **Coleta** (`backend/middlewares/incidentCapture.js` +
  `backend/services/observabilidadeService.js`): toda resposta **5xx**,
  **exceção não tratada** de rota/processo e **lentidão** acima do limiar
  (`OBS_SLOW_MS`, padrão 3000 ms) gera um incidente em
  `public.system_incidents` (migration **102**), com quando, rota, status,
  empresa/ator quando conhecidos, correlação, duração e mensagem **redigida**
  (sem senha/token/CPF/e-mail). Fail-open: observabilidade nunca derruba a
  operação. Erro não tratado responde 500 em pt-BR, sem vazar stack.
- **Painel Saúde da Operação** (`/saude-operacao`): semáforo por serviço
  (API, banco, notificações, alerta por e-mail, backup sem sinal automático
  nesta fase — rotulado como desconhecido, nunca fingido), resumo de 24 h e
  lista de incidentes com filtro aberto/resolvido/todos e ação
  resolver/reabrir. Atualiza a cada 30 s. **Exclusivo do super-admin**
  (decisão do Jordão, 2026-12-13): gestor/administrador da empresa não vê no
  menu, não abre a rota (`SuperAdminRoute`) e a API responde 403
  (`somenteSuperAdmin`); impersonando uma empresa, o escopo cai para ela.
  Resolver/reabrir entra na auditoria global (§12) e notifica somente os
  super-admins (§14), excluindo o autor. Notificações de incidente nunca vão
  para clientes/gestor; as já entregues a não-super-admins ficam ocultas na
  listagem/contagem do sino.
- **Alerta antes do cliente**: incidente 5xx/exceção/teste tenta enviar
  e-mail via Resend (`emailService`, fail-closed). Anti-ruído: mesmo
  fingerprint alerta no máximo 1× por janela (`OBS_ALERT_THROTTLE_MIN`,
  padrão 15 min); lentidão não alerta por e-mail. Se não estiver configurado,
  o incidente registra `alert_status=sem_configuracao` — nunca finge aviso.

## Configuração para o alerta sair de verdade (Railway, backend)

1. `OBS_ALERT_EMAILS` — destinatários separados por vírgula (ex.: e-mail do
   Jordão/gestor).
2. `EMAIL_ENVIO_HABILITADO=true`, `RESEND_API_KEY` e `EMAIL_REMETENTE`
   (travas já existentes do `emailService`; segredos só no Railway).
3. Opcional: `OBS_SLOW_MS` (limiar de lentidão) e `OBS_ALERT_THROTTLE_MIN`.

Enquanto isso não for configurado, o painel mostra "Alerta por e-mail: não
configurado" e cada incidente guarda esse estado.

## Migration

Aplicar `backend/migrations/102_observabilidade_incidentes.sql` no SQL
Editor do Supabase do Matopiba (aditiva/idempotente, RLS). Antes dela, a
coleta falha em silêncio (log uma vez) e o painel avisa indisponibilidade —
a operação não quebra.

## Validação (critério de pronto)

Super-admin clica **"Gerar incidente de teste"** no painel (ou
`POST /observabilidade/teste`): o incidente aparece na lista, o estado do
alerta é exibido honestamente e resolver registra auditoria/notificação.
Conferência visual logada continua sendo do Jordão.

## Próximas fases (não nesta entrega)

- **Fase 2 — Travar:** feature flags, circuit breakers nas integrações,
  verificação pós-deploy com rollback.
- **Fase 3 — Corrigir sozinho:** allowlist de autocorreções + agente de IA
  diagnosticando/propondo, com auditoria, kill switch e teto de IA; fora da
  allowlist, aprovação do Jordão (gates atuais).
- **Fase 4 — Escala:** agregador externo de logs, latência por página e
  teste de carga quando houver volume (10 filiais/~200 caminhões).

## Incidente 2026-12-13 — splash infinito pós-deploy (Reforma Tributária)

- **Sintoma:** após o merge do PR #582 (01:52 -03, só Estrutura/CEP), a aba
  do Jordão em `/financeiro/reforma-tributaria` ficou presa no splash
  "Carregando…" (01:55 -03).
- **Auditoria:** produção íntegra — `version.json` no merge do #582, API
  health `UP`, `GET /fiscal/reforma-tributaria` 200 `available:true` com
  usuário de teste, chunk atual da página 200 e **nenhum incidente 5xx** em
  `system_incidents` (só lentidão média de ~3–4 s em `/auth/me` e fiscal).
  O PR #582 não tocou Reforma, boot nem auth.
- **Causa:** aba antiga + HTML em cache. O GitHub Pages serve o `index.html`
  com `max-age=600`; o reload simples do `versionCheck`/`lazyComRecarga`
  reaproveitava o HTML velho, que aponta para o bundle com hash apagado
  pelo deploy. Sem bundle, o React nunca monta e nenhuma trava interna
  roda — splash estático infinito, sem erro nem botão. É a mesma família da
  página em branco de 2026-12-12, um nível abaixo (boot, não chunk de rota).
- **Correção/prevenção (não repetir):**
  1. Toda recarga pós-deploy fura o cache: `recarregarComCacheBust` guarda
     a rota em `sessionStorage.redirect` e navega para `/?__v=<token>`
     (cache-bust no deep-link se perderia no 404 do Pages). Reload simples
     está proibido nesse caminho e há teste de regressão travando isso.
  2. Watchdog de boot (`painel_web/public/boot-recovery.js`, externo por
     CSP): erro de script em `/assets/` ou splash estático por 10 s sem a
     marca `data-matopiba-boot` do `main.tsx` dispara a mesma recuperação,
     no máximo 2× por sessão; depois mostra erro em pt-BR com botão
     "Tentar novamente" — splash infinito silencioso não existe mais.
  3. Checklist de deploy: após merge que gera novo bundle, validar uma aba
     aberta **antes** do deploy navegando para uma rota lazy (deep-link) e
     conferir `version.json`, health e incidentes 5xx em Saúde da Operação.


## Detalhe, agrupamento e notificações (2026-12-13)
- Incidente clicável: detalhe com empresa, usuário, correlação, ocorrências do mesmo fingerprint e sugestão de ação determinística.
- Lentidões/erro repetidos agrupados por fingerprint na lista (ocorrências, primeira/última, duração máx/média); resolver atua no grupo inteiro.
- Notificação interna no sino: **somente super-admins** em incidente novo (decisão de 2026-12-13, PR #589 — gestor/admin da empresa não recebe nem vê contagem de incidente); anti-ruído por dedupe (1h crítica/alta, 6h lentidão por rota).
- Alerta por e-mail: `OBS_ALERT_EMAILS` ou e-mail admin já existente (`ADMIN_EMAIL`/`EMAIL_ADMIN`), sempre fail-closed com `EMAIL_ENVIO_HABILITADO` + `RESEND_API_KEY` + `EMAIL_REMETENTE` no Railway. Sem isso, o painel mostra "não configurado" — nunca finge aviso.
