# Migration 154 — policy global de `configuracoes` (preparada, não aplicada)

Ordem de Jordão, 2026-12-27 (Frente A). **Sem merge, sem aplicação, sem
toque em produção/Storage/grants.** Merge ≠ aplicação; aplicação é gate
separado, com pré-voo somente leitura arquivado (consultas no cabeçalho da
migration `backend/migrations/154_configuracoes_remover_admin_global.sql`).
Numeração: 151 na `main` (não aplicada), 152/153 em PRs abertas
(#916/#917) — 154 é o próximo número livre em 2026-12-27.

## Achado (evidência viva histórica E2c/E2, 2026-12-27)

`public.configuracoes` tem 6 policies PERMISSIVE para `authenticated`:

| Policy | Cmd | USING (qual) | WITH CHECK |
|---|---|---|---|
| `Admin pode tudo em configuracoes` | ALL | `(( SELECT usuarios.tipo FROM usuarios WHERE (usuarios.id = auth.uid())) = 'admin'::text)` | NULL (= USING) |
| `super_admin_tudo_configuracoes` | ALL | `is_super_admin()` | `is_super_admin()` |
| `usuario_empresa_select_configuracoes` | SELECT | `(empresa_id = empresa_id())` | — |
| `usuario_empresa_insert_configuracoes` | INSERT | — | `(empresa_id = empresa_id())` |
| `usuario_empresa_update_configuracoes` | UPDATE | `(empresa_id = empresa_id())` | `(empresa_id = empresa_id())` |
| `usuario_empresa_delete_configuracoes` | DELETE | `(empresa_id = empresa_id())` | — |

Helpers vivos (E2): `is_super_admin()` =
`EXISTS(tipo='admin' AND empresa_id IS NULL)`;
`rls_is_super_admin()` lê a **coluna** `usuarios.is_super_admin` — critério
distinto, divergem nos dois sentidos, não unificar sem decisão própria;
`empresa_id()` devolve a empresa do `auth.uid()`.

A primeira policy não filtra empresa. E `tipo='admin'` não é papel de
administrador: é a classe legada de conta interna. Nascem
`tipo='admin'` **com** `empresa_id`:

- todo usuário interno criado pelo painel
  (`adminController.createUsuario`, rota `POST /admin/usuarios` sob
  `users.manage`/`support.team.manage` + contenção de template) —
  inclusive Operador/Gerente/Financeiro; o papel real é o template;
- o dono no cadastro público de empresa
  (`authController.registerEmpresa`, `POST /auth/register-empresa`);
- o administrador de autônomo (`criarAdministradorAutonomo`);
- o usuário analista de suporte provisionado pelo super-admin
  (`routes/monitoramentoJack.js`).
- `PUT /admin/usuarios/:id` (`users.manage`) ainda aceita gravar
  `tipo='admin'` em usuário da própria empresa (super-admin, em qualquer
  um), via RPC `atualizar_usuario_guardando_ultimo_admin`.

Ou seja: qualquer usuário interno de qualquer empresa satisfaz a policy.
A linha global `id=1` de `configuracoes` carrega no blob `dados`
configuração de sistema e de integrações da plataforma (ex.:
`integracao_asaas`); o backend a lê/grava com `service_role` e mascara na
API, mas a policy concede a linha inteira a quem tiver acesso direto.

**Mitigação atual, não correção:** a migration 150 (aplicada em
2026-12-24) revogou grants DML diretos de `anon`/`authenticated`, então
hoje o acesso direto é negado na porta e a policy está latente. Qualquer
grant restaurado (default privileges, restore, grant manual) a reativa
integralmente. Demonstração isolada dos dois estados no pgtest da 154.

## Correção proposta

`DROP` somente de `Admin pode tudo em configuracoes`, com guarda
fail-closed (conjunto exato E2c campo a campo; policy inesperada,
divergente ou ausência de qualquer das 5 restantes aborta sem tocar em
nada; reaplicação idempotente; ambiente sem o legado conclui sem criar
policy). Restam: usuário de empresa só na própria empresa
(`usuario_empresa_*`), superadmin global autorizado
(`is_super_admin()`), nenhum privilégio implícito por `tipo='admin'`.
Sem alteração de grants, helpers, dados ou das outras 5 policies; RLS
reassegurada `ENABLE` (sem `FORCE`).

## Ressalvas registradas (não corrigidas nesta frente)

1. **Linha global `id=1`:** tem `empresa_id` de alguma empresa (o código
   preserva o dono ao gravar). Usuários dessa empresa alcançam a linha
   pelas policies `usuario_empresa_*` se tiverem grant direto. Separar a
   config global da config por empresa é decisão própria (o blob mistura
   sistema, aparência e integrações); esta frente não inventa essa
   separação.
2. **`Admin ve documentos da empresa`** (`storage.objects`, E1b): SELECT
   em `documentos` com `tipo='admin' OR pasta da empresa` — mesmo padrão
   cross-tenant, para leitura de documentos. Fora do escopo desta
   frente; registrado para decisão de Jordão.
3. `usuario_empresa_*` não distingue papel: qualquer usuário da empresa
   (inclusive motorista) alcança as linhas da própria empresa com grant
   direto. Comportamento anterior mantido de propósito — apertar por
   papel/template é outra decisão.

## Testes

`backend/tests-pg/migration154_configuracoes_admin_global.pgtest.mjs`
(PostgreSQL isolado; pula sem `DATABASE_URL`, recusa host Supabase):
conjunto literal E2c; cross-tenant positivo/negativo **antes**
(SELECT/INSERT/UPDATE/DELETE de A sobre B e sobre a linha global;
motorista contido; sem grant, `permission denied`); aplicação +
idempotência com as 5 restantes byte a byte; **depois** admin só própria
empresa, super tudo, coluna `is_super_admin` não concede; guarda
fail-closed nos três abortos. Resultados reais e CI no corpo da PR.

## Numeração reconciliada (2026-12-27, Frente A)

Conflito detectado: a PR #918 também trazia uma "migration 154" (RPC de
restauração de template sob advisory lock). Resolução: **esta policy de
segurança mantém o 154** (correção de vazamento cross-tenant, anterior na
ordem lógica de aplicação) e a RPC da #918 foi **renumerada para 155**
(arquivo, testes, referências de código e corpo da PR atualizados na branch
dela). Sequência preparada, nenhuma aplicada: 151 (#913), 152 (#916),
153 (#917), 154 (esta, #919), 155 (#918), 156/157 (ressalvas abaixo, PR
própria). As 3 ressalvas registradas acima ganharam proposta na PR das
migrations 156 (policy `Admin ve documentos da empresa`) e 157 (linha
global `id=1` + `usuario_empresa_*`) — aplicar continua gate separado.
