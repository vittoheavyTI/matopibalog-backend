# Ressalvas da Frente A — migrations 156/157 (preparadas, não aplicadas)

Ordem de Jordão, 2026-12-27 ("realise as correções necessárias" + varredura
adversarial). **Sem merge, deploy, migration aplicada ou alteração de
produção/Storage/grants/policies de produção.** Evidência: ARQUIVO (E1b/E2c
e CSVs de leitura viva de 27/12), CÓDIGO (branch sobre `main` pós-#919,
merge `b1ce0057`), ISOLADO (PGlite local + CI Postgres 16 no head da PR).

## Numeração reconciliada

Conflito: #919 (policy `configuracoes`) × #918 (RPC advisory lock), ambas
"154". Resolução: **154 fica com a policy de segurança** (anterior na ordem
lógica de aplicação) e a RPC da #918 foi **renumerada para 155** (arquivo,
testes, referências e corpo da PR). Sequência preparada, nenhuma aplicada:
151 (#913), 152 (#916), 153 (#917), 154 (#919), 155 (#918), 156/157 (esta PR).

## 156 — `Admin ve documentos da empresa` (storage.objects)

E1b: 4 policies do bucket `documentos` (privado, **0 objetos** na leitura
de 27/12 — exposição latente/futura, não vazamento consumado):

| Policy | Cmd | Roles | Expressão |
|---|---|---|---|
| `Admin ve documentos da empresa` | SELECT | authenticated | bucket `documentos` AND (`tipo='admin'` **sem empresa** OR pasta = própria empresa) |
| `Empresa ve seus documentos` | SELECT | authenticated | bucket + pasta da própria empresa |
| `Empresa faz upload` | INSERT | authenticated | bucket + pasta da própria empresa |
| `Backend service upload` | INSERT | service_role | bucket `documentos` |

`tipo='admin'` é a classe legada de conta interna (todo interno do painel,
dono do cadastro público e admin de autônomo nascem assim, com
`empresa_id`) — qualquer interno de qualquer empresa leria os objetos de
todas. A policy é redundante p/ o legítimo (`Empresa ve seus documentos`
cobre a própria pasta; backend é `service_role`).

Correção: DROP só dela, guarda fail-closed pelo conjunto literal E1b
(inesperada/divergente/sem-restante aborta; idempotente; sem
`storage.objects` = no-op). Fora do conjunto literal, nada de heurística
de texto (a guarda anterior, por LIKE, era contornável por
`bucket_id<>'comprovantes'`, `OR true`, cast `::character varying` e
role custom herdada): qualquer policy permissiva alcançável por
anon/authenticated/PUBLIC/role herdada (`pg_has_role`) só passa com
prova de outro bucket na espinha AND da expressão relevante — mesmo
scanner da 151/PR #913 — e aborta sem prova, inclusive sem o conjunto
E1b presente. Herança anon→authenticated/service_role ou
authenticated→service_role e RLS desligado com o conjunto presente
também abortam. Policy com prova de outro bucket não bloqueia nem é
tocada. Demonstração isolada no pgtest da 156 (antes cross-tenant,
depois só própria pasta, upload legítimo intacto, superadmin sem leitura
direta, bypasses abortando).

## 157 — linha global `id=1` + `usuario_empresa_*` sem papel

Impacto da linha global com empresa dona (análise de código): **todos** os
leitores usam `id=1` (configController, integracoes, pagamentos,
contratacao, verificarPlano, jobs, asaasWebhookService, emailService) e
só há **2 escritores** (`configController.update`, super-admin;
`upsertConfigGlobal` em integracoes, super-admin), ambos preservando o
`empresa_id` dono por causa do NOT NULL legado. Config por empresa não
mora aqui (mora em `empresas.config_empresa`). Logo a "dona" é acidente
de schema: usuários dela (motorista incluso) alcançam o blob global
inteiro via `usuario_empresa_*` se houver grant direto (hoje revogado
pela 150 — latente), e a config da plataforma fica refém daquela empresa.

`usuario_empresa_*` sem distinguir papel: **defeito neste contexto** —
não existe linha por empresa legítima p/ usuário comum; a API já trata a
linha como sistema (GET por whitelist, PUT/integrações só super-admin).
A policy direta concede blob inteiro + escrita + DELETE a qualquer
usuário da dona.

Correção proposta (exige 154 aplicada antes; guarda aborta se a policy
global ainda existir, se houver linha `id<>1`, inesperada, parcial ou sem
`super_admin_tudo`): `empresa_id DROP NOT NULL`, `UPDATE id=1 SET
empresa_id=NULL` (dados intactos), DROP das 4 `usuario_empresa_*`.
Código nesta PR tolera os dois estados (preserva dono pré-157, preserva
NULL pós-157, nunca reatribui; 23502 pré-157 vira 400/etapa conhecida).
Falha de leitura nos dois escritores (`configController.update`,
`upsertConfigGlobal`) aborta sem gravar: `error` do `maybeSingle` não é
"linha inexistente" — gravar reatribuiria a linha global e apagaria o
merge com o blob atual.

## Varredura adversarial das superfícies relacionadas

- Helpers vivos (CSV de funções 27/12): `empresa_id()` e
  `is_super_admin()` (tipo='admin' AND empresa_id IS NULL) SECURITY
  DEFINER com `search_path=public, pg_catalog`, sem EXECUTE p/ anon.
  `rls_is_super_admin()` lê a coluna (critério divergente, conhecido —
  não unificar sem decisão). `rls_is_company_admin()` = `tipo='admin'`
  (qualquer interno): nos usos versionados sempre AND
  `empresa_id = rls_empresa_id()` — sem vazamento cross-tenant, mas
  intra-empresa qualquer interno conta como "admin da empresa" em acesso
  direto (latente pós-150; backend autoriza por template). Corrigir isso
  é frente própria (muitas policies), registrada aqui, não mexida.
- API de config: `GET /configuracoes/public` só aparência;
  `GET /configuracoes` whitelist + sistema só super; `PUT` só super;
  empresa em `/configuracoes/empresa` por permissão efetiva.
- Storage: outros buckets sem policy no conjunto E1b; `comprovantes`
  público é a frente da 151/#913, fora daqui. `documentos` privado/vazio.
- Grants: 150 aplicada revogou DML direto; 153 (default privileges)
  segue preparada em PR própria — policies erradas não se mantêm porque
  o grant está revogado.

## Matriz (Execution Gate)

| ID | Requisito | Estado |
|---|---|---|
| FA-01 | Renumerar 154 conflitante (154 policy, 155 RPC) nas duas branches | validado (push + CI nos heads) |
| FA-02 | Auditoria + demo isolada + correção 156 com guarda literal + espinha AND | validado isolado (pgtest 7/7, bypasses inclusos) |
| FA-03 | Linha global id=1: impacto + proposta sem tocar produção | validado código + pgtest 157 |
| FA-04 | `usuario_empresa_*` papel: defeito, correção + testes | validado isolado (pgtest 5/5) |
| FA-05 | Código tolerante pré/pós-157 + falha de leitura sem gravar | validado unitário comportamental 8/8 |
| FA-06 | Sem merge/deploy/aplicação/produção | cumprido |

## Aguardando Jordão

Merge/aplicação (ordem sugerida: 151→152→153→154→155→156→157, cada
aplicação com pré-voo arquivado do cabeçalho da migration; 157 depois do
deploy do código desta PR), decisão sobre `rls_is_company_admin()`
intra-empresa e unificação `is_super_admin()` × coluna.
